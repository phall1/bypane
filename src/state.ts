import { readFileSync, statSync } from "node:fs"
import { basename, extname, resolve } from "node:path"
import { decodePng, isPngBuffer } from "./png.ts"
import type {
  AskAnswer,
  AskOption,
  AskSurface,
  ChartSurface,
  ChecklistItem,
  FileSurface,
  ImageSurface,
  LogSurface,
  MarkdownSurface,
  PresentAskInput,
  PresentChartInput,
  PresentFileInput,
  PresentImageInput,
  PresentInput,
  PresentLogInput,
  PresentMarkdownInput,
  PresentTableInput,
  Surface,
  SurfaceSummary,
  TableColumnDef,
  TableSurface,
} from "./types.ts"

const CHECKLIST_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/

export function extractChecklist(markdown: string): ChecklistItem[] {
  const lines = markdown.split(/\r?\n/)
  const items: ChecklistItem[] = []
  let idx = 0
  for (let i = 0; i < lines.length; i++) {
    const match = CHECKLIST_RE.exec(lines[i]!)
    if (match) {
      items.push({
        index: idx++,
        line: i,
        checked: match[2]!.toLowerCase() === "x",
        text: match[4]!.trim(),
      })
    }
  }
  return items
}

export function applyChecklistState(
  markdown: string,
  checkedIndexes: ReadonlySet<number>,
): { content: string; checklist: ChecklistItem[] } {
  const lines = markdown.split(/\r?\n/)
  let idx = 0
  for (let i = 0; i < lines.length; i++) {
    const match = CHECKLIST_RE.exec(lines[i]!)
    if (match) {
      const checked = checkedIndexes.has(idx)
      lines[i] = `${match[1]}${checked ? "x" : " "}${match[3]}${match[4]}`
      idx++
    }
  }
  const content = lines.join("\n")
  return { content, checklist: extractChecklist(content) }
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".ico"])
const BINARY_EXTS = new Set([
  ".pdf",
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".mp3",
  ".wav",
  ".ogg",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".wasm",
  ".exe",
  ".dmg",
  ".pkg",
  ".deb",
  ".rpm",
  ".sqlite",
  ".db",
  ".parquet",
  ".xlsx",
  ".docx",
  ".pptx",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
])

function mimeHintFor(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".zip": "application/zip",
    ".json": "application/json",
    ".md": "text/markdown",
    ".ts": "text/typescript",
    ".tsx": "text/typescript",
    ".js": "text/javascript",
    ".py": "text/x-python",
    ".go": "text/x-go",
    ".rs": "text/x-rust",
    ".sql": "application/sql",
    ".csv": "text/csv",
    ".html": "text/html",
  }
  return map[ext] ?? (ext ? `file (${ext.slice(1)})` : "file")
}

function looksBinaryBuffer(buf: Uint8Array): boolean {
  const sampleLen = Math.min(buf.length, 4096)
  let nonText = 0
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i]!
    if (b === 0) return true
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) nonText++
  }
  return sampleLen > 0 && nonText / sampleLen > 0.12
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

interface AskWaiter {
  resolve: (answer: AskAnswer) => void
  timer?: ReturnType<typeof setTimeout>
}

export class WorkspaceStore {
  readonly session: string
  surfaces: Surface[] = []
  activeId = ""
  toast: { text: string; tone: "info" | "success" | "error"; until: number } | null = null
  private idCounter = 1
  private listeners = new Set<() => void>()
  private askWaiters = new Map<string, AskWaiter[]>()

  constructor(session: string) {
    this.session = session
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  notify(): void {
    for (const fn of this.listeners) fn()
  }

  setToast(text: string, tone: "info" | "success" | "error" = "info", durationMs = 2800): void {
    this.toast = { text, tone, until: Date.now() + durationMs }
    this.notify()
  }

  activeSurface(): Surface | undefined {
    if (this.surfaces.length === 0) return undefined
    const found = this.surfaces.find((s) => s.id === this.activeId)
    if (found) return found
    this.activeId = this.surfaces[0]!.id
    return this.surfaces[0]
  }

  get(id: string): Surface | undefined {
    return this.surfaces.find((s) => s.id === id)
  }

  focus(id: string): boolean {
    const s = this.get(id)
    if (!s) return false
    this.activeId = s.id
    s.unread = false
    this.notify()
    return true
  }

  focusIndex(index: number): boolean {
    const s = this.surfaces[index]
    if (!s) return false
    return this.focus(s.id)
  }

  focusDelta(delta: number): boolean {
    if (this.surfaces.length <= 1) return false
    const idx = Math.max(
      0,
      this.surfaces.findIndex((s) => s.id === this.activeId),
    )
    const next = (idx + delta + this.surfaces.length) % this.surfaces.length
    return this.focusIndex(next)
  }

  close(id?: string): boolean {
    const targetId = id ?? this.activeId
    const idx = this.surfaces.findIndex((s) => s.id === targetId)
    if (idx < 0) return false
    const [removed] = this.surfaces.splice(idx, 1)
    if (removed && removed.kind === "ask" && removed.answer.status === "pending") {
      this.resolveAskWaiters(removed.id, { status: "cancelled", submittedAt: Date.now() })
    }
    if (this.activeId === targetId) {
      const next = this.surfaces[Math.min(idx, this.surfaces.length - 1)]
      this.activeId = next ? next.id : ""
      if (next) next.unread = false
    }
    this.notify()
    return true
  }

  addNote(surfaceId: string, noteText: string): boolean {
    const trimmed = noteText.trim()
    if (!trimmed) return false
    const s = this.get(surfaceId)
    if (!s) return false
    s.notes.push({
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: trimmed,
      createdAt: Date.now(),
    })
    s.updatedAt = Date.now()
    this.notify()
    return true
  }

  private nextId(prefix: string): string {
    return `${prefix}-${this.idCounter++}`
  }

  present(input: PresentInput): Surface {
    const now = Date.now()
    const existing = input.id ? this.get(input.id) : undefined
    const id = input.id || this.nextId(input.kind)
    const existingNotes = existing ? existing.notes : []
    const createdAt = existing ? existing.createdAt : now

    let surface: Surface
    switch (input.kind) {
      case "markdown":
        surface = this.buildMarkdown(id, input, existingNotes, createdAt, now)
        break
      case "file":
        surface = this.buildFileOrImage(id, input, existingNotes, createdAt, now)
        break
      case "image":
        surface = this.buildImage(id, input, existingNotes, createdAt, now)
        break
      case "table":
        surface = this.buildTable(id, input, existing, existingNotes, createdAt, now)
        break
      case "chart":
        surface = this.buildChart(id, input, existingNotes, createdAt, now)
        break
      case "log":
        surface = this.buildLog(id, input, existing, existingNotes, createdAt, now)
        break
      case "ask":
        surface = this.buildAsk(id, input, existingNotes, createdAt, now)
        break
    }

    const idx = this.surfaces.findIndex((s) => s.id === id)
    if (idx >= 0) {
      this.surfaces[idx] = surface
    } else {
      this.surfaces.push(surface)
    }

    const shouldFocus = input.focus ?? (this.surfaces.length === 1 || input.kind === "ask" || idx < 0)
    if (shouldFocus) {
      this.activeId = surface.id
      surface.unread = false
    } else if (this.activeId !== surface.id) {
      surface.unread = true
    }

    this.notify()
    return surface
  }

  appendLog(surfaceId: string, lines: string[]): LogSurface | null {
    const existing = this.get(surfaceId)
    if (!existing || existing.kind !== "log") return null
    for (const line of lines) existing.lines.push(line)
    existing.updatedAt = Date.now()
    if (this.activeId !== existing.id) existing.unread = true
    this.notify()
    return existing
  }

  updateChecklist(surfaceId: string, checkedValues: readonly string[]): boolean {
    const s = this.get(surfaceId)
    if (!s || s.kind !== "markdown") return false
    const set = new Set<number>()
    for (const v of checkedValues) {
      const n = Number(v)
      if (Number.isInteger(n)) set.add(n)
    }
    const next = applyChecklistState(s.content, set)
    s.content = next.content
    s.checklist = next.checklist
    s.updatedAt = Date.now()
    this.notify()
    return true
  }

  submitAsk(surfaceId: string, value: string | string[] | boolean): boolean {
    const s = this.get(surfaceId)
    if (!s || s.kind !== "ask") return false
    const answer: AskAnswer = {
      status: "submitted",
      value,
      submittedAt: Date.now(),
    }
    s.answer = answer
    s.updatedAt = answer.submittedAt
    this.resolveAskWaiters(surfaceId, answer)
    this.setToast(`Submitted: ${s.title}`, "success")
    return true
  }

  cancelAsk(surfaceId: string): boolean {
    const s = this.get(surfaceId)
    if (!s || s.kind !== "ask") return false
    const answer: AskAnswer = { status: "cancelled", submittedAt: Date.now() }
    s.answer = answer
    s.updatedAt = answer.submittedAt
    this.resolveAskWaiters(surfaceId, answer)
    this.setToast(`Cancelled: ${s.title}`, "info")
    return true
  }

  waitForAsk(surfaceId: string, timeoutMs?: number): Promise<AskAnswer> {
    const s = this.get(surfaceId)
    if (!s || s.kind !== "ask") {
      return Promise.resolve({ status: "cancelled", submittedAt: Date.now() })
    }
    if (s.answer.status !== "pending") {
      return Promise.resolve(s.answer)
    }
    return new Promise<AskAnswer>((resolvePromise) => {
      const waiter: AskWaiter = { resolve: resolvePromise }
      if (timeoutMs && timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          const list = this.askWaiters.get(surfaceId)
          if (list) {
            const i = list.indexOf(waiter)
            if (i >= 0) list.splice(i, 1)
          }
          resolvePromise({ status: "pending" })
        }, timeoutMs)
      }
      const list = this.askWaiters.get(surfaceId) ?? []
      list.push(waiter)
      this.askWaiters.set(surfaceId, list)
    })
  }

  private resolveAskWaiters(surfaceId: string, answer: AskAnswer): void {
    const list = this.askWaiters.get(surfaceId)
    if (!list) return
    this.askWaiters.delete(surfaceId)
    for (const w of list) {
      if (w.timer) clearTimeout(w.timer)
      w.resolve(answer)
    }
  }

  private buildMarkdown(
    id: string,
    input: PresentMarkdownInput,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): MarkdownSurface {
    return {
      id,
      kind: "markdown",
      title: input.title || "Document",
      content: input.content,
      checklist: extractChecklist(input.content),
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildFileOrImage(
    id: string,
    input: PresentFileInput,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): FileSurface | ImageSurface {
    const absPath = resolve(input.origin?.cwd ?? process.cwd(), input.path)
    const ext = extname(absPath).toLowerCase()
    const title = input.title || basename(absPath)

    if (input.content === undefined && IMAGE_EXTS.has(ext) && ext !== ".svg") {
      return this.buildImage(
        id,
        {
          id,
          kind: "image",
          title,
          path: absPath,
          origin: input.origin,
          focus: input.focus,
        },
        notes,
        createdAt,
        now,
      )
    }

    let content = input.content
    let binary = false
    let sizeBytes: number | undefined
    const mimeHint = mimeHintFor(absPath)

    if (content === undefined) {
      try {
        const st = statSync(absPath)
        sizeBytes = st.size
        if (BINARY_EXTS.has(ext) || st.size > 2 * 1024 * 1024) {
          binary = true
        } else {
          const buf = readFileSync(absPath)
          if (looksBinaryBuffer(buf)) {
            binary = true
          } else {
            content = buf.toString("utf8")
          }
        }
      } catch (err) {
        content = `Unable to read file: ${(err as Error).message}`
      }
    } else {
      sizeBytes = Buffer.byteLength(content, "utf8")
    }

    return {
      id,
      kind: "file",
      title,
      path: absPath,
      content,
      binary,
      sizeBytes,
      mimeHint,
      highlightStart: input.highlightStart,
      highlightEnd: input.highlightEnd,
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildImage(
    id: string,
    input: PresentImageInput,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): ImageSurface {
    const absPath = resolve(input.origin?.cwd ?? process.cwd(), input.path)
    const title = input.title || basename(absPath)
    let sizeBytes: number | undefined
    let width: number | undefined
    let height: number | undefined
    let rgba: Uint8Array | undefined
    let error: string | undefined

    try {
      const buf = readFileSync(absPath)
      sizeBytes = buf.length
      if (isPngBuffer(buf)) {
        const decoded = decodePng(buf)
        width = decoded.width
        height = decoded.height
        rgba = decoded.rgba
      } else {
        error = `Inline preview supports PNG (${mimeHintFor(absPath)} detected). Press 'o' to open on host.`
      }
    } catch (err) {
      error = (err as Error).message
    }

    return {
      id,
      kind: "image",
      title,
      path: absPath,
      width,
      height,
      sizeBytes,
      caption: input.caption,
      rgba,
      error,
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildTable(
    id: string,
    input: PresentTableInput,
    existing: Surface | undefined,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): TableSurface {
    const columns: TableColumnDef[] = input.columns.map((c) =>
      typeof c === "string" ? { key: c, label: c } : c,
    )
    const rows = input.rows.map((r, index) => {
      if (Array.isArray(r)) {
        return { id: String(index), cells: r.map((v) => String(v ?? "")) }
      }
      return {
        id: String(r.id ?? index),
        cells: columns.map((col) => {
          const val = r[col.key] ?? r[col.label]
          return val === undefined || val === null ? "" : String(val)
        }),
      }
    })

    const prev = existing && existing.kind === "table" ? existing : undefined
    return {
      id,
      kind: "table",
      title: input.title || "Table",
      columns,
      rows,
      filter: prev?.filter ?? "",
      sortColumn: prev?.sortColumn ?? -1,
      sortDir: prev?.sortDir ?? "asc",
      selectedRowId: prev?.selectedRowId ?? rows[0]?.id ?? "",
      highlightedRowId: prev?.highlightedRowId ?? rows[0]?.id ?? "",
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildChart(
    id: string,
    input: PresentChartInput,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): ChartSurface {
    return {
      id,
      kind: "chart",
      title: input.title || "Chart",
      series: input.series.map((s) => ({
        name: s.name,
        values: s.values.map((v) => Number(v)),
        color: s.color,
      })),
      unit: input.unit,
      min: input.min,
      max: input.max,
      caption: input.caption,
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildLog(
    id: string,
    input: PresentLogInput,
    existing: Surface | undefined,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): LogSurface {
    const prev = existing && existing.kind === "log" ? existing : undefined
    const lines = input.append && prev ? [...prev.lines, ...input.lines] : [...input.lines]
    return {
      id,
      kind: "log",
      title: input.title || "Log",
      lines,
      filter: prev?.filter ?? "",
      stickToEnd: prev?.stickToEnd ?? true,
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  private buildAsk(
    id: string,
    input: PresentAskInput,
    notes: Surface["notes"],
    createdAt: number,
    now: number,
  ): AskSurface {
    const options: AskOption[] = (input.options ?? []).map((o) =>
      typeof o === "string" ? { value: o, label: o } : o,
    )
    if (input.mode === "confirm" && options.length === 0) {
      options.push(
        { value: "confirm", label: input.confirmLabel || "Approve / Confirm" },
        { value: "cancel", label: input.cancelLabel || "Decline / Cancel" },
      )
    }
    const defaultSelect =
      typeof input.defaultValue === "string" ? input.defaultValue : (options[0]?.value ?? "")
    const defaultMulti = Array.isArray(input.defaultValue) ? [...input.defaultValue] : []
    const defaultText = typeof input.defaultValue === "string" ? input.defaultValue : ""

    return {
      id,
      kind: "ask",
      title: input.title || "Decision",
      mode: input.mode,
      prompt: input.prompt,
      context: input.context,
      options,
      defaultValue: input.defaultValue,
      placeholder: input.placeholder,
      confirmLabel: input.confirmLabel,
      cancelLabel: input.cancelLabel,
      draftSelect: defaultSelect,
      draftMulti: defaultMulti,
      draftText: defaultText,
      answer: { status: "pending" },
      origin: input.origin,
      notes,
      unread: false,
      createdAt,
      updatedAt: now,
    }
  }

  listSummaries(): SurfaceSummary[] {
    return this.surfaces.map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      unread: s.unread,
      active: s.id === this.activeId,
      notesCount: s.notes.length,
      updatedAt: s.updatedAt,
      origin: s.origin,
      status: s.kind === "ask" ? s.answer.status : undefined,
    }))
  }

  serializeSurface(surface: Surface): Record<string, unknown> {
    if (surface.kind === "image") {
      const { rgba: _omit, ...rest } = surface
      return { ...rest, hasPixels: Boolean(surface.rgba) }
    }
    if (surface.kind === "table") {
      const selected = surface.rows.find((r) => r.id === surface.selectedRowId)
      const highlighted = surface.rows.find((r) => r.id === surface.highlightedRowId)
      return {
        id: surface.id,
        kind: surface.kind,
        title: surface.title,
        filter: surface.filter,
        sortColumn: surface.sortColumn,
        sortDir: surface.sortDir,
        rowCount: surface.rows.length,
        columns: surface.columns,
        selectedRow: selected,
        highlightedRow: highlighted,
        notes: surface.notes,
        origin: surface.origin,
        updatedAt: surface.updatedAt,
      }
    }
    if (surface.kind === "log") {
      return {
        id: surface.id,
        kind: surface.kind,
        title: surface.title,
        lineCount: surface.lines.length,
        filter: surface.filter,
        tail: surface.lines.slice(-20),
        notes: surface.notes,
        origin: surface.origin,
        updatedAt: surface.updatedAt,
      }
    }
    return { ...surface }
  }

  serializeState(surfaceId?: string): Record<string, unknown> {
    if (surfaceId) {
      const s = this.get(surfaceId)
      if (!s) return { error: `Surface "${surfaceId}" not found` }
      return this.serializeSurface(s)
    }
    const active = this.activeSurface()
    return {
      session: this.session,
      activeId: this.activeId,
      surfaces: this.listSummaries(),
      active: active ? this.serializeSurface(active) : null,
    }
  }
}

export function sortTableRows(surface: TableSurface): { id: string; cells: string[] }[] {
  const rows = [...surface.rows]
  if (surface.sortColumn < 0 || surface.sortColumn >= surface.columns.length) {
    return rows
  }
  const col = surface.sortColumn
  const dir = surface.sortDir === "asc" ? 1 : -1
  rows.sort((a, b) => {
    const av = a.cells[col] ?? ""
    const bv = b.cells[col] ?? ""
    const an = Number.parseFloat(av.replace(/[,%$]/g, ""))
    const bn = Number.parseFloat(bv.replace(/[,%$]/g, ""))
    if (!Number.isNaN(an) && !Number.isNaN(bn) && /^\s*[-+]?[\d.,]+/.test(av) && /^\s*[-+]?[\d.,]+/.test(bv)) {
      return (an - bn) * dir
    }
    return av.localeCompare(bv) * dir
  })
  return rows
}

/**
 * Formats a compact, clean feedback message for human -> agent push-back (`s` hotkey).
 */
export function formatFeedbackSummary(surface: Surface): string {
  const lines: string[] = [`[bypane · ${surface.title} (${surface.kind})]`]

  if (surface.kind === "markdown") {
    if (surface.checklist.length > 0) {
      const done = surface.checklist.filter((c) => c.checked).map((c) => c.text)
      const todo = surface.checklist.filter((c) => !c.checked).map((c) => c.text)
      if (done.length > 0) lines.push(`Checked (${done.length}): ${done.join("; ")}`)
      if (todo.length > 0) lines.push(`Unchecked (${todo.length}): ${todo.join("; ")}`)
    }
  } else if (surface.kind === "file") {
    const range =
      surface.highlightStart !== undefined
        ? `:${surface.highlightStart}${surface.highlightEnd && surface.highlightEnd !== surface.highlightStart ? `-${surface.highlightEnd}` : ""}`
        : ""
    lines.push(`File: ${surface.path}${range}`)
  } else if (surface.kind === "image") {
    lines.push(`Image: ${surface.path}`)
    if (surface.caption) lines.push(`Caption: ${surface.caption}`)
  } else if (surface.kind === "table") {
    const row =
      surface.rows.find((r) => r.id === surface.selectedRowId) ??
      surface.rows.find((r) => r.id === surface.highlightedRowId)
    if (row) {
      const pairs = surface.columns.map((c, i) => `${c.label}=${row.cells[i] ?? ""}`)
      lines.push(`Selected row: ${pairs.join(", ")}`)
    }
    if (surface.filter) lines.push(`Filter: "${surface.filter}"`)
  } else if (surface.kind === "chart") {
    const stats = surface.series.map((s) => {
      const last = s.values[s.values.length - 1]
      return `${s.name}=${last ?? "n/a"}${surface.unit ? ` ${surface.unit}` : ""}`
    })
    lines.push(`Series: ${stats.join(", ")}`)
  } else if (surface.kind === "log") {
    lines.push(`Lines: ${surface.lines.length}${surface.filter ? ` (filter: "${surface.filter}")` : ""}`)
  } else if (surface.kind === "ask") {
    if (surface.answer.status === "submitted") {
      lines.push(`Answer: ${JSON.stringify(surface.answer.value)}`)
    } else {
      lines.push(`Status: ${surface.answer.status}`)
    }
  }

  if (surface.notes.length > 0) {
    lines.push("Notes:")
    for (const n of surface.notes) {
      lines.push(`- ${n.text}`)
    }
  }

  return lines.join("\n")
}
