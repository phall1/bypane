import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import {
  type ActivityEvent,
  type ActivityStatus,
  appendActivitySpool,
  classifyShellCommand,
  computeLineDelta,
  isSubstantiveActivityEvent,
  parsePatchFiles,
  shortPath,
  tryClaimActivityAutoOpen,
} from "./activity.ts"
import { loadConfig } from "./config.ts"
import { sendIpc, socketPathFor } from "./ipc.ts"
import type { McpCommandSpec } from "./mcp-register.ts"
import { autoDockPane, canAutoDock, detectCallerOrigin, resolveSessionKey } from "./multiplexer.ts"

export type HookTargetId = "claude" | "codex" | "agy" | "opencode"

export interface HookTarget {
  id: HookTargetId
  label: string
  configPath: string
  detected: boolean
  installed: boolean
}

export interface HookInstallResult {
  id: HookTargetId
  path: string
  status: "installed" | "updated" | "failed"
  via: string
  error?: string
}

export interface HookRemoveResult {
  id: HookTargetId
  path: string
  status: "removed" | "missing" | "failed"
  via: string
  error?: string
}

export const OPENCODE_HOOK_MARKER = "// BYPANE_MANAGED_HOOK=opencode"

function homeDir(overrideHome?: string): string {
  return overrideHome || process.env.HOME || homedir()
}

function hasBinary(name: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [name], {
      stdio: "ignore",
      timeout: 1500,
    })
    return true
  } catch {
    return false
  }
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Malformed JSON -> leave empty fallback.
  }
  return {}
}

function writeJsonSafe(filePath: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const existed = existsSync(filePath)
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    ...(existed ? {} : { mode: 0o600 }),
  })
}

function isBypaneHookCommand(cmd: unknown): boolean {
  if (typeof cmd !== "string") return false
  return /\bbypane\b[^\n]*\bhook\s+(claude|codex|agy|opencode)\b/.test(cmd) ||
    /\bcli\.(ts|js)\b[^\n]*\bhook\s+(claude|codex|agy|opencode)\b/.test(cmd)
}

function entryHasBypaneHook(entry: unknown): boolean {
  if (!entry || typeof entry !== "object") return false
  const obj = entry as Record<string, unknown>
  if (isBypaneHookCommand(obj.command)) return true
  if (Array.isArray(obj.hooks)) {
    return obj.hooks.some((h) => h && typeof h === "object" && isBypaneHookCommand((h as Record<string, unknown>).command))
  }
  return false
}

function hasHooksBagInstalled(filePath: string): boolean {
  const doc = readJsonSafe(filePath)
  const hooks = doc.hooks
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return false
  for (const val of Object.values(hooks as Record<string, unknown>)) {
    if (Array.isArray(val) && val.some(entryHasBypaneHook)) return true
  }
  return false
}

function hasAgyHookInstalled(filePath: string): boolean {
  const doc = readJsonSafe(filePath)
  return Boolean(doc.bypane && typeof doc.bypane === "object")
}

function hasOpencodePluginInstalled(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  try {
    return readFileSync(filePath, "utf8").includes(OPENCODE_HOOK_MARKER)
  } catch {
    return false
  }
}

export function discoverHookTargets(overrideHome?: string): HookTarget[] {
  const home = homeDir(overrideHome)
  const checkBin = !overrideHome

  const claudePath = join(home, ".claude", "settings.json")
  const codexPath = join(home, ".codex", "hooks.json")
  const agyPath = join(home, ".gemini", "config", "hooks.json")
  const opencodePath = join(home, ".config", "opencode", "plugins", "bypane-activity.js")

  return [
    {
      id: "claude",
      label: "Claude Code (~/.claude/settings.json)",
      configPath: claudePath,
      detected:
        existsSync(join(home, ".claude")) ||
        existsSync(claudePath) ||
        (checkBin && hasBinary("claude")),
      installed: hasHooksBagInstalled(claudePath),
    },
    {
      id: "codex",
      label: "Codex (~/.codex/hooks.json)",
      configPath: codexPath,
      detected:
        existsSync(join(home, ".codex")) ||
        existsSync(codexPath) ||
        (checkBin && hasBinary("codex")),
      installed: hasHooksBagInstalled(codexPath),
    },
    {
      id: "agy",
      label: "Antigravity (~/.gemini/config/hooks.json)",
      configPath: agyPath,
      detected:
        existsSync(join(home, ".gemini")) ||
        existsSync(agyPath) ||
        (checkBin && hasBinary("agy")),
      installed: hasAgyHookInstalled(agyPath),
    },
    {
      id: "opencode",
      label: "OpenCode (~/.config/opencode/plugins/bypane-activity.js)",
      configPath: opencodePath,
      detected:
        existsSync(join(home, ".config", "opencode")) ||
        existsSync(join(home, ".opencode")) ||
        (checkBin && hasBinary("opencode")),
      installed: hasOpencodePluginInstalled(opencodePath),
    },
  ]
}

function shellEscape(arg: string): string {
  if (/^[a-zA-Z0-9._/:=-]+$/.test(arg)) return arg
  return `'${arg.replace(/'/g, "'\\''")}'`
}

export function buildHookShellCommand(mcpSpec: McpCommandSpec, harness: HookTargetId): string {
  // Replace trailing "mcp" arg with ["hook", harness] so cli/npx/dev-node paths stay identical.
  const baseArgs = mcpSpec.args.length > 0 && mcpSpec.args[mcpSpec.args.length - 1] === "mcp"
    ? mcpSpec.args.slice(0, -1)
    : mcpSpec.args
  const full = [mcpSpec.command, ...baseArgs, "hook", harness].map(shellEscape).join(" ")
  if (harness === "agy") {
    // agy requires valid JSON on stdout; `bypane hook agy` always prints `{}` and exits 0.
    return `${full} 2>/dev/null || printf '{}'`
  }
  return `${full} 2>/dev/null || true`
}

function buildOpencodePluginSource(mcpSpec: McpCommandSpec): string {
  const baseArgs = mcpSpec.args.length > 0 && mcpSpec.args[mcpSpec.args.length - 1] === "mcp"
    ? mcpSpec.args.slice(0, -1)
    : mcpSpec.args
  const cmdJson = JSON.stringify(mcpSpec.command)
  const argsJson = JSON.stringify([...baseArgs, "hook", "opencode"])

  return `${OPENCODE_HOOK_MARKER}
// Managed by "bypane hooks setup". Remove with "bypane hooks remove --target opencode".
import { spawn } from "node:child_process";

const CMD = ${cmdJson};
const ARGS = ${argsJson};
const childSessions = new Map();

function emit(payload) {
  try {
    const child = spawn(CMD, ARGS, {
      stdio: ["pipe", "ignore", "ignore"],
      env: process.env,
    });
    child.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  } catch {
    // Fail open: never block OpenCode.
  }
}

export const BypaneActivityPlugin = async ({ directory } = {}) => ({
  "tool.execute.before": async (input, output) => {
    emit({
      event: "tool.execute.before",
      tool: input?.tool,
      callID: input?.callID,
      sessionID: input?.sessionID,
      parentID: input?.sessionID ? childSessions.get(input.sessionID) : undefined,
      args: output?.args ?? input?.args ?? {},
      cwd: directory || process.cwd(),
    });
  },
  "tool.execute.after": async (input, output) => {
    emit({
      event: "tool.execute.after",
      tool: input?.tool,
      callID: input?.callID,
      sessionID: input?.sessionID,
      parentID: input?.sessionID ? childSessions.get(input.sessionID) : undefined,
      args: output?.args ?? input?.args ?? {},
      output: typeof output?.output === "string" ? output.output.slice(0, 1200) : undefined,
      title: output?.title,
      error: output?.metadata?.exit && output.metadata.exit !== 0 ? \`exit \${output.metadata.exit}\` : undefined,
      exitCode: typeof output?.metadata?.exit === "number" ? output.metadata.exit : undefined,
      cwd: directory || process.cwd(),
    });
  },
  event: async ({ event }) => {
    const type = event?.type;
    const props = event?.properties ?? {};
    const info = props.info;
    if (info?.id && info.parentID) {
      childSessions.set(info.id, info.parentID);
      if (type === "session.created") {
        emit({
          event: "subagent.start",
          sessionID: info.id,
          parentID: info.parentID,
          title: info.title || "Subagent",
          cwd: directory || process.cwd(),
        });
      }
    }
    if (type === "session.idle" && props.sessionID && childSessions.has(props.sessionID)) {
      emit({
        event: "subagent.stop",
        sessionID: props.sessionID,
        parentID: childSessions.get(props.sessionID),
        cwd: directory || process.cwd(),
      });
    }
    if (type === "session.error") {
      emit({
        event: "session.error",
        sessionID: props.sessionID,
        error: typeof props.error === "string" ? props.error : JSON.stringify(props.error ?? "session error"),
        cwd: directory || process.cwd(),
      });
    }
  },
});

export default {
  id: "bypane.activity",
  server: BypaneActivityPlugin,
  setup() {},
};
`
}

function upsertJsonHooksBag(
  filePath: string,
  events: { name: string; matcher?: string }[],
  command: string,
): void {
  const doc = readJsonSafe(filePath)
  const hooks =
    doc.hooks && typeof doc.hooks === "object" && !Array.isArray(doc.hooks)
      ? { ...(doc.hooks as Record<string, unknown>) }
      : {}

  for (const ev of events) {
    const existing = Array.isArray(hooks[ev.name]) ? [...(hooks[ev.name] as unknown[])] : []
    const cleaned = existing.filter((entry) => !entryHasBypaneHook(entry))
    const newEntry: Record<string, unknown> = {
      ...(ev.matcher ? { matcher: ev.matcher } : {}),
      hooks: [{ type: "command", command, timeout: 5 }],
    }
    cleaned.push(newEntry)
    hooks[ev.name] = cleaned
  }

  writeJsonSafe(filePath, { ...doc, hooks })
}

function removeFromJsonHooksBag(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  const doc = readJsonSafe(filePath)
  if (!doc.hooks || typeof doc.hooks !== "object" || Array.isArray(doc.hooks)) return false
  const hooks = { ...(doc.hooks as Record<string, unknown>) }
  let changed = false

  for (const [eventName, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue
    const next = list.filter((entry) => !entryHasBypaneHook(entry))
    if (next.length !== list.length) {
      changed = true
      if (next.length === 0) {
        delete hooks[eventName]
      } else {
        hooks[eventName] = next
      }
    }
  }
  if (!changed) return false
  writeJsonSafe(filePath, { ...doc, hooks })
  return true
}

export function installHookTarget(
  target: HookTarget,
  mcpSpec: McpCommandSpec,
): HookInstallResult {
  const status: "installed" | "updated" = target.installed ? "updated" : "installed"
  try {
    if (target.id === "claude") {
      const cmd = buildHookShellCommand(mcpSpec, "claude")
      upsertJsonHooksBag(
        target.configPath,
        [
          { name: "PreToolUse", matcher: "*" },
          { name: "PostToolUse", matcher: "*" },
          { name: "PostToolUseFailure", matcher: "*" },
          { name: "SubagentStart" },
          { name: "SubagentStop" },
          { name: "Stop" },
        ],
        cmd,
      )
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    if (target.id === "codex") {
      const cmd = buildHookShellCommand(mcpSpec, "codex")
      upsertJsonHooksBag(
        target.configPath,
        [
          { name: "PreToolUse" },
          { name: "PostToolUse" },
          { name: "SubagentStart" },
          { name: "SubagentStop" },
          { name: "Stop" },
        ],
        cmd,
      )
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    if (target.id === "agy") {
      const cmd = buildHookShellCommand(mcpSpec, "agy")
      const doc = readJsonSafe(target.configPath)
      // Deliberately omit PreToolUse on agy so bypane never interferes with permission decisions.
      doc.bypane = {
        SessionStart: [{ type: "command", command: cmd, timeout: 5 }],
        PostToolUse: [
          {
            matcher: "*",
            hooks: [{ type: "command", command: cmd, timeout: 5 }],
          },
        ],
        Stop: [{ type: "command", command: cmd, timeout: 5 }],
      }
      writeJsonSafe(target.configPath, doc)
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    // OpenCode standalone plugin
    mkdirSync(dirname(target.configPath), { recursive: true })
    writeFileSync(target.configPath, buildOpencodePluginSource(mcpSpec), "utf8")
    return { id: target.id, path: target.configPath, status, via: target.configPath }
  } catch (err) {
    return {
      id: target.id,
      path: target.configPath,
      status: "failed",
      via: target.id,
      error: (err as Error).message,
    }
  }
}

export function removeHookTarget(target: HookTarget): HookRemoveResult {
  if (!target.installed) {
    return { id: target.id, path: target.configPath, status: "missing", via: target.id }
  }
  try {
    if (target.id === "claude" || target.id === "codex") {
      const removed = removeFromJsonHooksBag(target.configPath)
      return {
        id: target.id,
        path: target.configPath,
        status: removed ? "removed" : "missing",
        via: target.configPath,
      }
    }
    if (target.id === "agy") {
      const doc = readJsonSafe(target.configPath)
      if (!("bypane" in doc)) {
        return { id: target.id, path: target.configPath, status: "missing", via: target.configPath }
      }
      delete doc.bypane
      writeJsonSafe(target.configPath, doc)
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }
    if (existsSync(target.configPath) && hasOpencodePluginInstalled(target.configPath)) {
      unlinkSync(target.configPath)
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }
    return { id: target.id, path: target.configPath, status: "missing", via: target.configPath }
  } catch (err) {
    return {
      id: target.id,
      path: target.configPath,
      status: "failed",
      via: target.id,
      error: (err as Error).message,
    }
  }
}

// ---------------------------------------------------------------------------
// Harness payload normalization -> canonical ActivityEvent[]
// ---------------------------------------------------------------------------

type JsonObj = Record<string, unknown>

function asObj(v: unknown): JsonObj {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObj) : {}
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined
}

function extractOutputText(val: unknown): string | undefined {
  if (typeof val === "string") return val.slice(0, 1200)
  if (!val || typeof val !== "object") return undefined
  const obj = val as JsonObj
  const candidate =
    asStr(obj.stdout) ??
    asStr(obj.stderr) ??
    asStr(obj.output) ??
    asStr(obj.text) ??
    asStr(obj.message) ??
    asStr(obj.error)
  return candidate ? candidate.slice(0, 1200) : undefined
}

function isBypaneSelfTool(toolName: string, input: JsonObj): boolean {
  const lower = toolName.toLowerCase()
  if (lower.startsWith("bypane_") || lower.includes("mcp__bypane__")) return true
  if (lower === "call_mcp_tool" && asStr(input.ServerName)?.toLowerCase() === "bypane") return true
  const cmd = asStr(input.command) ?? asStr(input.CommandLine) ?? asStr(input.cmd)
  if (cmd && /^\s*(?:npx\s+(?:-y\s+)?@bypane\/cli|bypane)\b/.test(cmd)) return true
  return false
}

function makeEventId(harness: string): string {
  return `hk-${harness}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function normalizeToolCall(opts: {
  harness: HookTargetId
  toolName: string
  input: JsonObj
  status: ActivityStatus
  callId?: string
  branchId?: string
  branchLabel?: string
  cwd?: string
  output?: string
  error?: string
  exitCode?: number
  ts: number
}): ActivityEvent[] {
  const { harness, toolName, input, status, callId, branchId, branchLabel, cwd, output, error, exitCode, ts } = opts
  if (!toolName || isBypaneSelfTool(toolName, input)) return []

  const lower = toolName.toLowerCase()
  const filePathRaw =
    asStr(input.file_path) ??
    asStr(input.path) ??
    asStr(input.Path) ??
    asStr(input.filePath) ??
    asStr(input.target_file) ??
    asStr(input.TargetFile)
  const absPath = filePathRaw ? (cwd ? resolve(cwd, filePathRaw) : filePathRaw) : undefined

  // 1. Subagent launch tools (Claude Agent/Task, agy invoke_subagent, OpenCode task)
  if (lower === "agent" || lower === "task" || lower === "invoke_subagent") {
    const role =
      asStr(input.Role) ??
      asStr(input.subagent_type) ??
      asStr(input.description) ??
      asStr(input.TypeName) ??
      "Subagent"
    const prompt = asStr(input.Prompt) ?? asStr(input.prompt)
    const subBranch = callId || makeEventId(harness)
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: "subagent",
        status,
        callId: subBranch,
        branchId: subBranch,
        branchLabel: role,
        title: status === "running" ? `Spawned ${role}` : status === "error" ? `${role} failed` : `${role} finished`,
        detail: error || (prompt ? prompt.slice(0, 240) : undefined),
        tool: toolName,
        cwd,
      },
    ]
  }

  // 2. Patch tools (Codex apply_patch / multi-file patch)
  if (lower === "apply_patch" || lower === "patch") {
    const patchText = asStr(input.patch) ?? asStr(input.input) ?? asStr(input.diff) ?? asStr(input.raw)
    if (patchText) {
      const files = parsePatchFiles(patchText)
      if (files.length > 0) {
        return files.map((f, idx) => {
          const full = cwd ? resolve(cwd, f.path) : f.path
          return {
            id: makeEventId(harness),
            ts: ts + idx,
            source: "hook",
            harness,
            kind: "edit",
            status,
            callId: callId ? `${callId}:${idx}` : undefined,
            branchId,
            branchLabel,
            tool: toolName,
            title: `${f.created ? "Created" : "Edited"} ${shortPath(full, cwd)}`,
            path: full,
            added: f.added,
            removed: f.removed,
            detail: error,
            cwd,
          }
        })
      }
    }
  }

  // 3. Edit / Write tools
  if (
    lower === "edit" ||
    lower === "multiedit" ||
    lower === "write" ||
    lower === "notebookedit" ||
    lower === "edit_file" ||
    lower === "write_file" ||
    lower === "replace_file_content" ||
    lower === "multi_replace_file_content"
  ) {
    let added = 0
    let removed = 0
    if (lower === "write" || lower === "write_file") {
      const content = asStr(input.content) ?? asStr(input.Content) ?? ""
      added = content ? content.split(/\r?\n/).length : 0
    } else if (Array.isArray(input.edits) || Array.isArray(input.Edits)) {
      const list = (input.edits ?? input.Edits) as unknown[]
      for (const item of list) {
        const obj = asObj(item)
        const d = computeLineDelta(
          asStr(obj.old_string) ?? asStr(obj.Target) ?? asStr(obj.oldString),
          asStr(obj.new_string) ?? asStr(obj.Replacement) ?? asStr(obj.newString),
        )
        added += d.added
        removed += d.removed
      }
    } else {
      const d = computeLineDelta(
        asStr(input.old_string) ?? asStr(input.Target) ?? asStr(input.oldString) ?? asStr(input.TargetContent),
        asStr(input.new_string) ?? asStr(input.Replacement) ?? asStr(input.newString) ?? asStr(input.ReplacementContent),
      )
      added = d.added
      removed = d.removed
    }

    const disp = absPath ? shortPath(absPath, cwd) : toolName
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: "edit",
        status,
        callId,
        branchId,
        branchLabel,
        tool: toolName,
        title: `${lower.includes("write") ? "Write" : "Edit"} ${disp}`,
        path: absPath,
        startLine: asNum(input.StartLine) ?? asNum(input.start_line),
        endLine: asNum(input.EndLine) ?? asNum(input.end_line),
        added,
        removed,
        detail: error,
        cwd,
      },
    ]
  }

  // 4. Shell / command execution tools
  if (
    lower === "bash" ||
    lower === "run_command" ||
    lower === "shell" ||
    lower === "shell_command" ||
    lower === "exec_command" ||
    lower === "terminal"
  ) {
    const command =
      asStr(input.command) ??
      asStr(input.CommandLine) ??
      asStr(input.cmd) ??
      (Array.isArray(input.command) ? (input.command as unknown[]).map(String).join(" ") : undefined) ??
      ""
    const cls = classifyShellCommand(command)
    if (cls.ignore && status !== "error") return []
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: cls.kind,
        status,
        callId,
        branchId,
        branchLabel,
        tool: toolName,
        title: asStr(input.toolSummary) ?? asStr(input.description) ?? cls.label,
        command: command || undefined,
        exitCode,
        detail: error || output,
        cwd,
      },
    ]
  }

  // 5. Read / search / exploration tools
  if (
    lower === "read" ||
    lower === "read_file" ||
    lower === "view_file" ||
    lower === "glob" ||
    lower === "grep" ||
    lower === "grep_search" ||
    lower === "find_by_name" ||
    lower === "list_dir" ||
    lower === "ls" ||
    lower === "list" ||
    lower === "search_code" ||
    lower === "search_graph" ||
    lower === "get_code_snippet" ||
    lower === "websearch" ||
    lower === "webfetch" ||
    lower === "search_web"
  ) {
    const query = asStr(input.pattern) ?? asStr(input.query) ?? asStr(input.Query)
    const disp = absPath ? shortPath(absPath, cwd) : query ? `${toolName}: ${query.slice(0, 48)}` : toolName
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: "read",
        status,
        callId,
        branchId,
        branchLabel,
        tool: toolName,
        title: absPath ? `Read ${disp}` : disp,
        path: absPath,
        startLine: asNum(input.offset) ?? asNum(input.StartLine) ?? asNum(input.start_line),
        endLine: asNum(input.EndLine) ?? asNum(input.end_line),
        detail: error,
        cwd,
      },
    ]
  }

  // 6. Generic MCP / other tools -> keep concise or treat read-like MCP calls as exploration
  if (lower === "call_mcp_tool") {
    const server = asStr(input.ServerName) ?? "mcp"
    const subTool = asStr(input.ToolName) ?? "tool"
    const isReadLike = /(search|read|get|list|recall|query|fetch|trace)/i.test(subTool)
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: isReadLike ? "read" : "command",
        status,
        callId,
        branchId,
        branchLabel,
        tool: `${server}/${subTool}`,
        title: `${server} · ${subTool}`,
        detail: error,
        cwd,
      },
    ]
  }

  // Only emit unknown tools if they errored or look substantive
  if (status === "error") {
    return [
      {
        id: makeEventId(harness),
        ts,
        source: "hook",
        harness,
        kind: "error",
        status: "error",
        callId,
        branchId,
        branchLabel,
        tool: toolName,
        title: `${toolName} failed`,
        detail: error || output,
        cwd,
      },
    ]
  }
  return []
}

export function parseHarnessHookPayload(
  harness: HookTargetId,
  raw: unknown,
): { events: ActivityEvent[]; cwd?: string } {
  const obj = asObj(raw)
  const ts = Date.now()

  // 1. Antigravity (agy) camelCase contract
  if (harness === "agy") {
    const eventName = asStr(obj.hookEventName) ?? ""
    const cwd = asStr(obj.cwd) ?? (Array.isArray(obj.workspacePaths) ? asStr(obj.workspacePaths[0]) : undefined)
    if (eventName === "PostToolUse" || eventName === "PreToolUse") {
      const tc = asObj(obj.toolCall)
      const toolName = asStr(tc.name) ?? ""
      const args = asObj(tc.args)
      const err = asStr(obj.error)
      const status: ActivityStatus = eventName === "PreToolUse" ? "running" : err ? "error" : "done"
      return {
        cwd,
        events: normalizeToolCall({
          harness: "agy",
          toolName,
          input: args,
          status,
          callId: asStr(tc.id),
          cwd,
          error: err,
          ts,
        }),
      }
    }
    if (eventName === "Stop") {
      const err = asStr(obj.error)
      const reason = asStr(obj.terminationReason)
      if (err || reason === "ERROR") {
        return {
          cwd,
          events: [
            {
              id: makeEventId("agy"),
              ts,
              source: "hook",
              harness: "agy",
              kind: "error",
              status: "error",
              title: "Turn ended with error",
              detail: err || reason,
              cwd,
            },
          ],
        }
      }
    }
    return { cwd, events: [] }
  }

  // 2. OpenCode plugin payload
  if (harness === "opencode") {
    const evType = asStr(obj.event) ?? ""
    const cwd = asStr(obj.cwd)
    const parentId = asStr(obj.parentID)
    const sessionId = asStr(obj.sessionID)
    const branchId = parentId && sessionId ? sessionId : undefined

    if (evType === "tool.execute.before" || evType === "tool.execute.after") {
      const err = asStr(obj.error)
      const exitCode = asNum(obj.exitCode)
      const status: ActivityStatus =
        evType === "tool.execute.before" ? "running" : err || (exitCode !== undefined && exitCode !== 0) ? "error" : "done"
      return {
        cwd,
        events: normalizeToolCall({
          harness: "opencode",
          toolName: asStr(obj.tool) ?? "",
          input: asObj(obj.args),
          status,
          callId: asStr(obj.callID),
          branchId,
          cwd,
          output: asStr(obj.output),
          error: err,
          exitCode,
          ts,
        }),
      }
    }
    if (evType === "subagent.start" && sessionId) {
      const label = asStr(obj.title) ?? "Subagent"
      return {
        cwd,
        events: [
          {
            id: makeEventId("opencode"),
            ts,
            source: "hook",
            harness: "opencode",
            kind: "subagent",
            status: "running",
            callId: sessionId,
            branchId: sessionId,
            branchLabel: label,
            title: `Spawned ${label}`,
            cwd,
          },
        ],
      }
    }
    if (evType === "subagent.stop" && sessionId) {
      return {
        cwd,
        events: [
          {
            id: makeEventId("opencode"),
            ts,
            source: "hook",
            harness: "opencode",
            kind: "subagent",
            status: "done",
            callId: sessionId,
            branchId: sessionId,
            title: "Subagent finished",
            cwd,
          },
        ],
      }
    }
    if (evType === "session.error") {
      return {
        cwd,
        events: [
          {
            id: makeEventId("opencode"),
            ts,
            source: "hook",
            harness: "opencode",
            kind: "error",
            status: "error",
            branchId,
            title: "Session error",
            detail: asStr(obj.error),
            cwd,
          },
        ],
      }
    }
    return { cwd, events: [] }
  }

  // 3. Claude Code & Codex snake_case lifecycle hooks
  const eventName = asStr(obj.hook_event_name) ?? asStr(obj.event) ?? ""
  const cwd = asStr(obj.cwd)
  const agentId = asStr(obj.agent_id) ?? asStr(obj.subagent_id)
  const agentType = asStr(obj.agent_type) ?? asStr(obj.subagent_type)

  if (eventName === "SubagentStart") {
    const id = agentId || makeEventId(harness)
    const label = agentType || "Subagent"
    return {
      cwd,
      events: [
        {
          id: makeEventId(harness),
          ts,
          source: "hook",
          harness,
          kind: "subagent",
          status: "running",
          callId: id,
          branchId: id,
          branchLabel: label,
          title: `Spawned ${label}`,
          cwd,
        },
      ],
    }
  }

  if (eventName === "SubagentStop") {
    const id = agentId || makeEventId(harness)
    const label = agentType || "Subagent"
    const err = asStr(obj.error)
    return {
      cwd,
      events: [
        {
          id: makeEventId(harness),
          ts,
          source: "hook",
          harness,
          kind: "subagent",
          status: err ? "error" : "done",
          callId: id,
          branchId: id,
          branchLabel: label,
          title: err ? `${label} failed` : `${label} finished`,
          detail: err,
          cwd,
        },
      ],
    }
  }

  if (eventName === "PreToolUse" || eventName === "PostToolUse" || eventName === "PostToolUseFailure") {
    const toolName = asStr(obj.tool_name) ?? asStr(obj.tool) ?? ""
    const input = asObj(obj.tool_input ?? obj.input)
    const respObj = asObj(obj.tool_response ?? obj.tool_result)
    const exitCode = asNum(respObj.exit_code ?? respObj.exitCode ?? obj.exit_code)
    const err =
      asStr(obj.error) ??
      asStr(respObj.error) ??
      (eventName === "PostToolUseFailure" ? extractOutputText(obj.tool_response) ?? "tool failed" : undefined)
    const isErr = eventName === "PostToolUseFailure" || Boolean(err) || (exitCode !== undefined && exitCode !== 0)
    const status: ActivityStatus = eventName === "PreToolUse" ? "running" : isErr ? "error" : "done"
    const callId = asStr(obj.tool_use_id) ?? asStr(obj.call_id)
    const output = extractOutputText(obj.tool_response ?? obj.tool_result)

    return {
      cwd,
      events: normalizeToolCall({
        harness,
        toolName,
        input,
        status,
        callId,
        branchId: agentId,
        branchLabel: agentType,
        cwd,
        output,
        error: isErr ? err || output : undefined,
        exitCode,
        ts,
      }),
    }
  }

  if (eventName === "StopFailure") {
    return {
      cwd,
      events: [
        {
          id: makeEventId(harness),
          ts,
          source: "hook",
          harness,
          kind: "error",
          status: "error",
          title: "Agent turn failed",
          detail: asStr(obj.error) ?? asStr(obj.reason),
          cwd,
        },
      ],
    }
  }

  return { cwd, events: [] }
}

export interface IngestHookOptions {
  /** Override whether substantive hook events may auto-open bypane once per session. */
  autoOpen?: boolean
  /** Override HOME directory for reading bypane config (used in tests). */
  overrideHome?: string
  /** Optional custom dock callback (used in tests). */
  onAutoDock?: (session: string) => { ok: boolean; via?: string; error?: string }
}

/**
 * Reads a hook payload from stdin, spools normalized events, and either delivers live to an already-open
 * bypane socket or auto-opens once per session on the first substantive event (edit/test/git/subagent/error)
 * when `activityAutoDock` is enabled. Always fails open (exit 0).
 */
export async function ingestHookPayload(
  harness: HookTargetId,
  rawText: string,
  explicitSession?: string,
  options: IngestHookOptions = {},
): Promise<{ session: string; count: number; deliveredLive: boolean; autoOpened: boolean }> {
  let parsed: unknown = null
  const trimmed = rawText.trim()
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return { session: resolveSessionKey(explicitSession), count: 0, deliveredLive: false, autoOpened: false }
    }
  }

  const { events, cwd } = parseHarnessHookPayload(harness, parsed)
  const session = resolveSessionKey(explicitSession, cwd)
  if (events.length === 0) {
    return { session, count: 0, deliveredLive: false, autoOpened: false }
  }

  appendActivitySpool(session, events)

  const sockPath = socketPathFor(session)
  if (!existsSync(sockPath)) {
    const envDisabled = process.env.BYPANE_ACTIVITY_AUTODOCK === "0" || process.env.BYPANE_ACTIVITY_AUTODOCK === "false"
    const hasSubstantive = events.some(isSubstantiveActivityEvent)
    if (options.autoOpen !== false && !envDisabled && hasSubstantive) {
      const cfg = loadConfig(options.overrideHome)
      const dockAllowed = options.onAutoDock ? true : canAutoDock()
      if (cfg.autoDock && cfg.activityAutoDock && dockAllowed && tryClaimActivityAutoOpen(session)) {
        const res = options.onAutoDock ? options.onAutoDock(session) : autoDockPane(session)
        return { session, count: events.length, deliveredLive: false, autoOpened: res.ok }
      }
    }
    return { session, count: events.length, deliveredLive: false, autoOpened: false }
  }

  // Pane is already open: mark this session as opened so dismissing with `q` won't re-pop on the next edit.
  tryClaimActivityAutoOpen(session)

  try {
    const origin = detectCallerOrigin(harness)
    if (cwd) origin.cwd = cwd
    await sendIpc(
      session,
      {
        id: `hook-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        op: "activity_event",
        events,
        origin,
        focus: false,
      },
      { autoDock: false, timeoutMs: 300 },
    )
    return { session, count: events.length, deliveredLive: true, autoOpened: false }
  } catch {
    return { session, count: events.length, deliveredLive: false, autoOpened: false }
  }
}

export function hookInstalledSummary(overrideHome?: string): { installed: HookTargetId[]; detected: HookTargetId[] } {
  const targets = discoverHookTargets(overrideHome)
  return {
    installed: targets.filter((t) => t.installed).map((t) => t.id),
    detected: targets.filter((t) => t.detected).map((t) => t.id),
  }
}

/** Tiny helper used by tests & CLI to verify a filename label. */
export function hookFileBasename(filePath: string): string {
  return basename(filePath)
}
