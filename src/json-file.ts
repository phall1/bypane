import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

function parseObject(text: string): Record<string, unknown> | null {
  const parsed = JSON.parse(text) as unknown
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  return null
}

/** Lenient read for detection/status: missing, malformed or non-object JSON reads as `{}`. */
export function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  try {
    return parseObject(readFileSync(filePath, "utf8")) ?? {}
  } catch {
    return {}
  }
}

/**
 * Strict read before a read-modify-write of a user-owned config. A missing or empty file is `{}`,
 * but anything we cannot round-trip (JSONC comments, trailing commas, a top-level array, a
 * half-written file) throws instead of silently becoming `{}` and wiping the user's settings.
 */
export function readJsonObjectForUpdate(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  const text = readFileSync(filePath, "utf8")
  if (!text.trim()) return {}
  let doc: Record<string, unknown> | null
  try {
    doc = parseObject(text)
  } catch (err) {
    throw new Error(
      `refusing to modify ${filePath}: not strict JSON (${(err as Error).message}); fix or edit it by hand`,
    )
  }
  if (!doc) throw new Error(`refusing to modify ${filePath}: top-level value is not a JSON object`)
  return doc
}

/**
 * Writes JSON via temp file + rename so readers never observe a truncated file. Symlinked configs
 * (dotfile managers) are written through to their target, and an existing file keeps its mode.
 */
export function writeJsonObject(filePath: string, data: Record<string, unknown>): void {
  const target = existsSync(filePath) ? realpathSync(filePath) : filePath
  mkdirSync(dirname(target), { recursive: true })
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600
  const tmp = join(dirname(target), `.${basename(target)}.bypane-${process.pid}-${Date.now()}.tmp`)
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode })
    chmodSync(tmp, mode)
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // Temp file may not exist.
    }
    throw err
  }
}
