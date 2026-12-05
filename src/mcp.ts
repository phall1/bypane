import { sendIpc } from "./ipc.ts"
import { detectCallerOrigin } from "./multiplexer.ts"
import type { IpcRequest, PresentAskInput, PresentInput } from "./types.ts"

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

interface McpToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

const TOOLS: McpToolDef[] = [
  {
    name: "bypane_present",
    description:
      "Show or update a visual surface in the user's companion bypane terminal pane (auto-opens a split pane in Rex or tmux if not running). Supports markdown (with interactive checkboxes), file (code/text/binary QuickLook), image (inline PNG), table, chart (braille), and log.",
    inputSchema: {
      type: "object",
      required: ["kind"],
      properties: {
        id: { type: "string", description: "Stable surface ID to update an existing tab in place." },
        kind: { type: "string", enum: ["markdown", "file", "image", "table", "chart", "log"] },
        title: { type: "string", description: "Short tab title." },
        focus: { type: "boolean", description: "Whether to focus this tab (default true for new tabs)." },
        content: { type: "string", description: "Markdown or inline text content (for kind=markdown or file)." },
        path: { type: "string", description: "File or image path (for kind=file or image)." },
        caption: { type: "string", description: "Optional caption (for kind=image or chart)." },
        highlightStart: { type: "number", description: "1-based start line to highlight (for kind=file)." },
        highlightEnd: { type: "number", description: "1-based end line to highlight (for kind=file)." },
        columns: {
          type: "array",
          description: "Table columns as strings or { key, label, width?, align? } (for kind=table).",
          items: {},
        },
        rows: {
          type: "array",
          description: "Table rows as string arrays or objects keyed by column key (for kind=table).",
          items: {},
        },
        series: {
          type: "array",
          description: "Chart series [{ name, values: number[], color? }] (for kind=chart).",
          items: {
            type: "object",
            required: ["name", "values"],
            properties: {
              name: { type: "string" },
              values: { type: "array", items: { type: "number" } },
              color: { type: "string" },
            },
          },
        },
        unit: { type: "string", description: "Unit suffix for chart values (e.g. 'ms', '%')." },
        min: { type: "number" },
        max: { type: "number" },
        lines: { type: "array", items: { type: "string" }, description: "Log lines (for kind=log)." },
        append: { type: "boolean", description: "Append lines instead of replacing (for kind=log)." },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "bypane_append_log",
    description: "Append one or more lines to an existing bypane log surface.",
    inputSchema: {
      type: "object",
      required: ["surfaceId", "lines"],
      properties: {
        surfaceId: { type: "string" },
        lines: { type: "array", items: { type: "string" } },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "bypane_ask",
    description:
      "Present an interactive human-only decision prompt (select, multiselect, text, or confirm) in bypane. By default waits until the user submits or cancels; agents cannot submit on the user's behalf.",
    inputSchema: {
      type: "object",
      required: ["mode", "prompt"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        mode: { type: "string", enum: ["select", "multiselect", "text", "confirm"] },
        prompt: { type: "string", description: "Clear question for the user." },
        context: { type: "string", description: "Optional Markdown context shown above the prompt." },
        options: {
          type: "array",
          description: "Choices as strings or { value, label } (for select/multiselect).",
          items: {},
        },
        defaultValue: { description: "Default option value (string) or values (string[])." },
        placeholder: { type: "string" },
        confirmLabel: { type: "string" },
        cancelLabel: { type: "string" },
        wait: { type: "boolean", description: "Block until human submits (default true)." },
        timeoutMs: { type: "number", description: "Optional wait timeout in milliseconds." },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "bypane_list",
    description: "List all open surfaces/tabs in the user's bypane workspace.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "bypane_state",
    description:
      "Read the current interactive state of a surface (or the entire active workspace): checked Markdown tasks, human-added notes, selected table rows, active filters, and ask answers.",
    inputSchema: {
      type: "object",
      properties: {
        surfaceId: { type: "string", description: "Optional surface ID; omits to return workspace + active surface." },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "bypane_close",
    description: "Close a surface tab by ID (or the currently active tab).",
    inputSchema: {
      type: "object",
      properties: {
        surfaceId: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "bypane_snapshot",
    description: "Read the live rendered TUI screen and interactive component tree via tui/agent.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "bypane_act",
    description:
      "Perform non-destructive UI actions on visible bypane components (e.g. open tab, scroll, filter, pre-highlight). Human-gated ask submissions and notes are strictly blocked.",
    inputSchema: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            required: ["ref", "action"],
            properties: {
              ref: { type: "string" },
              action: { type: "string" },
              args: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

type JsonObj = Record<string, unknown>

function isObj(v: unknown): v is JsonObj {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

export async function handleMcpToolCall(
  session: string,
  toolName: string,
  rawArgs: unknown,
  autoDock = true,
): Promise<{ text: string; isError: boolean }> {
  const args = isObj(rawArgs) ? rawArgs : {}
  const reqId = `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const origin = detectCallerOrigin("mcp")

  let ipcReq: IpcRequest
  if (toolName === "bypane_present") {
    const payload = { ...args, origin } as unknown as PresentInput
    ipcReq = { id: reqId, op: "present", payload }
  } else if (toolName === "bypane_append_log") {
    const surfaceId = String(args.surfaceId ?? "")
    const lines = Array.isArray(args.lines) ? args.lines.map((l) => String(l)) : []
    ipcReq = { id: reqId, op: "append_log", surfaceId, lines }
  } else if (toolName === "bypane_ask") {
    const payload: PresentAskInput = {
      id: typeof args.id === "string" ? args.id : undefined,
      kind: "ask",
      title: typeof args.title === "string" ? args.title : "Decision",
      mode: (args.mode as PresentAskInput["mode"]) || "select",
      prompt: String(args.prompt ?? ""),
      context: typeof args.context === "string" ? args.context : undefined,
      options: Array.isArray(args.options) ? (args.options as PresentAskInput["options"]) : undefined,
      defaultValue: args.defaultValue as PresentAskInput["defaultValue"],
      placeholder: typeof args.placeholder === "string" ? args.placeholder : undefined,
      confirmLabel: typeof args.confirmLabel === "string" ? args.confirmLabel : undefined,
      cancelLabel: typeof args.cancelLabel === "string" ? args.cancelLabel : undefined,
      origin,
      focus: true,
    }
    const wait = args.wait !== false
    if (wait) {
      ipcReq = {
        id: reqId,
        op: "ask_wait",
        payload,
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
      }
    } else {
      ipcReq = { id: reqId, op: "present", payload }
    }
  } else if (toolName === "bypane_list") {
    ipcReq = { id: reqId, op: "list" }
  } else if (toolName === "bypane_state") {
    ipcReq = {
      id: reqId,
      op: "get_state",
      surfaceId: typeof args.surfaceId === "string" ? args.surfaceId : undefined,
    }
  } else if (toolName === "bypane_close") {
    ipcReq = {
      id: reqId,
      op: "close",
      surfaceId: typeof args.surfaceId === "string" ? args.surfaceId : undefined,
    }
  } else if (toolName === "bypane_snapshot") {
    ipcReq = { id: reqId, op: "snapshot" }
  } else if (toolName === "bypane_act") {
    const steps = Array.isArray(args.steps)
      ? args.steps.map((s) => {
          const obj = isObj(s) ? s : {}
          return {
            ref: String(obj.ref ?? ""),
            action: String(obj.action ?? ""),
            args: Array.isArray(obj.args) ? obj.args.map((a) => String(a)) : [],
          }
        })
      : []
    ipcReq = { id: reqId, op: "act", steps }
  } else {
    return { text: `Unknown tool "${toolName}"`, isError: true }
  }

  try {
    const res = await sendIpc(session, ipcReq, {
      autoDock: autoDock && (toolName === "bypane_present" || toolName === "bypane_ask"),
    })
    if (!res.ok) {
      return { text: res.error || "bypane error", isError: true }
    }
    return { text: JSON.stringify(res.data ?? { ok: true }, null, 2), isError: false }
  } catch (err) {
    return { text: (err as Error).message, isError: true }
  }
}

export function serveMcpStdio(session: string): void {
  const send = (msg: string) => process.stdout.write(`${msg}\n`)
  const reply = (id: unknown, result: unknown) =>
    send(JSON.stringify({ jsonrpc: "2.0", id, result }))
  const fail = (id: unknown, code: number, message: string) =>
    send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }))

  const decoder = new TextDecoder()
  let buf = ""

  process.stdin.on("data", (chunk: Buffer | Uint8Array) => {
    buf += decoder.decode(chunk, { stream: true })
    let nl = buf.indexOf("\n")
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) void onMessage(line)
      nl = buf.indexOf("\n")
    }
  })

  async function onMessage(line: string) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      fail(null, -32700, "Invalid JSON")
      return
    }
    if (!isObj(parsed) || typeof parsed.method !== "string") return
    const method = parsed.method
    const id = parsed.id ?? null
    const params = isObj(parsed.params) ? parsed.params : {}
    if (id === null) return

    if (method === "initialize") {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : ""
      const version = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0]!
      reply(id, {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: "bypane", title: "bypane", version: "0.1.0" },
        instructions:
          "bypane is a visual companion terminal pane beside the user's chat. Use bypane_present to show Markdown plans/checklists, files/images, tables, charts, or logs, and bypane_ask for interactive human-only decisions. Use bypane_state to read back checked items and notes.",
      })
    } else if (method === "ping") {
      reply(id, {})
    } else if (method === "tools/list") {
      reply(id, { tools: TOOLS })
    } else if (method === "tools/call") {
      const toolName = typeof params.name === "string" ? params.name : ""
      const result = await handleMcpToolCall(session, toolName, params.arguments)
      reply(id, {
        content: [{ type: "text", text: result.text }],
        isError: result.isError,
      })
    } else {
      fail(id, -32601, `Unknown method "${method}"`)
    }
  }
}
