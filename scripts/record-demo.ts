#!/usr/bin/env node
/**
 * Choreographed live Rex demo for recording bypane in action (~24s at default pace).
 *
 * Everything is real:
 *   - Real `rex split` auto-docking of `bypane` on the right
 *   - Real `rex send-key` interactions (checkbox toggle, note dialog, Markdown scroll, table filter, ask submit)
 *   - Real `s` push-back arriving in this pane's stdin via `rex send`
 *   - Real blocking `ask_wait` IPC resolving when the decision tab is submitted
 *
 * Usage (in a clean Rex tab/window):
 *   node scripts/record-demo.ts
 *   node scripts/record-demo.ts --countdown 3 --pace 1.15
 */
import { execFileSync } from "node:child_process"
import { sendIpc } from "../src/ipc.ts"
import { detectCallerOrigin, detectRexIdentity, resolveSessionKey } from "../src/multiplexer.ts"
import type { PresentAskInput, PresentInput } from "../src/types.ts"

const A = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  clear: "\x1b[2J\x1b[H",
  hideCursor: "\x1b[?25l",
  showCursor: "\x1b[?25h",
  accent: "\x1b[38;2;122;162;255m",
  green: "\x1b[38;2;95;215;135m",
  amber: "\x1b[38;2;245;166;35m",
  cyan: "\x1b[38;2;125;207;255m",
  muted: "\x1b[38;2;139;147;166m",
  white: "\x1b[38;2;230;237;247m",
  border: "\x1b[38;2;70;80;102m",
}

const rawSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function argNum(name: string, fallback: number): number {
  const idx = process.argv.indexOf(`--${name}`)
  if (idx >= 0 && process.argv[idx + 1]) {
    const n = Number(process.argv[idx + 1])
    if (Number.isFinite(n)) return n
  }
  return fallback
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`)
}

function write(s: string): void {
  process.stdout.write(s)
}

function writeln(s = ""): void {
  process.stdout.write(`${s}\n`)
}

async function typeLine(text: string, prefix: string, color: string, charDelayMs: number): Promise<void> {
  write(prefix)
  for (const ch of text) {
    write(`${color}${ch}${A.reset}`)
    await rawSleep(charDelayMs)
  }
  writeln()
}

function findBypaneBlockInWindow(windowId: string, selfBlockId: string): string | null {
  try {
    const raw = execFileSync("rex", ["block", "ls", "--json", "--short=false"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    })
    const parsed = JSON.parse(raw) as {
      blocks?: { block_id: string; label: string; window_id: string }[]
    }
    const match = (parsed.blocks ?? []).find(
      (b) => b.window_id === windowId && b.block_id !== selfBlockId && b.label === "bypane",
    )
    if (match) return match.block_id
    const anyOther = (parsed.blocks ?? []).find(
      (b) => b.window_id === windowId && b.block_id !== selfBlockId,
    )
    return anyOther?.block_id ?? null
  } catch {
    return null
  }
}

function sendKeyTo(blockId: string, ...keys: string[]): void {
  execFileSync("rex", ["send-key", "-b", blockId, ...keys], {
    stdio: "ignore",
    timeout: 3000,
  })
}

function sendTextTo(blockId: string, text: string): void {
  execFileSync("rex", ["send", "-b", blockId, text], {
    stdio: "ignore",
    timeout: 3000,
  })
}

async function typeIntoBlock(blockId: string, text: string, charDelayMs: number): Promise<void> {
  for (const ch of text) {
    sendTextTo(blockId, ch)
    await rawSleep(charDelayMs)
  }
}

function renderFeedbackCard(raw: string): void {
  const inner = Math.max(36, Math.min(58, (process.stdout.columns || 56) - 6))
  const label = "pushed from bypane (s)"
  const dashCount = Math.max(1, inner - label.length - 3)
  const top = `${A.border}╭─ ${A.accent}${label}${A.border} ${"─".repeat(dashCount)}╮${A.reset}`
  const bot = `${A.border}╰${"─".repeat(inner)}╯${A.reset}`
  const maxText = inner - 2
  writeln()
  writeln(`  ${top}`)
  for (const line of raw.trim().split(/\r?\n/)) {
    const trimmed = line.length > maxText ? `${line.slice(0, maxText - 1)}…` : line
    const pad = " ".repeat(Math.max(0, maxText - trimmed.length))
    const color = line.startsWith("[bypane") ? A.cyan : line.startsWith("- ") ? A.white : A.muted
    writeln(`  ${A.border}│${A.reset} ${color}${trimmed}${A.reset}${pad} ${A.border}│${A.reset}`)
  }
  writeln(`  ${bot}`)
}

async function main(): Promise<void> {
  const rex = detectRexIdentity()
  if (!rex?.windowId || !rex.blockId) {
    process.stderr.write("This demo script must run inside a Rex terminal pane (REX_BLOCK not found).\n")
    process.exit(1)
  }

  const countdownSec = argNum("countdown", 3)
  const pace = Math.max(0.5, argNum("pace", 1.15))
  const wait = (ms: number) => rawSleep(Math.round(ms * pace))
  const autoExit = hasFlag("auto-exit")
  const session = resolveSessionKey()
  const origin = detectCallerOrigin("agent")
  let bypaneBlockId: string | null = null

  // Capture real incoming feedback from `bypane` (`s` -> `rex send -b <this block>`)
  let incomingFeedback = ""
  let feedbackResolver: ((text: string) => void) | null = null
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null
  let doneWaitingForExit: (() => void) | null = null

  const wasRaw = process.stdin.isTTY ? process.stdin.isRaw : false
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.resume()
  }

  const cleanup = () => {
    if (bypaneBlockId) {
      try {
        sendTextTo(bypaneBlockId, "q")
      } catch {
        // Already closed.
      }
    }
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(wasRaw)
      } catch {
        // Ignore.
      }
    }
    write(A.showCursor)
  }

  process.stdin.on("data", (buf: Buffer) => {
    const s = buf.toString("utf8")
    if (s === "\x03") {
      cleanup()
      process.exit(0)
    }
    if (doneWaitingForExit && (s === "q" || s === "\r" || s === " ")) {
      doneWaitingForExit()
      return
    }
    if (feedbackResolver) {
      incomingFeedback += s
      if (feedbackTimer) clearTimeout(feedbackTimer)
      feedbackTimer = setTimeout(() => {
        const resolve = feedbackResolver
        feedbackResolver = null
        if (resolve) resolve(incomingFeedback)
      }, 160)
    }
  })

  // Close any stale bypane pane in this exact window before starting clean.
  const stale = findBypaneBlockInWindow(rex.windowId, rex.blockId)
  if (stale) {
    try {
      sendTextTo(stale, "q")
      await rawSleep(350)
    } catch {
      // Ignore.
    }
  }

  write(A.hideCursor)

  // Countdown before action starts so screen recording starts cleanly on frame 0.
  for (let c = countdownSec; c > 0; c--) {
    write(A.clear)
    writeln()
    writeln(`  ${A.accent}${A.bold}◈ bypane × Rex — live demo${A.reset}`)
    writeln(`  ${A.muted}Start recording now · action begins in ${A.white}${A.bold}${c}${A.reset}${A.muted}…${A.reset}`)
    await rawSleep(1000)
  }

  // ── Step 1: Clean coding-agent pane ───────────────────────────────────────
  write(A.clear)
  writeln(`  ${A.muted}agent · main · rex${A.reset}`)
  writeln(`  ${A.border}${"─".repeat(44)}${A.reset}`)
  writeln()
  await typeLine(
    "Prep the v0.2 release plan, notes, and benchmarks.",
    `  ${A.accent}${A.bold}❯ ${A.reset}`,
    A.white,
    Math.round(18 * pace),
  )
  await wait(300)
  writeln()
  writeln(`  ${A.accent}●${A.reset} ${A.muted}Opening bypane beside your chat…${A.reset}`)

  // ── Step 2: Auto-dock bypane on the right & push surfaces ─────────────────
  const surfaces: PresentInput[] = [
    {
      id: "demo-plan",
      kind: "markdown",
      title: "Release Plan",
      origin,
      focus: true,
      content: [
        "# v0.2 Release Checklist",
        "",
        "Toggle tasks with **Space**, add notes with **`n`**, and press **`s`** to push feedback straight back to your agent.",
        "",
        "- [x] Native `scriptc` binary (~2 ms / 4 MB RAM)",
        "- [x] Rex auto-dock + `rex open` QuickLook",
        "- [ ] Publish `@bypane/cli` to npm",
        "- [ ] Confirm rollout target on tab `5`",
      ].join("\n"),
    },
    {
      id: "demo-notes",
      kind: "markdown",
      title: "Release Notes",
      origin,
      focus: false,
      content: [
        "# @bypane/cli v0.2",
        "",
        "A ~2 ms native companion pane beside your terminal agent — no Electron, no browser, zero runtime bloat.",
        "",
        "## Highlights",
        "",
        "- **One-key feedback (`s`)**: sends checked tasks, notes, and table selections straight into your agent pane via `rex send`.",
        "- **Smooth Rex integration**: auto-splits beside chat without stealing focus and opens remote files locally with `rex open` (`o`).",
        "- **Human-gated decisions**: agents suggest a default, while only your keypress or click can submit.",
        "",
        "## One-command setup",
        "",
        "```bash",
        "npx @bypane/cli setup",
        "```",
        "",
        "Installs `bypane` on `PATH`, adds the agent skill to Claude Code, Codex, and OpenCode, and saves your split layout.",
      ].join("\n"),
    },
    {
      id: "demo-table",
      kind: "table",
      title: "Benchmarks",
      origin,
      focus: false,
      columns: [
        { key: "runtime", label: "Runtime", width: 17 },
        { key: "startup", label: "Startup", align: "right", width: 9 },
        { key: "ram", label: "RAM", align: "right", width: 8 },
        { key: "notes", label: "Notes" },
      ],
      rows: [
        { id: "scriptc", runtime: "bypane (scriptc)", startup: "1.8 ms", ram: "3.9 MB", notes: "Native binary" },
        { id: "node24", runtime: "bypane (Node 24)", startup: "89 ms", ram: "96 MB", notes: "Zero deps" },
        { id: "ink", runtime: "Ink / React TUI", startup: "240 ms", ram: "148 MB", notes: "Virtual DOM" },
        { id: "electron", runtime: "Electron Sidecar", startup: "1450 ms", ram: "380 MB", notes: "Chromium shell" },
      ],
    },
    {
      id: "demo-chart",
      kind: "chart",
      title: "Frame Timing",
      unit: "ms",
      caption: "Cell-diff render latency at 60 fps",
      origin,
      focus: false,
      series: [
        { name: "p50", color: "#5fd787", values: [0.18, 0.16, 0.15, 0.14, 0.13, 0.14, 0.13, 0.12, 0.13, 0.12] },
        { name: "p99", color: "#7aa2ff", values: [0.42, 0.38, 0.41, 0.34, 0.31, 0.33, 0.28, 0.27, 0.29, 0.25] },
      ],
    },
  ]

  for (let i = 0; i < surfaces.length; i++) {
    await sendIpc(session, { id: `demo-${i}`, op: "present", payload: surfaces[i]! }, { autoDock: i === 0 })
  }

  // Launch a REAL blocking `ask_wait` in the background (tab 5, unfocused until we jump to it)
  const askPayload: PresentAskInput = {
    id: "demo-ask",
    kind: "ask",
    title: "Deploy Target",
    mode: "select",
    prompt: "Which release channel should we ship first?",
    context: "Human-gated: agents can suggest a default, never submit for you.",
    options: [
      { value: "canary", label: "Canary tag (preview testers)" },
      { value: "npm + binaries", label: "npm (@bypane/cli) + native scriptc binaries" },
    ],
    origin,
    focus: false,
  }
  const askPromise = sendIpc(
    session,
    { id: "demo-ask-wait", op: "ask_wait", payload: askPayload, timeoutMs: 60_000 },
    { autoDock: false, timeoutMs: 62_000 },
  )

  bypaneBlockId = findBypaneBlockInWindow(rex.windowId, rex.blockId)
  if (!bypaneBlockId) {
    writeln(`  ${A.amber}! Could not locate auto-docked bypane block.${A.reset}`)
    cleanup()
    process.exit(1)
  }

  writeln(`  ${A.green}✓${A.reset} ${A.muted}Pushed 5 surfaces to bypane (plan · notes · table · chart · ask)${A.reset}`)
  await wait(1000)

  // ── Step 3: Toggle checklist item live on tab 1 ───────────────────────────
  sendKeyTo(bypaneBlockId, "tab")
  await wait(350)
  sendKeyTo(bypaneBlockId, "down")
  await wait(280)
  sendKeyTo(bypaneBlockId, "down")
  await wait(320)
  sendKeyTo(bypaneBlockId, "space")
  await wait(750)

  // ── Step 4: Add a quick note (Ctrl+E) & push feedback back (Ctrl+S -> rex send) ──
  sendKeyTo(bypaneBlockId, "ctrl+e")
  await wait(380)
  await typeIntoBlock(bypaneBlockId, "Ship native binary alongside npm", Math.round(22 * pace))
  await wait(450)
  sendKeyTo(bypaneBlockId, "enter")
  await wait(550)

  const feedbackPromise = new Promise<string>((resolve) => {
    incomingFeedback = ""
    feedbackResolver = resolve
    setTimeout(() => {
      if (feedbackResolver) {
        const r = feedbackResolver
        feedbackResolver = null
        r(incomingFeedback)
      }
    }, 2000)
  })
  sendKeyTo(bypaneBlockId, "ctrl+s")
  const received = await feedbackPromise
  if (received.trim()) {
    renderFeedbackCard(received)
  }
  await wait(1150)

  // ── Step 5: Markdown Release Notes (tab 2) with smooth scroll ─────────────
  sendTextTo(bypaneBlockId, "2")
  await wait(950)
  for (let i = 0; i < 4; i++) {
    sendKeyTo(bypaneBlockId, "down")
    await wait(160)
  }
  await wait(850)

  // ── Step 6: Braille latency chart (tab 4) ─────────────────────────────────
  sendTextTo(bypaneBlockId, "4")
  await wait(1550)

  // ── Step 7: Benchmarks table (tab 3) & live filter `/` ────────────────────
  sendTextTo(bypaneBlockId, "3")
  await wait(700)
  sendKeyTo(bypaneBlockId, "ctrl+f")
  await wait(320)
  await typeIntoBlock(bypaneBlockId, "scriptc", Math.round(68 * pace))
  await wait(600)
  sendKeyTo(bypaneBlockId, "enter")
  await wait(700)

  // ── Step 8: Human-Gated Decision (tab 5) & approve ────────────────────────
  sendTextTo(bypaneBlockId, "5")
  await wait(900)
  sendKeyTo(bypaneBlockId, "down")
  await wait(550)
  sendKeyTo(bypaneBlockId, "enter")

  const askRes = await askPromise
  const answerVal =
    askRes.ok &&
    askRes.data &&
    typeof askRes.data === "object" &&
    "answer" in askRes.data &&
    (askRes.data as { answer?: { value?: unknown } }).answer?.value
      ? String((askRes.data as { answer: { value: unknown } }).answer.value)
      : "approved"

  writeln()
  writeln(`  ${A.green}${A.bold}✓ Decision approved:${A.reset} ${A.white}${answerVal}${A.reset}`)
  writeln(`  ${A.muted}  npx @bypane/cli setup  ·  github.com/vladzima/bypane${A.reset}`)

  if (autoExit) {
    await wait(1200)
    cleanup()
    process.exit(0)
  } else {
    await new Promise<void>((resolve) => {
      doneWaitingForExit = resolve
    })
    cleanup()
    process.exit(0)
  }
}

main().catch((err) => {
  write(A.showCursor)
  process.stderr.write(`demo error: ${(err as Error).message}\n`)
  process.exit(1)
})
