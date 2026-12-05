export type SurfaceKind = "markdown" | "file" | "image" | "table" | "chart" | "log" | "ask"

export interface SurfaceOrigin {
  /** Multiplexer kind where the surface was pushed from. */
  mux?: "rex" | "tmux" | "standalone"
  /** Originating Rex block ID (REX_BLOCK) or tmux pane ID (TMUX_PANE). */
  paneId?: string
  /** Optional human-readable label (e.g. "codex", "claude", "shell"). */
  label?: string
  /** Working directory of the caller. */
  cwd?: string
}

export interface SurfaceNote {
  id: string
  text: string
  createdAt: number
}

export interface ChecklistItem {
  index: number
  line: number
  text: string
  checked: boolean
}

export interface SurfaceBase {
  id: string
  kind: SurfaceKind
  title: string
  origin?: SurfaceOrigin
  notes: SurfaceNote[]
  unread: boolean
  updatedAt: number
  createdAt: number
}

export interface MarkdownSurface extends SurfaceBase {
  kind: "markdown"
  content: string
  checklist: ChecklistItem[]
}

export interface FileSurface extends SurfaceBase {
  kind: "file"
  path: string
  content?: string
  binary: boolean
  sizeBytes?: number
  mimeHint?: string
  highlightStart?: number
  highlightEnd?: number
}

export interface ImageSurface extends SurfaceBase {
  kind: "image"
  path: string
  width?: number
  height?: number
  sizeBytes?: number
  caption?: string
  error?: string
  /** Decoded RGBA bytes kept in memory only inside the TUI process (not serialized over IPC). */
  rgba?: Uint8Array
}

export interface TableColumnDef {
  key: string
  label: string
  width?: number
  align?: "left" | "right"
}

export interface TableSurface extends SurfaceBase {
  kind: "table"
  columns: TableColumnDef[]
  rows: { id: string; cells: string[] }[]
  filter: string
  sortColumn: number
  sortDir: "asc" | "desc"
  selectedRowId: string
  highlightedRowId: string
}

export interface ChartSeriesDef {
  name: string
  values: number[]
  color?: string
}

export interface ChartSurface extends SurfaceBase {
  kind: "chart"
  series: ChartSeriesDef[]
  unit?: string
  min?: number
  max?: number
  caption?: string
}

export interface LogSurface extends SurfaceBase {
  kind: "log"
  lines: string[]
  filter: string
  stickToEnd: boolean
}

export type AskMode = "select" | "multiselect" | "text" | "confirm"

export interface AskOption {
  value: string
  label: string
}

export type AskAnswer =
  | { status: "pending" }
  | { status: "submitted"; value: string | string[] | boolean; submittedAt: number }
  | { status: "cancelled"; submittedAt: number }

export interface AskSurface extends SurfaceBase {
  kind: "ask"
  mode: AskMode
  prompt: string
  context?: string
  options: AskOption[]
  defaultValue?: string | string[]
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
  /** Current draft state before human submits. */
  draftSelect: string
  draftMulti: string[]
  draftText: string
  answer: AskAnswer
}

export type Surface =
  | MarkdownSurface
  | FileSurface
  | ImageSurface
  | TableSurface
  | ChartSurface
  | LogSurface
  | AskSurface

/** Wire payloads accepted by `present` / `update` / `ask` over IPC & MCP. */
export interface PresentMarkdownInput {
  id?: string
  kind: "markdown"
  title: string
  content: string
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentFileInput {
  id?: string
  kind: "file"
  title?: string
  path: string
  content?: string
  highlightStart?: number
  highlightEnd?: number
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentImageInput {
  id?: string
  kind: "image"
  title?: string
  path: string
  caption?: string
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentTableInput {
  id?: string
  kind: "table"
  title: string
  columns: (string | TableColumnDef)[]
  rows: (string[] | Record<string, unknown>)[]
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentChartInput {
  id?: string
  kind: "chart"
  title: string
  series: ChartSeriesDef[]
  unit?: string
  min?: number
  max?: number
  caption?: string
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentLogInput {
  id?: string
  kind: "log"
  title: string
  lines: string[]
  append?: boolean
  origin?: SurfaceOrigin
  focus?: boolean
}

export interface PresentAskInput {
  id?: string
  kind: "ask"
  title: string
  mode: AskMode
  prompt: string
  context?: string
  options?: (string | AskOption)[]
  defaultValue?: string | string[]
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
  origin?: SurfaceOrigin
  focus?: boolean
}

export type PresentInput =
  | PresentMarkdownInput
  | PresentFileInput
  | PresentImageInput
  | PresentTableInput
  | PresentChartInput
  | PresentLogInput
  | PresentAskInput

export interface SurfaceSummary {
  id: string
  kind: SurfaceKind
  title: string
  unread: boolean
  active: boolean
  notesCount: number
  updatedAt: number
  origin?: SurfaceOrigin
  status?: string
}

export type IpcRequest =
  | { id: string; op: "ping" }
  | { id: string; op: "present"; payload: PresentInput }
  | { id: string; op: "append_log"; surfaceId: string; lines: string[] }
  | { id: string; op: "ask_wait"; payload: PresentAskInput; timeoutMs?: number }
  | { id: string; op: "list" }
  | { id: string; op: "get_state"; surfaceId?: string }
  | { id: string; op: "focus"; surfaceId: string }
  | { id: string; op: "close"; surfaceId?: string }
  | { id: string; op: "snapshot" }
  | { id: string; op: "act"; steps: { ref: string; action: string; args: string[] }[] }

export interface IpcResponse {
  id: string
  ok: boolean
  data?: unknown
  error?: string
}
