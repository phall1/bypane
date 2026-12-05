import { inflateSync } from "node:zlib"

export interface DecodedImage {
  width: number
  height: number
  rgba: Uint8Array
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10]

function u32be(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset]! << 24) |
      (buf[offset + 1]! << 16) |
      (buf[offset + 2]! << 8) |
      buf[offset + 3]!) >>>
    0
  )
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/**
 * Minimal pure-TypeScript PNG decoder (8-bit RGB, RGBA, Grayscale, Grayscale+Alpha, Indexed PLTE).
 * Returns RGBA bytes suitable for `tui`'s `createImage(rgba, width, height)`.
 */
export function decodePng(data: Uint8Array): DecodedImage {
  if (data.length < 33) {
    throw new Error("File is too small to be a PNG image")
  }
  for (let i = 0; i < 8; i++) {
    if (data[i] !== PNG_SIG[i]) {
      throw new Error("Not a PNG image (invalid signature)")
    }
  }

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatChunks: Uint8Array[] = []

  let pos = 8
  while (pos + 12 <= data.length) {
    const length = u32be(data, pos)
    const type = String.fromCharCode(
      data[pos + 4]!,
      data[pos + 5]!,
      data[pos + 6]!,
      data[pos + 7]!,
    )
    const start = pos + 8
    const end = start + length
    if (end + 4 > data.length) {
      throw new Error("Truncated PNG chunk")
    }
    const chunk = data.subarray(start, end)

    if (type === "IHDR") {
      width = u32be(chunk, 0)
      height = u32be(chunk, 4)
      bitDepth = chunk[8]!
      colorType = chunk[9]!
      const compression = chunk[10]!
      const filterMethod = chunk[11]!
      interlace = chunk[12]!
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error("Unsupported PNG compression or filter method")
      }
      if (interlace !== 0) {
        throw new Error("Interlaced PNGs are not supported yet (press 'o' to open externally)")
      }
      if (bitDepth !== 8 && bitDepth !== 16) {
        throw new Error(`Unsupported PNG bit depth ${bitDepth} (press 'o' to open externally)`)
      }
    } else if (type === "PLTE") {
      palette = chunk
    } else if (type === "tRNS") {
      trns = chunk
    } else if (type === "IDAT") {
      idatChunks.push(chunk)
    } else if (type === "IEND") {
      break
    }

    pos = end + 4
  }

  if (width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error("Incomplete PNG image data")
  }

  let totalLen = 0
  for (const c of idatChunks) totalLen += c.length
  const compressed = new Uint8Array(totalLen)
  let offset = 0
  for (const c of idatChunks) {
    compressed.set(c, offset)
    offset += c.length
  }

  const raw = inflateSync(compressed)
  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0
  if (channels === 0) {
    throw new Error(`Unsupported PNG color type ${colorType}`)
  }

  const bytesPerSample = bitDepth === 16 ? 2 : 1
  const bpp = channels * bytesPerSample
  const stride = width * bpp
  if (raw.length < height * (stride + 1)) {
    throw new Error("Decompressed PNG buffer is smaller than expected")
  }

  const scanlines = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x++) {
      const val = raw[srcRow + x]!
      const left = x >= bpp ? scanlines[dstRow + x - bpp]! : 0
      const up = y > 0 ? scanlines[dstRow - stride + x]! : 0
      const upLeft = y > 0 && x >= bpp ? scanlines[dstRow - stride + x - bpp]! : 0
      let recon = val
      if (filter === 1) recon = (val + left) & 0xff
      else if (filter === 2) recon = (val + up) & 0xff
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff
      else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff
      else if (filter !== 0) {
        throw new Error(`Unknown PNG filter type ${filter}`)
      }
      scanlines[dstRow + x] = recon
    }
  }

  // Downsample huge images gently (max 640px wide/tall) so terminal rendering stays instant & low-RAM.
  const maxDim = 640
  const scale = Math.max(1, Math.ceil(Math.max(width, height) / maxDim))
  const outW = Math.max(1, Math.floor(width / scale))
  const outH = Math.max(1, Math.floor(height / scale))
  const rgba = new Uint8Array(outW * outH * 4)

  for (let oy = 0; oy < outH; oy++) {
    const sy = Math.min(height - 1, oy * scale)
    const rowOff = sy * stride
    for (let ox = 0; ox < outW; ox++) {
      const sx = Math.min(width - 1, ox * scale)
      const px = rowOff + sx * bpp
      const di = (oy * outW + ox) * 4

      if (colorType === 6) {
        rgba[di] = scanlines[px]!
        rgba[di + 1] = scanlines[px + bytesPerSample]!
        rgba[di + 2] = scanlines[px + 2 * bytesPerSample]!
        rgba[di + 3] = scanlines[px + 3 * bytesPerSample]!
      } else if (colorType === 2) {
        rgba[di] = scanlines[px]!
        rgba[di + 1] = scanlines[px + bytesPerSample]!
        rgba[di + 2] = scanlines[px + 2 * bytesPerSample]!
        rgba[di + 3] = 255
      } else if (colorType === 0) {
        const g = scanlines[px]!
        rgba[di] = g
        rgba[di + 1] = g
        rgba[di + 2] = g
        rgba[di + 3] = 255
      } else if (colorType === 4) {
        const g = scanlines[px]!
        rgba[di] = g
        rgba[di + 1] = g
        rgba[di + 2] = g
        rgba[di + 3] = scanlines[px + bytesPerSample]!
      } else if (colorType === 3) {
        const idx = scanlines[px]!
        if (!palette || idx * 3 + 2 >= palette.length) {
          rgba[di] = 0
          rgba[di + 1] = 0
          rgba[di + 2] = 0
          rgba[di + 3] = 255
        } else {
          rgba[di] = palette[idx * 3]!
          rgba[di + 1] = palette[idx * 3 + 1]!
          rgba[di + 2] = palette[idx * 3 + 2]!
          rgba[di + 3] = trns && idx < trns.length ? trns[idx]! : 255
        }
      }
    }
  }

  return { width: outW, height: outH, rgba }
}

export function isPngBuffer(buf: Uint8Array): boolean {
  if (buf.length < 8) return false
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIG[i]) return false
  }
  return true
}
