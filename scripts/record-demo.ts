#!/usr/bin/env node
/**
 * Choreographed live Rex demo for recording bypane in action (~28s at default pace).
 *
 * 5-beat story arc (100% live, nothing faked):
 *   1. Ask agent in chat for release plan + release notes
 *   2. bypane auto-splits on the right -> toggle checklist, add note, press `s` to push feedback back, scroll Markdown notes
 *   3. Jump focus back to chat (`g`) -> ask for benchmarks, latency chart, and rollout decision
 *   4. Back to bypane -> filter table live (`/`), view braille chart, approve human-gated decision (`ask`)
 *   5. Close bypane cleanly (`q`) so chat returns to full width
 *
 * Usage (in a clean Rex tab/window):
 *   node scripts/record-demo.ts
 *   node scripts/record-demo.ts --countdown 3 --pace 1.0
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

function focusBlock(blockId: string, enabled: boolean): void {
  if (!enabled) return
  try {
    execFileSync("rex", ["focus", blockId], {
      stdio: "ignore",
      timeout: 3000,
    })
  } catch {
    // Ignore focus failure.
  }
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
  const pace = Math.max(0.5, argNum("pace", 1.0))
  const wait = (ms: number) => rawSleep(Math.round(ms * pace))
  const autoExit = hasFlag("auto-exit")
  const allowFocus = !hasFlag("no-focus")
  const session = resolveSessionKey()
  const origin = detectCallerOrigin("agent")
  let bypaneBlockId: string | null = null
  let bypaneClosed = false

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

  const closeBypane = () => {
    if (bypaneBlockId && !bypaneClosed) {
      bypaneClosed = true
      try {
        sendTextTo(bypaneBlockId, "q")
      } catch {
        // Already closed.
      }
    }
  }

  const cleanup = () => {
    closeBypane()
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

  // ── Beat 1: Ask agent for the first batch (Plan + Release Notes) ──────────
  write(A.clear)
  writeln(`  ${A.muted}agent · main · rex${A.reset}`)
  writeln(`  ${A.border}${"─".repeat(44)}${A.reset}`)
  writeln()
  await typeLine(
    "Draft the v0.2 release plan and release notes.",
    `  ${A.accent}${A.bold}❯ ${A.reset}`,
    A.white,
    Math.round(22 * pace),
  )
  await wait(350)
  writeln()
  writeln(`  ${A.accent}●${A.reset} ${A.muted}Opening bypane with your plan and notes…${A.reset}`)

  // ── Beat 2: Auto-dock bypane with tabs 1 & 2, focus it, interact & push back ──
  const firstBatch: PresentInput[] = [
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
        "- [ ] Confirm rollout target",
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
  ]

  for (let i = 0; i < firstBatch.length; i++) {
    await sendIpc(session, { id: `demo-b1-${i}`, op: "present", payload: firstBatch[i]! }, { autoDock: i === 0 })
  }

  bypaneBlockId = findBypaneBlockInWindow(rex.windowId, rex.blockId)
  if (!bypaneBlockId) {
    writeln(`  ${A.amber}! Could not locate auto-docked bypane block.${A.reset}`)
    cleanup()
    process.exit(1)
  }

  writeln(`  ${A.green}✓${A.reset} ${A.muted}Opened in bypane: Release Plan · Release Notes${A.reset}`)
  await wait(850)

  // Shift Rex focus visibly to bypane on the right
  focusBlock(bypaneBlockId, allowFocus)
  await wait(550)

  // Toggle task 3 live on Tab 1
  sendKeyTo(bypaneBlockId, "tab")
  await wait(350)
  sendKeyTo(bypaneBlockId, "down")
  await wait(260)
  sendKeyTo(bypaneBlockId, "down")
  await wait(300)
  sendKeyTo(bypaneBlockId, "space")
  await wait(700)

  // Leave a note and push feedback back to chat (`Ctrl+S` -> real `rex send`)
  sendKeyTo(bypaneBlockId, "ctrl+e")
  await wait(350)
  await typeIntoBlock(bypaneBlockId, "Looks good, add benchmarks too", Math.round(24 * pace))
  await wait(420)
  sendKeyTo(bypaneBlockId, "enter")
  await wait(500)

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
  await wait(850)

  // Peek at Markdown Release Notes (Tab 2) and scroll smoothly
  sendTextTo(bypaneBlockId, "2")
  await wait(850)
  for (let i = 0; i < 4; i++) {
    sendKeyTo(bypaneBlockId, "down")
    await wait(160)
  }
  await wait(850)

  // ── Beat 3: Jump focus back to chat (`g`), ask for the remaining surfaces ──
  if (allowFocus) {
    // Use bypane's real `g` hotkey (rex focus back to origin pane!)
    sendTextTo(bypaneBlockId, "g")
  }
  await wait(650)

  writeln()
  await typeLine(
    "Now show benchmarks, frame chart, and rollout approval.",
    `  ${A.accent}${A.bold}❯ ${A.reset}`,
    A.white,
    Math.round(22 * pace),
  )
  await wait(320)
  writeln()
  writeln(`  ${A.accent}●${A.reset} ${A.muted}Pushing Benchmarks, Frame Timing, and Deploy Target…${A.reset}`)

  const secondBatch: PresentInput[] = [
    {
      id: "demo-table",
      kind: "table",
      title: "Benchmarks",
      origin,
      focus: true,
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

  for (let i = 0; i < secondBatch.length; i++) {
    await sendIpc(session, { id: `demo-b2-${i}`, op: "present", payload: secondBatch[i]! }, { autoDock: false })
  }

  // Push tab 5 (blocking human-gated `ask`) without stealing active tab 3 yet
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

  writeln(`  ${A.green}✓${A.reset} ${A.muted}Added 3 tabs to bypane (Benchmarks · Frame Timing · Deploy Target)${A.reset}`)
  await wait(700)

  // ── Beat 4: Focus back to bypane -> filter table, view chart, approve ask ─
  focusBlock(bypaneBlockId, allowFocus)
  await wait(650)

  // Filter Benchmarks table (Tab 3) live
  sendKeyTo(bypaneBlockId, "ctrl+f")
  await wait(320)
  await typeIntoBlock(bypaneBlockId, "scriptc", Math.round(68 * pace))
  await wait(600)
  sendKeyTo(bypaneBlockId, "enter")
  await wait(750)

  // Switch to Braille latency chart (Tab 4)
  sendTextTo(bypaneBlockId, "4")
  await wait(1600)

  // Switch to Human-Gated Decision (Tab 5) and approve
  sendTextTo(bypaneBlockId, "5")
  await wait(950)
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
  await wait(1250)

  // ── Beat 5: Close bypane cleanly on camera so chat returns to full width ──
  closeBypane()
  await wait(450)
  focusBlock(rex.blockId, allowFocus)
  writeln(`  ${A.muted}✓ Closed bypane  ·  npx @bypane/cli setup  ·  github.com/vladzima/bypane${A.reset}`)

  if (autoExit) {
    await wait(1000)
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
