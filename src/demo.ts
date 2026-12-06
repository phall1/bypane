import { deflateSync } from "node:zlib"
import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WorkspaceStore } from "./state.ts"

/** Generates a crisp synthetic PNG gradient + geometric card so the demo works anywhere offline. */
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

export function createDemoPng(width = 160, height = 96): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const i = rowStart + 1 + x * 4
      const nx = x / width
      const ny = y / height
      // Clean dark-slate backdrop with soft indigo/mint radial glow and crisp frame accents
      const dx1 = nx - 0.32
      const dy1 = ny - 0.42
      const g1 = Math.exp(-(dx1 * dx1 + dy1 * dy1) * 9)
      const dx2 = nx - 0.72
      const dy2 = ny - 0.62
      const g2 = Math.exp(-(dx2 * dx2 + dy2 * dy2) * 10)
      let r = 18 + g1 * 90 + g2 * 35
      let g = 22 + g1 * 125 + g2 * 175
      let b = 34 + g1 * 215 + g2 * 120
      // Subtle geometric rings
      const dist = Math.hypot((nx - 0.5) * (width / height), ny - 0.5)
      if (Math.abs(dist - 0.28) < 0.015 || Math.abs(dist - 0.14) < 0.012) {
        r = 225
        g = 236
        b = 255
      }
      raw[i] = Math.min(255, Math.round(r))
      raw[i + 1] = Math.min(255, Math.round(g))
      raw[i + 2] = Math.min(255, Math.round(b))
      raw[i + 3] = 255
    }
  }

  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, width)
  dv.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = 6 // RGBA
  const idat = deflateSync(raw)

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk("IHDR", ihdr)
  const c2 = pngChunk("IDAT", idat)
  const c3 = pngChunk("IEND", new Uint8Array(0))
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let off = 0
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off)
    off += part.length
  }
  return out
}

export function loadDemoSurfaces(store: WorkspaceStore): void {
  const demoPngPath = join(tmpdir(), `bypane-demo-${process.getuid?.() ?? 0}.png`)
  try {
    writeFileSync(demoPngPath, createDemoPng())
  } catch {
    // Ignore if tmp write fails; image card will display fallback error gracefully.
  }

  store.present({
    id: "demo-plan",
    kind: "markdown",
    title: "Release Plan",
    focus: true,
    origin: { mux: "standalone", label: "demo-agent" },
    content: [
      "# bypane v0.1 Release Checklist",
      "",
      "Toggle tasks below with **Space** (or click) — agents read your checked state via `bypane_state`, or press **`s`** to push feedback straight back to your agent pane.",
      "",
      "- [x] Per-session Unix socket IPC & Rex/tmux auto-dock",
      "- [x] MCP stdio server (`bypane mcp`) with human-only `ask` gates",
      "- [ ] Review latency benchmark table on tab `3`",
      "- [ ] Confirm rollout target on tab `5`",
      "",
      "## Why a companion pane?",
      "",
      "Chat stays conversational in your main pane while plans, QuickLook images/files, filterable tables, braille charts, and interactive approvals stay spatial and persistent here.",
    ].join("\n"),
  })

  store.present({
    id: "demo-image",
    kind: "image",
    title: "preview.png",
    path: demoPngPath,
    caption: "Inline PNG rendered via Kitty/Ghostty graphics (half-block fallback elsewhere). Press 'o' to open on host.",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
  })

  store.present({
    id: "demo-table",
    kind: "table",
    title: "Benchmarks",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
    columns: [
      { key: "runtime", label: "Runtime", width: 18 },
      { key: "startup", label: "Startup", align: "right", width: 10 },
      { key: "memory", label: "Peak RAM", align: "right", width: 10 },
      { key: "binary", label: "Size", align: "right", width: 10 },
      { key: "notes", label: "Notes" },
    ],
    rows: [
      { id: "scriptc", runtime: "bypane (scriptc)", startup: "1.8 ms", memory: "3.9 MB", binary: "1.9 MB", notes: "Native binary, zero runtime" },
      { id: "node24", runtime: "bypane (Node 24)", startup: "89 ms", memory: "96 MB", binary: "123 MB", notes: "Instant dev iteration" },
      { id: "ink", runtime: "Ink / React TUI", startup: "240 ms", memory: "148 MB", binary: "160 MB", notes: "Virtual DOM overhead" },
      { id: "electron", runtime: "Electron Sidecar", startup: "1450 ms", memory: "380 MB", binary: "210 MB", notes: "Heavy desktop shell" },
    ],
  })

  store.present({
    id: "demo-chart",
    kind: "chart",
    title: "Frame Timing",
    unit: "ms",
    caption: "Render + cell-diff latency per frame (braille dots)",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
    series: [
      { name: "p50", color: "#5fd787", values: [0.18, 0.16, 0.15, 0.17, 0.14, 0.13, 0.14, 0.13, 0.12, 0.13, 0.13, 0.12] },
      { name: "p99", color: "#7aa2ff", values: [0.42, 0.39, 0.45, 0.36, 0.34, 0.31, 0.35, 0.29, 0.28, 0.30, 0.27, 0.26] },
    ],
  })

  store.present({
    id: "demo-ask",
    kind: "ask",
    title: "Deploy Target",
    mode: "select",
    prompt: "Which distribution channel should we publish first?",
    context: "Agents can pre-highlight an option, but **`allow` blocks agents from submitting**. Only your keypress or click resolves this gate.",
    options: [
      { value: "npm", label: "npm + npx bypane (fastest JS onboarding)" },
      { value: "brew", label: "Homebrew tap + prebuilt scriptc binaries (~2 ms)" },
      { value: "both", label: "Both npm and GitHub Release native binaries" },
    ],
    defaultValue: "both",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
  })

  store.present({
    id: "demo-tuner",
    kind: "ui",
    title: "Rollout Tuner",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
    state: {
      replicas: 4,
      canaryPct: 20,
      region: "us-east",
      autoRollback: true,
    },
    root: {
      type: "col",
      gap: 1,
      children: [
        {
          type: "row",
          gap: 1,
          children: [
            {
              type: "box",
              title: "Est. Cost",
              child: {
                type: "stat",
                label: "{{replicas}} pods · {{region}}",
                value: "${{replicas * 38}}/mo",
                delta: "{{region == 'global' ? '+2x edge' : 'single region'}}",
                tone: "{{replicas > 10 ? 'warn' : 'primary'}}",
              },
            },
            {
              type: "box",
              title: "Projected p99",
              child: {
                type: "stat",
                label: "at {{canaryPct}}% traffic",
                value: "{{round(14 + 48 / sqrt(replicas))}} ms",
                delta: "{{autoRollback ? 'guard ON' : 'guard OFF'}}",
                tone: "{{replicas >= 4 ? 'success' : 'warn'}}",
              },
            },
            {
              type: "box",
              title: "Blast Radius",
              child: {
                type: "meter",
                label: "Canary exposure",
                value: "{{canaryPct}}",
                min: 0,
                max: 100,
                format: "{{percent}}%",
                tone: "{{canaryPct > 50 ? 'warn' : 'success'}}",
              },
            },
          ],
        },
        {
          type: "box",
          title: "Controls (Tab to focus · ←/→ or drag sliders)",
          children: [
            {
              type: "slider",
              bind: "replicas",
              label: "Replicas",
              min: 1,
              max: 16,
              step: 1,
              unit: "pods",
            },
            {
              type: "slider",
              bind: "canaryPct",
              label: "Canary traffic",
              min: 5,
              max: 100,
              step: 5,
              unit: "%",
            },
            {
              type: "segmented",
              bind: "region",
              label: "Region",
              options: [
                { value: "us-east", label: "us-east" },
                { value: "eu-west", label: "eu-west" },
                { value: "global", label: "global" },
              ],
            },
            {
              type: "toggle",
              bind: "autoRollback",
              label: "Auto-rollback on error spike",
              description: "halts rollout if 5xx > 0.5%",
            },
          ],
        },
        {
          type: "chart",
          title: "Simulated p99 Latency Curve",
          unit: "ms",
          min: 0,
          max: 80,
          series: [
            {
              name: "p99",
              color: "#7aa2ff",
              values: {
                points: 24,
                expr: "round(14 + (48 / sqrt(replicas)) * (0.65 + 0.55 * t) + sin(t * 9) * 1.6, 1)",
              },
            },
            {
              name: "p50",
              color: "#5fd787",
              values: {
                points: 24,
                expr: "round(6 + (16 / sqrt(replicas)) * (0.75 + 0.35 * t), 1)",
              },
            },
          ],
        },
        {
          type: "row",
          gap: 1,
          children: [
            {
              type: "button",
              action: "preset-safe",
              label: "Safe Default",
              set: { replicas: 4, canaryPct: 10, region: "us-east", autoRollback: true },
            },
            {
              type: "button",
              action: "preset-scale",
              label: "High Scale",
              set: { replicas: 12, canaryPct: 50, region: "global", autoRollback: true },
            },
            {
              type: "button",
              action: "apply",
              label: "Apply Rollout",
              variant: "primary",
              submit: true,
            },
          ],
        },
      ],
    },
  })

  store.present({
    id: "demo-timeline",
    kind: "ui",
    title: "Release Timeline",
    origin: { mux: "standalone", label: "demo-agent" },
    focus: false,
    state: {
      stage: "canary",
    },
    root: {
      type: "col",
      gap: 1,
      children: [
        {
          type: "box",
          title: "Pipeline Waterfall (↑/↓ or click stage to inspect)",
          child: {
            type: "timeline",
            bind: "stage",
            mode: "gantt",
            unit: "s",
            min: 0,
            max: 120,
            items: [
              {
                id: "typecheck",
                label: "Typecheck & Lint",
                status: "done",
                start: 0,
                end: 14,
                meta: "14s",
                detail: "tsc --noEmit passed across 12 source files with 0 warnings.",
              },
              {
                id: "build",
                label: "scriptc Native Build",
                status: "done",
                start: 14,
                end: 36,
                meta: "22s",
                detail: "Compiled 1.9 MB native binary (darwin-arm64 + linux-x64).",
              },
              {
                id: "tests",
                label: "Headless TUI Suite",
                status: "done",
                start: 36,
                end: 58,
                meta: "22s",
                detail: "All createTestApp, IPC socket, MCP, and gate tests green.",
              },
              {
                id: "canary",
                label: "Canary Rollout (20%)",
                status: "active",
                start: 58,
                end: 94,
                meta: "live",
                detail: "Monitoring p99 latency (0.25 ms) and error rate (0.00%) across canary nodes.",
              },
              {
                id: "global",
                label: "Global Promotion",
                status: "pending",
                start: 94,
                end: 120,
                meta: "queued",
                detail: "Awaiting human approval or automated canary bake completion.",
              },
            ],
          },
        },
        {
          type: "box",
          title: "Selected Stage · {{stage_item.label}}",
          children: [
            {
              type: "row",
              gap: 2,
              children: [
                {
                  type: "stat",
                  label: "Status",
                  value: "{{upper(stage_item.status)}}",
                  tone: "{{stage_item.status == 'done' ? 'success' : stage_item.status == 'active' ? 'primary' : 'muted'}}",
                },
                {
                  type: "stat",
                  label: "Window",
                  value: "{{stage_item.start}}s → {{stage_item.end}}s",
                  delta: "{{stage_item.end - stage_item.start}}s span",
                  tone: "code",
                },
              ],
            },
            {
              type: "text",
              content: "{{stage_item.detail}}",
              tone: "default",
            },
          ],
        },
        {
          type: "meter",
          label: "Overall release progress",
          value: 72,
          min: 0,
          max: 100,
          format: "{{percent}}% complete",
          tone: "primary",
        },
      ],
    },
  })

  store.focus("demo-plan")
}
