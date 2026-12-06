import type { Frame, Key, Mouse, StyleInput } from "tui"

/**
 * Context passed to a custom bypane app factory (`export default function (ctx) { ... }`).
 */
export interface BypaneAppContext {
  /** Surface ID in the companion workspace. */
  readonly id: string
  /** Surface title in the tab bar. */
  readonly title: string
  /** Mutable snapshot of the app's structured state (initial state + updates). */
  readonly state: Record<string, unknown>
  /** Merge a partial state update into `ctx.state` and sync it to bypane (for notes, `s`, and `bypane state`). */
  setState: (patch: Record<string, unknown>) => void
  /** Human-triggered submission: resolves `--wait` or pushes state + action directly to the agent pane. */
  submit: (action: string, patch?: Record<string, unknown>) => void
  /** Push a custom structured message immediately to the originating agent pane. */
  send: (message: string, patch?: Record<string, unknown>) => void
  /** Display a transient status toast in bypane's footer bar. */
  toast: (text: string, tone?: "info" | "success" | "error") => void
  /** Schedule a re-render (useful after timers or async work). */
  redraw: () => void
  /** Register a listener called when the agent streams live state patches without reloading the app. */
  onState: (listener: (state: Record<string, unknown>) => void) => () => void
}

/**
 * Definition returned by a custom bypane app module.
 */
export interface BypaneAppDefinition {
  /** Renders the app into its allocated `tui` Frame (all `tui` APIs work natively). */
  view: (frame: Frame) => void
  /** Optional fallback handler for keys/mouse events not taken by focused components. */
  keys?: (key: Key, frame: Frame) => boolean | void
  /** Optional fixed animation frame rate (clamped to 1..60; automatically paused when tab is inactive). */
  fps?: number
  /** Optional footer keybind hints (e.g. `["Space replay", "←/→ tune", "Enter apply"]`). */
  hints?: string[]
  /** When true, single-letter workspace hotkeys (`n`, `s`, `w`, `g`, `y`, `q`) go to the app instead of bypane. */
  captureKeys?: boolean
  /** Optional concise state summary override for scoped notes and push-back. */
  summary?: () => string
  /** Optional cleanup hook called before reload or surface close. */
  dispose?: () => void | Promise<void>
}

export type BypaneAppFactory = (
  ctx: BypaneAppContext,
) => BypaneAppDefinition | Promise<BypaneAppDefinition>

export interface SerializedFrame {
  columns: number
  rows: number
  chars: Uint32Array
  styles: Uint32Array
  widths: Uint8Array
  clusters: string[]
  /** Style table entries appended since the previous frame (starting at index `styleOffset`). */
  styleOffset: number
  newStyles: StyleInput[]
  cursor: { x: number; y: number } | null
  focusables: string[]
  focused: string
  hasTrap: boolean
  animating: boolean
}

export type HostToWorkerMsg =
  | {
      type: "init"
      id: string
      title: string
      modulePath: string
      state: Record<string, unknown>
      columns: number
      rows: number
      active: boolean
    }
  | { type: "resize"; columns: number; rows: number }
  | { type: "active"; active: boolean }
  | { type: "focus"; id: string }
  | { type: "key"; key: Key }
  | { type: "mouse"; mouse: Mouse; ctrl: boolean; alt: boolean; shift: boolean }
  | { type: "state"; state: Record<string, unknown> }
  | { type: "dispose" }

export type WorkerToHostMsg =
  | {
      type: "ready"
      hints?: string[]
      captureKeys?: boolean
      fps?: number
      state: Record<string, unknown>
      summary?: string
    }
  | {
      type: "frame"
      frame: SerializedFrame
      summary?: string
    }
  | {
      type: "state"
      state: Record<string, unknown>
      summary?: string
    }
  | {
      type: "submit"
      action: string
      state: Record<string, unknown>
      summary?: string
    }
  | {
      type: "send"
      message: string
      state: Record<string, unknown>
      summary?: string
    }
  | {
      type: "toast"
      text: string
      tone: "info" | "success" | "error"
    }
  | {
      type: "copy"
      text: string
    }
  | {
      type: "error"
      message: string
      stack?: string
    }
