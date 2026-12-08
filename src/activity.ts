import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, relative } from "node:path"
import { join } from "node:path"
import { socketDir } from "./ipc.ts"

export type ActivitySource = "hook" | "agent"
export type ActivityHarness = "claude" | "codex" | "agy" | "opencode" | "agent" | string
export type ActivityViewMode = "milestones" | "files" | "all"
export type ActivityStatus = "running" | "done" | "error"

export type ActivityKind =
  | "phase"
  | "read"
  | "edit"
  | "command"
  | "test"
  | "git"
  | "subagent"
  | "milestone"
  | "note"
  | "error"

export interface ActivityArtifact {
  kind: "file" | "diff" | "command" | "pr" | "url" | "badge"
  label: string
  path?: string
  line?: number
  endLine?: number
  added?: number
  removed?: number
  tone?: "default" | "success" | "warn" | "error" | "primary" | "muted"
}

export interface ActivityEvent {
  id: string
  ts: number
  source: ActivitySource
  harness?: ActivityHarness
  kind: ActivityKind
  status?: ActivityStatus
  phase?: string
  title: string
  detail?: string
  tool?: string
  path?: string
  startLine?: number
  endLine?: number
  added?: number
  removed?: number
  command?: string
  exitCode?: number
  durationMs?: number
  branchId?: string
  branchLabel?: string
  callId?: string
  cwd?: string
  artifacts?: ActivityArtifact[]
}

export interface ActivityFileEntry {
  path: string
  displayPath: string
  action: "edited" | "created" | "read"
  edits: number
  reads: number
  added: number
  removed: number
  lastTs: number
  lastPhase?: string
  lastLine?: number
  lastEndLine?: number
}

export interface ActivityChildItem {
  id: string
  kind: ActivityKind
  status: ActivityStatus
  title: string
  detail?: string
  path?: string
  displayPath?: string
  line?: number
  endLine?: number
  added?: number
  removed?: number
  command?: string
  exitCode?: number
  durationMs?: number
  ts: number
  count?: number
}

export type ActivityRowType = "phase" | "milestone" | "group" | "child" | "branch_start" | "branch_end" | "event"

export interface ActivityRailRow {
  id: string
  rowType: ActivityRowType
  phase: string
  branchId: string
  branchLabel?: string
  lane: number
  activeLanes: number[]
  kind: ActivityKind
  status: ActivityStatus
  title: string
  subtitle?: string
  detail?: string
  ts: number
  durationMs?: number
  path?: string
  line?: number
  endLine?: number
  command?: string
  exitCode?: number
  artifacts: ActivityArtifact[]
  children: ActivityChildItem[]
  collapsible: boolean
  parentGroupId?: string
  source: ActivitySource
  harness?: string
  /** Number of raw events folded into this row. */
  rawCount: number
}

export interface AggregatedActivity {
  rows: ActivityRailRow[]
  allRows: ActivityRailRow[]
  files: ActivityFileEntry[]
  stats: {
    rawEvents: number
    milestones: number
    filesEdited: number
    filesRead: number
    added: number
    removed: number
    testsPassed: number
    testsFailed: number
    subagents: number
    errors: number
    running: number
    hooksActive: boolean
    harnesses: string[]
  }
}

const MAX_SPOOL_EVENTS = 1500
const MAX_SPOOL_BYTES = 1_500_000

export function activitySpoolPathFor(session: string): string {
  const safe = session.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 72)
  return join(socketDir(), `${safe}.activity.jsonl`)
}

export function activityAutoOpenedPathFor(session: string): string {
  const safe = session.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 72)
  return join(socketDir(), `${safe}.activity.opened`)
}

/**
 * Atomically claims the once-per-session auto-open slot for hook-triggered Activity docking.
 * Returns true only for the first caller so parallel hooks never double-split and pressing `q`
 * keeps the pane closed for the rest of the session.
 */
export function tryClaimActivityAutoOpen(session: string): boolean {
  const marker = activityAutoOpenedPathFor(session)
  mkdirSync(socketDir(), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(marker, `${Date.now()}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" })
    return true
  } catch {
    return false
  }
}

export function clearActivityAutoOpen(session: string): void {
  const marker = activityAutoOpenedPathFor(session)
  try {
    if (existsSync(marker)) unlinkSync(marker)
  } catch {
    // Ignore cleanup race.
  }
}

/** True for events that represent real session work (worthy of auto-opening Activity once). */
export function isSubstantiveActivityEvent(ev: ActivityEvent): boolean {
  return (
    ev.kind === "edit" ||
    ev.kind === "test" ||
    ev.kind === "git" ||
    ev.kind === "subagent" ||
    ev.kind === "error" ||
    ev.status === "error"
  )
}

export function appendActivitySpool(session: string, events: ActivityEvent[]): string {
  const path = activitySpoolPathFor(session)
  if (events.length === 0) return path
  mkdirSync(socketDir(), { recursive: true, mode: 0o700 })
  const lines = `${events.map((e) => JSON.stringify(e)).join("\n")}\n`
  appendFileSync(path, lines, { encoding: "utf8", mode: 0o600 })

  // Keep spool bounded so long sessions stay fast to hydrate.
  try {
    if (statSync(path).size > MAX_SPOOL_BYTES) {
      const existing = readActivitySpool(session)
      const trimmed = existing.slice(-Math.floor(MAX_SPOOL_EVENTS * 0.75))
      writeFileSync(path, `${trimmed.map((e) => JSON.stringify(e)).join("\n")}\n`, {
        encoding: "utf8",
        mode: 0o600,
      })
    }
  } catch {
    // Ignore compaction failure.
  }
  return path
}

export function readActivitySpool(session: string): ActivityEvent[] {
  const path = activitySpoolPathFor(session)
  if (!existsSync(path)) return []
  try {
    const raw = readFileSync(path, "utf8")
    const out: ActivityEvent[] = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as ActivityEvent
        if (parsed && typeof parsed === "object" && typeof parsed.kind === "string") {
          out.push(parsed)
        }
      } catch {
        // Ignore malformed line.
      }
    }
    return out.length > MAX_SPOOL_EVENTS ? out.slice(-MAX_SPOOL_EVENTS) : out
  } catch {
    return []
  }
}

export function hasHookActivityInSpool(session: string): { active: boolean; harnesses: string[] } {
  const events = readActivitySpool(session)
  const harnesses = new Set<string>()
  for (const e of events) {
    if (e.source === "hook") {
      harnesses.add(e.harness || "hook")
    }
  }
  return { active: harnesses.size > 0, harnesses: [...harnesses] }
}

/** Formats a file path concisely relative to cwd (or basename + parent dir). */
export function shortPath(filePath: string, cwd?: string): string {
  if (!filePath) return ""
  if (cwd) {
    const rel = relative(cwd, filePath)
    if (rel && !rel.startsWith("..") && rel.length < filePath.length) {
      return rel
    }
  }
  const normalized = filePath.replace(/\\/g, "/")
  const parts = normalized.split("/").filter(Boolean)
  if (parts.length <= 2) return normalized
  return parts.slice(-2).join("/")
}

export function baseFileName(filePath: string): string {
  if (!filePath) return ""
  return basename(filePath)
}

/** Computes approximate added/removed line counts between two string snippets. */
export function computeLineDelta(oldText: string | undefined, newText: string | undefined): {
  added: number
  removed: number
} {
  const oldLines = oldText === undefined || oldText === "" ? [] : oldText.split(/\r?\n/)
  const newLines = newText === undefined || newText === "" ? [] : newText.split(/\r?\n/)
  if (oldLines.length === 0) return { added: newLines.length, removed: 0 }
  if (newLines.length === 0) return { added: 0, removed: oldLines.length }

  // Strip common prefix and suffix for clean, fast diff stats without O(N*M) blowups.
  let start = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (start < minLen && oldLines[start] === newLines[start]) start++
  let endOld = oldLines.length - 1
  let endNew = newLines.length - 1
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld--
    endNew--
  }
  const removed = Math.max(0, endOld - start + 1)
  const added = Math.max(0, endNew - start + 1)
  return { added, removed }
}

/** Parses unified patch/diff text (such as Codex apply_patch) into per-file deltas. */
export function parsePatchFiles(patch: string): { path: string; added: number; removed: number; created: boolean }[] {
  const results: { path: string; added: number; removed: number; created: boolean }[] = []
  let current: { path: string; added: number; removed: number; created: boolean } | null = null

  for (const line of patch.split(/\r?\n/)) {
    const updateMatch = /^\*\*\*\s+(Update|Add|Delete)\s+File:\s+(.+)$/.exec(line)
    if (updateMatch) {
      if (current) results.push(current)
      current = {
        path: updateMatch[2]!.trim(),
        added: 0,
        removed: 0,
        created: updateMatch[1] === "Add",
      }
      continue
    }
    const diffMatch = /^\+\+\+\s+(?:b\/)?(.+)$/.exec(line)
    if (diffMatch && diffMatch[1] !== "/dev/null") {
      if (current) results.push(current)
      current = { path: diffMatch[1]!.trim(), added: 0, removed: 0, created: false }
      continue
    }
    if (!current) continue
    if (line.startsWith("+") && !line.startsWith("+++")) current.added++
    else if (line.startsWith("-") && !line.startsWith("---")) current.removed++
  }
  if (current) results.push(current)
  return results
}

const TEST_CMD_RE =
  /(?:^|\s|&&|\|\||;)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|check|lint|build|verify)|npx\s+(?:vitest|jest|tsc|eslint|biome)|node\s+--test|vitest\b|jest\b|pytest\b|go\s+test\b|cargo\s+(?:test|check|clippy)\b|tsc\b|ruff\b|mypy\b)/i

const GIT_SHIP_RE =
  /(?:^|\s|&&|\|\||;)(?:git\s+(?:commit|push|merge|rebase|cherry-pick|tag|checkout\s+-b|switch\s+-c)|gh\s+pr\s+(?:create|merge|review)|npm\s+publish)/i

const READONLY_SHELL_RE =
  /^\s*(?:ls|cat|head|tail|rg|grep|ag|fd|find|tree|pwd|wc|stat|file|which|git\s+(?:status|log|diff|show|branch|rev-parse)|sed\s+-n)\b/

const TRIVIAL_NOISE_CMD_RE = /^\s*(?:pwd|true|echo\s+["']?ok["']?|sleep\s+\d+)\s*$/

export function classifyShellCommand(command: string): {
  kind: "test" | "git" | "read" | "command"
  label: string
  ignore?: boolean
} {
  const clean = command.replace(/\s+/g, " ").trim()
  if (!clean || TRIVIAL_NOISE_CMD_RE.test(clean)) {
    return { kind: "command", label: clean || "shell", ignore: true }
  }
  if (TEST_CMD_RE.test(clean)) {
    if (/\b(?:tsc|typecheck)\b/i.test(clean)) return { kind: "test", label: "Typecheck" }
    if (/\b(?:eslint|biome|lint|ruff|clippy)\b/i.test(clean)) return { kind: "test", label: "Lint" }
    if (/\bbuild\b/i.test(clean) && !/\btest\b/i.test(clean)) return { kind: "test", label: "Build" }
    return { kind: "test", label: "Test suite" }
  }
  if (GIT_SHIP_RE.test(clean)) {
    if (/\bgh\s+pr\s+merge\b/i.test(clean)) return { kind: "git", label: "Merged pull request" }
    if (/\bgh\s+pr\s+create\b/i.test(clean)) return { kind: "git", label: "Opened pull request" }
    if (/\bnpm\s+publish\b/i.test(clean)) return { kind: "git", label: "Published npm package" }
    if (/\bgit\s+commit\b/i.test(clean)) return { kind: "git", label: "Committed changes" }
    if (/\bgit\s+push\b/i.test(clean)) return { kind: "git", label: "Pushed branch" }
    if (/\bgit\s+tag\b/i.test(clean)) return { kind: "git", label: "Tagged release" }
    return { kind: "git", label: "Git operation" }
  }
  if (READONLY_SHELL_RE.test(clean)) {
    return { kind: "read", label: clean.slice(0, 64) }
  }
  return { kind: "command", label: clean.slice(0, 64) }
}

/** Extracts concise test summary chips (e.g. "20/20 passed" or "2 failed") from command output. */
export function extractTestSummary(output: string | undefined, status: ActivityStatus): ActivityArtifact | null {
  if (!output) return null
  // Node test runner TAP ("# tests 20", "# pass 20") and Node 24 spec ("ℹ tests 20", "ℹ pass 20", "ℹ fail 0")
  const nodeTests = /[#ℹ]\s*tests\s+(\d+)/i.exec(output)
  const nodePass = /[#ℹ]\s*pass\s+(\d+)/i.exec(output)
  const nodeFail = /[#ℹ]\s*fail\s+(\d+)/i.exec(output)
  if (nodeTests && nodePass) {
    const total = Number(nodeTests[1])
    const passed = Number(nodePass[1])
    const failed = nodeFail ? Number(nodeFail[1]) : Math.max(0, total - passed)
    return failed > 0
      ? { kind: "badge", label: `${failed} of ${total} failed`, tone: "error" }
      : { kind: "badge", label: `${passed}/${total} passed`, tone: "success" }
  }
  // Vitest / Jest / Pytest style ("12 passed", "2 failed")
  const failedMatch = /(\d+)\s+failed\b/i.exec(output)
  const passedMatch = /(\d+)\s+passed\b/i.exec(output)
  if (failedMatch) {
    const failed = Number(failedMatch[1])
    const passed = passedMatch ? Number(passedMatch[1]) : 0
    const total = failed + passed
    return {
      kind: "badge",
      label: total > failed ? `${failed} of ${total} failed` : `${failed} failed`,
      tone: "error",
    }
  }
  if (passedMatch) {
    return { kind: "badge", label: `${passedMatch[1]} passed`, tone: "success" }
  }
  // Go test ("ok   pkg  0.42s" / "FAIL")
  if (/^FAIL\b/m.test(output)) {
    return { kind: "badge", label: "FAIL", tone: "error" }
  }
  if (status === "error") {
    return { kind: "badge", label: "failed", tone: "error" }
  }
  return null
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return `${mins}m${secs}s`
}

export function formatClock(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}

export function formatDiffDelta(added: number | undefined, removed: number | undefined): string {
  const a = added ?? 0
  const r = removed ?? 0
  if (a === 0 && r === 0) return ""
  if (a > 0 && r > 0) return `+${a} -${r}`
  if (a > 0) return `+${a}`
  return `-${r}`
}

/**
 * Merges paired PreToolUse/PostToolUse (by callId) and deduplicates redundant agent-pushed
 * tool events when hooks are already active in the session.
 */
export function normalizeActivityEvents(rawEvents: readonly ActivityEvent[]): ActivityEvent[] {
  const merged: ActivityEvent[] = []
  const byCallId = new Map<string, number>()

  let hooksPresent = false
  for (const e of rawEvents) {
    if (e.source === "hook") {
      hooksPresent = true
      break
    }
  }

  for (const ev of rawEvents) {
    // When hooks are actively capturing raw tool events, suppress duplicate agent-pushed read/edit/command
    // calls that duplicate a recent hook event for the same file or command.
    if (
      hooksPresent &&
      ev.source === "agent" &&
      (ev.kind === "read" || ev.kind === "edit" || ev.kind === "command")
    ) {
      const dup = merged.some(
        (m) =>
          m.source === "hook" &&
          m.kind === ev.kind &&
          Math.abs(m.ts - ev.ts) < 6000 &&
          ((ev.path && m.path && basename(ev.path) === basename(m.path)) ||
            (ev.command && m.command && m.command === ev.command)),
      )
      if (dup) continue
    }

    if (ev.callId && byCallId.has(ev.callId)) {
      const idx = byCallId.get(ev.callId)!
      const prev = merged[idx]!
      // For subagents: if child work happened on this branch after SubagentStart, keep SubagentStart and
      // SubagentStop as separate graph nodes (branch open -> child work -> branch merge) instead of folding
      // the finish back before the child events!
      if (ev.kind === "subagent" && prev.kind === "subagent" && prev.status === "running" && ev.status !== "running") {
        const branchKey = ev.branchId || ev.callId
        const hasChildWork = merged.slice(idx + 1).some((m) => m.branchId === branchKey)
        if (hasChildWork) {
          const durationMs = ev.durationMs ?? (ev.ts >= prev.ts ? Math.max(0, ev.ts - prev.ts) : undefined)
          merged.push({
            ...ev,
            branchId: branchKey,
            branchLabel: ev.branchLabel ?? prev.branchLabel,
            status: ev.status ?? "done",
            durationMs,
          })
          continue
        }
      }
      const nextStatus: ActivityStatus = ev.status ?? prev.status ?? "done"
      const durationMs =
        ev.durationMs ?? (ev.ts >= prev.ts && nextStatus !== "running" ? Math.max(0, ev.ts - prev.ts) : prev.durationMs)
      merged[idx] = {
        ...prev,
        ...ev,
        id: prev.id,
        ts: prev.ts,
        title: ev.title || prev.title,
        detail: ev.detail ?? prev.detail,
        path: ev.path ?? prev.path,
        added: ev.added ?? prev.added,
        removed: ev.removed ?? prev.removed,
        command: ev.command ?? prev.command,
        exitCode: ev.exitCode ?? prev.exitCode,
        branchId: ev.branchId ?? prev.branchId,
        branchLabel: ev.branchLabel ?? prev.branchLabel,
        artifacts: ev.artifacts && ev.artifacts.length > 0 ? ev.artifacts : prev.artifacts,
        status: nextStatus,
        durationMs,
      }
      continue
    }

    const copy: ActivityEvent = {
      ...ev,
      status: ev.status ?? "done",
    }
    if (ev.callId) {
      byCallId.set(ev.callId, merged.length)
    }
    merged.push(copy)
  }

  return merged
}

function inferNextPhase(
  currentPhase: string,
  ev: ActivityEvent,
  sawFailedTest: boolean,
): string {
  if (ev.kind === "phase") return ev.phase || ev.title || currentPhase
  if (ev.phase) return ev.phase
  if (ev.kind === "git") return "Ship"
  if (ev.kind === "test") return "Verify"
  if (ev.kind === "edit") {
    if (currentPhase === "Verify") return sawFailedTest ? "Fix" : "Build"
    if (!currentPhase || currentPhase === "Explore" || currentPhase === "Plan") return "Build"
    if (currentPhase === "Ship") return "Build"
    return currentPhase
  }
  if (ev.kind === "read") {
    if (!currentPhase) return "Explore"
    // Stay inside Build/Fix/Verify/Plan when doing quick reads so phases never flap.
    return currentPhase
  }
  return currentPhase || "Work"
}

function defaultEventArtifacts(ev: ActivityEvent): ActivityArtifact[] {
  const out: ActivityArtifact[] = ev.artifacts ? [...ev.artifacts] : []
  if (ev.path && !out.some((a) => a.path === ev.path)) {
    const delta = formatDiffDelta(ev.added, ev.removed)
    const base = baseFileName(ev.path)
    const titleHasFile = Boolean(base && ev.title.endsWith(base))
    if (delta || !titleHasFile) {
      out.push({
        kind: ev.kind === "edit" ? "diff" : "file",
        label: titleHasFile ? delta : delta ? `${base} ${delta}` : base,
        path: ev.path,
        line: ev.startLine,
        endLine: ev.endLine,
        added: ev.added,
        removed: ev.removed,
        tone: ev.kind === "edit" ? "primary" : "muted",
      })
    }
  }
  if (ev.kind === "test") {
    const summary = extractTestSummary(ev.detail, ev.status ?? "done")
    if (summary && !out.some((a) => a.label === summary.label)) {
      out.push(summary)
    } else if (ev.status === "error" && ev.exitCode !== undefined && !out.some((a) => a.tone === "error")) {
      out.push({ kind: "badge", label: `exit ${ev.exitCode}`, tone: "error" })
    } else if (ev.status === "done" && out.length === 0) {
      out.push({ kind: "badge", label: "passed", tone: "success" })
    }
  } else if (ev.status === "error" && ev.exitCode !== undefined && !out.some((a) => a.tone === "error")) {
    out.push({ kind: "badge", label: `exit ${ev.exitCode}`, tone: "error" })
  }
  if (ev.durationMs !== undefined && ev.durationMs >= 400 && (ev.kind === "test" || ev.kind === "subagent" || ev.kind === "command")) {
    out.push({ kind: "badge", label: formatDuration(ev.durationMs), tone: "muted" })
  }
  return out
}

/**
 * Deterministically aggregates raw tool/hook/agent events into:
 * - `rows`: Flo-inspired folded milestones with phase headers, coalesced file edits, collapsed exploration bursts, and subagent branching lanes
 * - `allRows`: full chronological event rail (still Pre/Post paired & branch-tracked)
 * - `files`: deduplicated files-touched summary with cumulative `+N -M` and edit/read counts
 */
export function aggregateActivity(rawEvents: readonly ActivityEvent[]): AggregatedActivity {
  const events = normalizeActivityEvents(rawEvents)
  const rows: ActivityRailRow[] = []
  const allRows: ActivityRailRow[] = []
  const fileMap = new Map<string, ActivityFileEntry>()

  const branchLanes = new Map<string, number>() // branchId -> lane index (0 = main, 1..N = subagent lanes)
  const branchLabels = new Map<string, string>()
  const openBranches = new Set<string>()

  const allocateLane = (branchId: string, label?: string): number => {
    if (!branchId || branchId === "main") return 0
    const existing = branchLanes.get(branchId)
    if (existing !== undefined) {
      if (label) branchLabels.set(branchId, label)
      return existing
    }
    const used = new Set<number>([0])
    for (const activeId of openBranches) {
      const l = branchLanes.get(activeId)
      if (l !== undefined) used.add(l)
    }
    let lane = 1
    while (used.has(lane)) lane++
    branchLanes.set(branchId, lane)
    if (label) branchLabels.set(branchId, label)
    openBranches.add(branchId)
    return lane
  }

  const currentActiveLanes = (): number[] => {
    const out = [0]
    for (const id of openBranches) {
      const lane = branchLanes.get(id)
      if (lane !== undefined && lane > 0) out.push(lane)
    }
    return out.sort((a, b) => a - b)
  }

  // Stats
  let testsPassed = 0
  let testsFailed = 0
  let subagentCount = 0
  let errorCount = 0
  let runningCount = 0
  let hooksActive = false
  const harnessSet = new Set<string>()
  const seenSubagents = new Set<string>()

  let currentPhase = ""
  let sawFailedTest = false

  // Pending foldable buckets for Milestones view (per branch lane!)
  type FoldBucket = {
    row: ActivityRailRow
    fileIndex: Map<string, ActivityChildItem>
    kind: "read" | "edit" | "command"
  }
  const activeBuckets = new Map<string, FoldBucket>()

  const flushBucket = (branchId: string) => {
    const b = activeBuckets.get(branchId)
    if (!b) return
    activeBuckets.delete(branchId)
    finalizeBucket(b)
  }

  const flushAllBuckets = () => {
    for (const key of [...activeBuckets.keys()]) {
      flushBucket(key)
    }
  }

  const finalizeBucket = (b: FoldBucket) => {
    const { row, kind } = b
    if (kind === "read") {
      const fileChildren = row.children.filter((c) => Boolean(c.path))
      const cmdCount = row.children.length - fileChildren.length
      if (row.children.length === 1) {
        const only = row.children[0]!
        if (only.path) {
          row.title = `Inspected ${only.displayPath || only.title}`
          row.path = only.path
          row.line = only.line
          row.endLine = only.endLine
          row.artifacts = (only.count ?? 1) > 1 ? [{ kind: "badge", label: `×${only.count}`, tone: "muted" }] : []
        } else {
          row.title = only.title
          row.command = only.command
          row.detail = only.detail
          row.artifacts = []
        }
        row.collapsible = Boolean(only.command || only.detail)
      } else {
        if (fileChildren.length > 0 && cmdCount === 0) {
          row.title = `Inspected ${fileChildren.length} files`
        } else if (fileChildren.length > 0 && cmdCount > 0) {
          row.title = `Explored ${fileChildren.length} ${fileChildren.length === 1 ? "file" : "files"}, ${cmdCount} ${cmdCount === 1 ? "cmd" : "cmds"}`
        } else {
          row.title = `Ran ${cmdCount} lookups`
        }
        row.artifacts = fileChildren.map((c) => ({
          kind: "file" as const,
          label: baseFileName(c.path!),
          path: c.path,
          line: c.line,
          endLine: c.endLine,
          tone: "muted" as const,
        }))
        row.collapsible = true
      }
    } else if (kind === "edit") {
      const count = row.children.length
      let totalAdd = 0
      let totalRem = 0
      for (const c of row.children) {
        totalAdd += c.added ?? 0
        totalRem += c.removed ?? 0
      }
      const delta = formatDiffDelta(totalAdd, totalRem)
      if (count === 1) {
        const only = row.children[0]!
        row.title = `Edited ${only.displayPath || only.title}`
        row.subtitle = delta || undefined
        row.path = only.path
        row.line = only.line
        row.endLine = only.endLine
        row.artifacts = (only.count ?? 1) > 1 ? [{ kind: "badge", label: `×${only.count}`, tone: "muted" }] : []
        row.collapsible = false
      } else {
        row.title = `Updated ${count} files`
        row.subtitle = delta || undefined
        // Sort non-lockfiles ahead of lockfiles so high-signal code chips appear first.
        const sorted = [...row.children].sort((a, b) => {
          const aLock = a.path && /lock\.(json|yaml|yml)$|\.lock$/i.test(a.path) ? 1 : 0
          const bLock = b.path && /lock\.(json|yaml|yml)$|\.lock$/i.test(b.path) ? 1 : 0
          if (aLock !== bLock) return aLock - bLock
          return (b.added ?? 0) + (b.removed ?? 0) - ((a.added ?? 0) + (a.removed ?? 0))
        })
        row.artifacts = sorted.map((c) => {
          const d = formatDiffDelta(c.added, c.removed)
          const name = c.path ? baseFileName(c.path) : c.title
          return {
            kind: "diff" as const,
            label: d ? `${name} ${d}` : name,
            path: c.path,
            line: c.line,
            endLine: c.endLine,
            added: c.added,
            removed: c.removed,
            tone: "primary" as const,
          }
        })
        row.collapsible = true
      }
    } else if (kind === "command") {
      if (row.children.length === 1) {
        const only = row.children[0]!
        row.title = only.title
        row.command = only.command
        row.detail = only.detail
        row.collapsible = Boolean(only.command || only.detail)
      } else {
        row.title = `Ran ${row.children.length} commands`
        row.collapsible = true
      }
    }
  }

  const pushPhaseRow = (phaseName: string, ev: ActivityEvent, targetRows: ActivityRailRow[]) => {
    targetRows.push({
      id: `phase-${targetRows.length}-${phaseName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      rowType: "phase",
      phase: phaseName,
      branchId: "main",
      lane: 0,
      activeLanes: currentActiveLanes(),
      kind: "phase",
      status: "done",
      title: phaseName.toUpperCase(),
      detail: ev.kind === "phase" ? ev.detail : undefined,
      ts: ev.ts,
      artifacts: ev.kind === "phase" && ev.artifacts ? [...ev.artifacts] : [],
      children: [],
      collapsible: false,
      source: ev.source,
      harness: ev.harness,
      rawCount: ev.kind === "phase" ? 1 : 0,
    })
  }

  for (const ev of events) {
    if (ev.source === "hook") hooksActive = true
    if (ev.harness) harnessSet.add(ev.harness)
    const status: ActivityStatus = ev.status ?? "done"
    if (status === "running" && ev.kind !== "subagent") runningCount++
    if (status === "error" || ev.kind === "error") errorCount++

    // Track file stats
    if (ev.path && (ev.kind === "edit" || ev.kind === "read")) {
      const key = ev.path
      const existing = fileMap.get(key)
      const disp = shortPath(ev.path, ev.cwd)
      if (existing) {
        if (ev.kind === "edit") {
          existing.edits++
          if (existing.action === "read") existing.action = "edited"
          existing.added += ev.added ?? 0
          existing.removed += ev.removed ?? 0
        } else {
          existing.reads++
        }
        existing.lastTs = Math.max(existing.lastTs, ev.ts)
        if (ev.startLine !== undefined) existing.lastLine = ev.startLine
        if (ev.endLine !== undefined) existing.lastEndLine = ev.endLine
      } else {
        fileMap.set(key, {
          path: ev.path,
          displayPath: disp,
          action: ev.kind === "edit" ? (ev.removed === 0 && (ev.added ?? 0) > 0 && ev.tool?.toLowerCase().includes("write") ? "created" : "edited") : "read",
          edits: ev.kind === "edit" ? 1 : 0,
          reads: ev.kind === "read" ? 1 : 0,
          added: ev.kind === "edit" ? (ev.added ?? 0) : 0,
          removed: ev.kind === "edit" ? (ev.removed ?? 0) : 0,
          lastTs: ev.ts,
          lastLine: ev.startLine,
          lastEndLine: ev.endLine,
        })
      }
    }

    if (ev.kind === "test") {
      if (status === "error") {
        testsFailed++
        sawFailedTest = true
      } else if (status === "done") {
        testsPassed++
        sawFailedTest = false
      }
    }

    const branchId = ev.branchId || "main"
    let lane = 0
    let isBranchStart = false
    let isBranchEnd = false

    if (ev.kind === "subagent") {
      const subId = ev.branchId || ev.callId || ev.id
      const label = ev.branchLabel || ev.title
      if (!seenSubagents.has(subId)) {
        seenSubagents.add(subId)
        subagentCount++
        isBranchStart = true
      }
      lane = allocateLane(subId, label)
      if (status !== "running") {
        isBranchEnd = true
      }
    } else if (branchId !== "main") {
      lane = allocateLane(branchId, ev.branchLabel)
    }

    // Phase transitions only happen on the main lane (or explicit phase events)
    const nextPhase = lane === 0 || ev.kind === "phase" ? inferNextPhase(currentPhase, ev, sawFailedTest) : currentPhase || "Work"
    if (nextPhase && nextPhase !== currentPhase) {
      flushAllBuckets()
      currentPhase = nextPhase
      pushPhaseRow(currentPhase, ev, rows)
      pushPhaseRow(currentPhase, ev, allRows)
      if (ev.kind === "phase") {
        // Explicit phase header already emitted above.
        continue
      }
    } else if (ev.kind === "phase") {
      continue
    }

    if (ev.path && fileMap.has(ev.path)) {
      fileMap.get(ev.path)!.lastPhase = currentPhase
    }

    // Always append to full chronological `allRows`
    const eventArtifacts = defaultEventArtifacts(ev)
    allRows.push({
      id: `all-${ev.id}`,
      rowType: isBranchStart && !isBranchEnd ? "branch_start" : isBranchEnd ? "branch_end" : "event",
      phase: currentPhase || "Work",
      branchId: ev.kind === "subagent" ? (ev.branchId || ev.callId || ev.id) : branchId,
      branchLabel: ev.branchLabel || branchLabels.get(branchId),
      lane,
      activeLanes: currentActiveLanes(),
      kind: ev.kind,
      status,
      title: ev.title,
      detail: ev.detail,
      ts: ev.ts,
      durationMs: ev.durationMs,
      path: ev.path,
      line: ev.startLine,
      endLine: ev.endLine,
      command: ev.command,
      exitCode: ev.exitCode,
      artifacts: eventArtifacts,
      children: [],
      collapsible: Boolean(ev.detail || ev.command),
      source: ev.source,
      harness: ev.harness,
      rawCount: 1,
    })

    // Folded Milestones view:
    const foldableKind: "read" | "edit" | "command" | null =
      status !== "error" && (ev.kind === "read" || ev.kind === "edit" || ev.kind === "command")
        ? ev.kind
        : null

    if (foldableKind) {
      const existingBucket = activeBuckets.get(branchId)
      if (existingBucket && existingBucket.kind === foldableKind) {
        const b = existingBucket
        b.row.rawCount++
        b.row.ts = ev.ts
        if (status === "running") b.row.status = "running"
        const childKey = ev.path || ev.command || ev.title
        const existingChild = b.fileIndex.get(childKey)
        if (existingChild) {
          existingChild.added = (existingChild.added ?? 0) + (ev.added ?? 0)
          existingChild.removed = (existingChild.removed ?? 0) + (ev.removed ?? 0)
          existingChild.count = (existingChild.count ?? 1) + 1
          existingChild.ts = ev.ts
          if (ev.startLine !== undefined) existingChild.line = ev.startLine
          if (ev.endLine !== undefined) existingChild.endLine = ev.endLine
          if (status === "running") existingChild.status = "running"
        } else {
          const child: ActivityChildItem = {
            id: `${b.row.id}-c-${b.row.children.length}`,
            kind: ev.kind,
            status,
            title: ev.title,
            detail: ev.detail,
            path: ev.path,
            displayPath: ev.path ? shortPath(ev.path, ev.cwd) : undefined,
            line: ev.startLine,
            endLine: ev.endLine,
            added: ev.added,
            removed: ev.removed,
            command: ev.command,
            exitCode: ev.exitCode,
            durationMs: ev.durationMs,
            ts: ev.ts,
            count: 1,
          }
          b.row.children.push(child)
          if (childKey) b.fileIndex.set(childKey, child)
        }
        finalizeBucket(b)
      } else {
        flushBucket(branchId)
        const groupId = `grp-${ev.id}`
        const child: ActivityChildItem = {
          id: `${groupId}-c-0`,
          kind: ev.kind,
          status,
          title: ev.title,
          detail: ev.detail,
          path: ev.path,
          displayPath: ev.path ? shortPath(ev.path, ev.cwd) : undefined,
          line: ev.startLine,
          endLine: ev.endLine,
          added: ev.added,
          removed: ev.removed,
          command: ev.command,
          exitCode: ev.exitCode,
          durationMs: ev.durationMs,
          ts: ev.ts,
          count: 1,
        }
        const row: ActivityRailRow = {
          id: groupId,
          rowType: "group",
          phase: currentPhase || "Work",
          branchId,
          branchLabel: ev.branchLabel || branchLabels.get(branchId),
          lane,
          activeLanes: currentActiveLanes(),
          kind: ev.kind,
          status,
          title: ev.title,
          detail: ev.detail,
          ts: ev.ts,
          path: ev.path,
          line: ev.startLine,
          endLine: ev.endLine,
          command: ev.command,
          artifacts: [],
          children: [child],
          collapsible: false,
          source: ev.source,
          harness: ev.harness,
          rawCount: 1,
        }
        const fileIndex = new Map<string, ActivityChildItem>()
        const key = ev.path || ev.command || ev.title
        if (key) fileIndex.set(key, child)
        const bucket: FoldBucket = { row, fileIndex, kind: foldableKind }
        finalizeBucket(bucket)
        activeBuckets.set(branchId, bucket)
        rows.push(row)
      }
    } else {
      flushBucket(branchId)
      const subId = ev.kind === "subagent" ? (ev.branchId || ev.callId || ev.id) : branchId
      rows.push({
        id: `ms-${ev.id}`,
        rowType: ev.kind === "subagent" ? (isBranchEnd ? "branch_end" : "branch_start") : "milestone",
        phase: currentPhase || "Work",
        branchId: subId,
        branchLabel: ev.branchLabel || branchLabels.get(subId),
        lane,
        activeLanes: currentActiveLanes(),
        kind: ev.kind,
        status,
        title: ev.title,
        detail: ev.detail,
        ts: ev.ts,
        durationMs: ev.durationMs,
        path: ev.path,
        line: ev.startLine,
        endLine: ev.endLine,
        command: ev.command,
        exitCode: ev.exitCode,
        artifacts: eventArtifacts,
        children: [],
        collapsible: Boolean(ev.detail || ev.command),
        source: ev.source,
        harness: ev.harness,
        rawCount: 1,
      })
    }

    if (isBranchEnd) {
      const subId = ev.branchId || ev.callId || ev.id
      flushBucket(subId)
      openBranches.delete(subId)
    }
  }

  flushAllBuckets()

  const files = [...fileMap.values()].sort((a, b) => {
    // Edited/created files first, non-lockfiles ahead of lockfiles, then by change magnitude & recency.
    const aEdit = a.edits > 0 ? 1 : 0
    const bEdit = b.edits > 0 ? 1 : 0
    if (aEdit !== bEdit) return bEdit - aEdit
    if (aEdit === 1) {
      const aLock = /lock\.(json|yaml|yml)$|\.lock$/i.test(a.path) ? 1 : 0
      const bLock = /lock\.(json|yaml|yml)$|\.lock$/i.test(b.path) ? 1 : 0
      if (aLock !== bLock) return aLock - bLock
      const magDiff = b.added + b.removed - (a.added + a.removed)
      if (magDiff !== 0) return magDiff
    }
    return b.lastTs - a.lastTs
  })

  let filesEdited = 0
  let filesRead = 0
  let totalAdded = 0
  let totalRemoved = 0
  for (const f of files) {
    if (f.edits > 0) {
      filesEdited++
      totalAdded += f.added
      totalRemoved += f.removed
    } else {
      filesRead++
    }
  }

  runningCount += openBranches.size

  return {
    rows,
    allRows,
    files,
    stats: {
      rawEvents: events.length,
      milestones: rows.filter((r) => r.rowType !== "phase").length,
      filesEdited,
      filesRead,
      added: totalAdded,
      removed: totalRemoved,
      testsPassed,
      testsFailed,
      subagents: subagentCount,
      errors: errorCount,
      running: runningCount,
      hooksActive,
      harnesses: [...harnessSet],
    },
  }
}

/** Realistic demo session showcasing folded reads, coalesced multi-file edits, subagent branching, test failure -> fix -> pass, and ship. */
export function createDemoActivityEvents(cwd = process.cwd()): ActivityEvent[] {
  const base = Date.now() - 4 * 60_000
  const at = (sec: number) => base + sec * 1000
  const p = (rel: string) => join(cwd, rel)

  return [
    {
      id: "d-1",
      ts: at(0),
      source: "hook",
      harness: "claude",
      kind: "read",
      tool: "Read",
      title: "Read src/multiplexer.ts",
      path: p("src/multiplexer.ts"),
      startLine: 1,
      endLine: 140,
      cwd,
    },
    {
      id: "d-2",
      ts: at(2),
      source: "hook",
      harness: "claude",
      kind: "read",
      tool: "Read",
      title: "Read src/ipc.ts",
      path: p("src/ipc.ts"),
      startLine: 1,
      endLine: 90,
      cwd,
    },
    {
      id: "d-3",
      ts: at(4),
      source: "hook",
      harness: "claude",
      kind: "read",
      tool: "Grep",
      title: "Read src/cli.ts",
      path: p("src/cli.ts"),
      startLine: 240,
      endLine: 320,
      cwd,
    },
    {
      id: "d-4",
      ts: at(7),
      source: "agent",
      harness: "claude",
      kind: "note",
      title: "Plan: reuse tab-scoped session key for Herdr & Ghostty",
      detail:
        "Herdr exposes HERDR_TAB_ID and HERDR_PANE_ID; sizing uses --ratio (100 - splitRatio)/100 so the new companion pane gets the configured width.",
      cwd,
    },
    {
      id: "d-5",
      ts: at(15),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit src/multiplexer.ts",
      path: p("src/multiplexer.ts"),
      startLine: 72,
      endLine: 118,
      added: 34,
      removed: 8,
      cwd,
    },
    {
      id: "d-6",
      ts: at(22),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit src/multiplexer.ts",
      path: p("src/multiplexer.ts"),
      startLine: 190,
      endLine: 214,
      added: 14,
      removed: 4,
      cwd,
    },
    {
      id: "d-7",
      ts: at(28),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit src/mcp.ts",
      path: p("src/mcp.ts"),
      startLine: 24,
      endLine: 44,
      added: 19,
      removed: 4,
      cwd,
    },
    {
      id: "d-8",
      ts: at(33),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit src/demo.ts",
      path: p("src/demo.ts"),
      startLine: 120,
      endLine: 155,
      added: 24,
      removed: 2,
      cwd,
    },
    {
      id: "d-9",
      ts: at(36),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit package.json",
      path: p("package.json"),
      startLine: 1,
      endLine: 6,
      added: 1,
      removed: 1,
      cwd,
    },
    {
      id: "d-10",
      ts: at(37),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit package-lock.json",
      path: p("package-lock.json"),
      added: 2,
      removed: 2,
      cwd,
    },
    {
      id: "d-sub-1",
      ts: at(42),
      source: "hook",
      harness: "claude",
      kind: "subagent",
      status: "running",
      callId: "sub-audit",
      branchId: "sub-audit",
      branchLabel: "Mux Guard Reviewer",
      title: "Spawned Mux Guard Reviewer",
      detail: "Checking Ghostty/Rex env cache guards across test suite.",
      cwd,
    },
    {
      id: "d-sub-2",
      ts: at(48),
      source: "hook",
      harness: "claude",
      kind: "read",
      branchId: "sub-audit",
      branchLabel: "Mux Guard Reviewer",
      tool: "Read",
      title: "Read test/bypane.test.ts",
      path: p("test/bypane.test.ts"),
      startLine: 1,
      endLine: 60,
      cwd,
    },
    {
      id: "d-sub-3",
      ts: at(55),
      source: "hook",
      harness: "claude",
      kind: "subagent",
      status: "done",
      callId: "sub-audit",
      branchId: "sub-audit",
      branchLabel: "Mux Guard Reviewer",
      title: "Mux Guard Reviewer finished",
      detail: "Flagged stale cachedRex when REX_BLOCK env vars are unset in tests.",
      durationMs: 13_000,
      cwd,
    },
    {
      id: "d-11",
      ts: at(65),
      source: "hook",
      harness: "claude",
      kind: "test",
      status: "error",
      tool: "Bash",
      title: "Test suite",
      command: "npm test",
      exitCode: 1,
      durationMs: 1840,
      detail: "# tests 20\n# pass 19\n# fail 1\nAssertionError: detectRexIdentity returned cached block inside test",
      cwd,
    },
    {
      id: "d-12",
      ts: at(84),
      source: "hook",
      harness: "claude",
      kind: "edit",
      tool: "Edit",
      title: "Edit src/multiplexer.ts",
      path: p("src/multiplexer.ts"),
      startLine: 45,
      endLine: 64,
      added: 6,
      removed: 2,
      cwd,
    },
    {
      id: "d-13",
      ts: at(96),
      source: "hook",
      harness: "claude",
      kind: "test",
      status: "done",
      tool: "Bash",
      title: "Test suite",
      command: "npm run typecheck && npm test",
      exitCode: 0,
      durationMs: 2150,
      detail: "# tests 20\n# pass 20\n# fail 0",
      cwd,
    },
    {
      id: "d-14",
      ts: at(115),
      source: "hook",
      harness: "claude",
      kind: "git",
      status: "done",
      tool: "Bash",
      title: "Merged pull request",
      command: "gh pr merge 1 --squash",
      exitCode: 0,
      artifacts: [{ kind: "pr", label: "PR #1", tone: "success" }],
      cwd,
    },
  ]
}
