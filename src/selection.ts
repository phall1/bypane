import { clusterAt, clusterEnd, clusterWidth, type Frame, type Line, type Rect } from "tui"

export interface DragSelection {
  anchorRow: number
  anchorCol: number
  focusRow: number
  focusCol: number
  dragging: boolean
  /** Rendered line width when this selection was made (clears cleanly if Markdown re-wraps). */
  layoutWidth: number
  /** Timestamp + position of last press for double-click word selection. */
  lastClickAt?: number
  lastClickRow?: number
  lastClickCol?: number
}

export interface NormalizedRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

export function normalizeSelection(sel: DragSelection): NormalizedRange {
  if (sel.anchorRow < sel.focusRow || (sel.anchorRow === sel.focusRow && sel.anchorCol <= sel.focusCol)) {
    return {
      startRow: sel.anchorRow,
      startCol: sel.anchorCol,
      endRow: sel.focusRow,
      endCol: sel.focusCol,
    }
  }
  return {
    startRow: sel.focusRow,
    startCol: sel.focusCol,
    endRow: sel.anchorRow,
    endCol: sel.anchorCol,
  }
}

export function markdownLineText(line: Line): string {
  let out = ""
  for (const span of line) out += span.text
  return out
}

/**
 * Slices `text` by inclusive display-column range `[startCol, endCol]` using grapheme cluster widths.
 */
export function sliceByColumns(str: string, startCol: number, endCol: number): string {
  if (!str || endCol < startCol || endCol < 0) return ""
  const lo = Math.max(0, startCol)
  let col = 0
  let idx = 0
  let out = ""

  while (idx < str.length) {
    const packed = clusterAt(str, idx)
    const end = clusterEnd(packed)
    const w = Math.max(1, clusterWidth(packed))
    const nextCol = col + w
    if (nextCol > lo && col <= endCol) {
      out += str.slice(idx, end)
    }
    col = nextCol
    idx = end
    if (col > endCol) break
  }
  return out
}

/**
 * Finds the display-column bounds `[startCol, endCol]` of the word at display column `targetCol`.
 */
export function wordBoundsAtColumn(str: string, targetCol: number): { startCol: number; endCol: number } | null {
  if (!str) return null
  const cells: { ch: string; col: number; w: number; isWord: boolean }[] = []
  let col = 0
  let idx = 0
  while (idx < str.length) {
    const packed = clusterAt(str, idx)
    const end = clusterEnd(packed)
    const w = Math.max(1, clusterWidth(packed))
    const ch = str.slice(idx, end)
    const isWord = /[\p{L}\p{N}_\-./]/u.test(ch)
    cells.push({ ch, col, w, isWord })
    col += w
    idx = end
  }
  if (cells.length === 0) return null

  let hit = cells.findIndex((c) => targetCol >= c.col && targetCol < c.col + c.w)
  if (hit < 0) return null
  const wantWord = cells[hit]!.isWord
  if (!wantWord && /\s/.test(cells[hit]!.ch)) return null

  let left = hit
  while (left > 0 && cells[left - 1]!.isWord === wantWord && !/\s/.test(cells[left - 1]!.ch)) {
    left--
  }
  let right = hit
  while (right + 1 < cells.length && cells[right + 1]!.isWord === wantWord && !/\s/.test(cells[right + 1]!.ch)) {
    right++
  }
  return {
    startCol: cells[left]!.col,
    endCol: cells[right]!.col + cells[right]!.w - 1,
  }
}

/**
 * Extracts selected text across rendered rows. For wrapped Markdown (`joinWrapped: true`),
 * non-empty adjacent lines join with a single space while blank lines preserve paragraph breaks.
 */
export function extractSelectionText(
  lines: readonly string[],
  sel: DragSelection,
  joinWrapped: boolean,
): { text: string; startRow: number; endRow: number } {
  const { startRow, startCol, endRow, endCol } = normalizeSelection(sel)
  const r0 = Math.max(0, Math.min(lines.length - 1, startRow))
  const r1 = Math.max(0, Math.min(lines.length - 1, endRow))
  if (lines.length === 0) return { text: "", startRow: r0, endRow: r1 }

  if (r0 === r1) {
    const snippet = sliceByColumns(lines[r0] ?? "", startCol, endCol).trim()
    return { text: snippet, startRow: r0, endRow: r1 }
  }

  const parts: string[] = []
  for (let r = r0; r <= r1; r++) {
    const raw = lines[r] ?? ""
    if (r === r0) {
      parts.push(sliceByColumns(raw, startCol, Number.MAX_SAFE_INTEGER).trimEnd())
    } else if (r === r1) {
      parts.push(sliceByColumns(raw, 0, endCol).trimEnd())
    } else {
      parts.push(raw.trimEnd())
    }
  }

  if (!joinWrapped) {
    return { text: parts.join("\n").trim(), startRow: r0, endRow: r1 }
  }

  // Join wrapped prose lines smoothly while preserving intentional blank-line paragraph breaks.
  let out = ""
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!.trim()
    if (!p) {
      if (out && !out.endsWith("\n\n")) out += "\n\n"
      continue
    }
    if (!out || out.endsWith("\n")) {
      out += p
    } else {
      out += ` ${p}`
    }
  }
  return { text: out.trim(), startRow: r0, endRow: r1 }
}

/**
 * Overlays selection highlighting onto already-drawn cells inside `rect`, preserving every character.
 */
export function paintSelectionHighlight(
  frame: Frame,
  rect: Rect,
  offset: number,
  textStartX: number,
  sel: DragSelection,
  lineCount: number,
): void {
  const { startRow, startCol, endRow, endCol } = normalizeSelection(sel)
  if (startRow === endRow && startCol === endCol && !sel.dragging) return
  if (lineCount <= 0) return

  const hiStyle = frame.styles.style(frame.theme.highlight)
  const cells = frame.cells
  const maxTextCols = Math.max(0, rect.x + rect.columns - textStartX)
  if (maxTextCols <= 0) return

  for (let vRow = 0; vRow < rect.rows; vRow++) {
    const docRow = offset + vRow
    if (docRow < startRow || docRow > endRow || docRow >= lineCount) continue
    const y = rect.y + vRow
    if (y < 0 || y >= cells.rows) continue

    const c0 = docRow === startRow ? Math.max(0, startCol) : 0
    const c1 = docRow === endRow ? Math.min(maxTextCols - 1, endCol) : maxTextCols - 1
    if (c1 < c0) continue

    const rowOffset = y * cells.columns
    for (let col = c0; col <= c1; col++) {
      const x = textStartX + col
      if (x < textStartX || x >= rect.x + rect.columns || x >= cells.columns) continue
      cells.styles[rowOffset + x] = hiStyle
    }
  }
}
