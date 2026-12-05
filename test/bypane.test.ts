import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { createAgent } from "tui/agent"
import { selectPrompt } from "tui/prompt"
import { createIpcHandler } from "../src/cli.ts"
import { loadConfig, saveConfig } from "../src/config.ts"
import { createDemoPng, loadDemoSurfaces } from "../src/demo.ts"
import { sendIpc, startIpcServer } from "../src/ipc.ts"
import { handleMcpToolCall } from "../src/mcp.ts"
import { decodePng, isPngBuffer } from "../src/png.ts"
import { runSetupWizard } from "../src/setup.ts"
import { BYPANE_SKILL_MD, discoverSkillTargets, installSkillTo, removeSkillFrom } from "../src/skill.ts"
import { WorkspaceStore } from "../src/state.ts"
import { bypaneTheme, createBypaneUi } from "../src/ui.ts"

test("PNG pure-TS decoder roundtrips generated demo PNG and renders via Kitty and half-blocks", () => {
  const png = createDemoPng(32, 20)
  assert.equal(isPngBuffer(png), true)
  const decoded = decodePng(png)
  assert.equal(decoded.width, 32)
  assert.equal(decoded.height, 20)
  assert.equal(decoded.rgba.length, 32 * 20 * 4)
  assert.equal(decoded.rgba[3], 255)

  const imgPath = join(tmpdir(), `bypane-test-${process.pid}.png`)
  writeFileSync(imgPath, png)
  try {
    const store = new WorkspaceStore("test-img")
    store.present({ kind: "image", title: "shot.png", path: imgPath, caption: "Test shot" })

    const uiKitty = createBypaneUi(store, "/tmp/test.sock")
    const appKitty = createTestApp({ columns: 70, rows: 22, graphics: true, theme: bypaneTheme, view: uiKitty.view, keys: uiKitty.keys })
    assert.ok(appKitty.graphics().length > 0, "Expected Kitty graphics output")
    assert.ok(appKitty.screen().join("\n").includes("shot.png"))

    const uiBlocks = createBypaneUi(store, "/tmp/test.sock")
    const appBlocks = createTestApp({ columns: 70, rows: 22, graphics: false, theme: bypaneTheme, view: uiBlocks.view, keys: uiBlocks.keys })
    assert.equal(appBlocks.graphics().length, 0)
    assert.ok(appBlocks.screen().join("\n").includes("Test shot"))
  } finally {
    unlinkSync(imgPath)
  }
})

test("Markdown surface syncs checklist toggles, saves notes, and sends structured feedback on 's'", () => {
  const store = new WorkspaceStore("test-md")
  store.present({
    id: "plan",
    kind: "markdown",
    title: "Plan",
    content: "# Ship Plan\n\n- [x] Done task\n- [ ] Next task\n",
    origin: { mux: "rex", paneId: "block:test-origin" },
  })

  const sent: { summary: string }[] = []
  const ui = createBypaneUi(store, "/tmp/test.sock", {
    onSendFeedback: (_s, summary) => {
      sent.push({ summary })
      return { ok: true, via: "mock-rex" }
    },
  })
  const app = createTestApp({ columns: 80, rows: 24, mouse: true, theme: bypaneTheme, view: ui.view, keys: ui.keys })

  const initial = app.screen().join("\n")
  assert.ok(initial.includes("Ship Plan"))
  assert.ok(initial.includes("Checklist (1/2)"))

  // Tab from ScrollArea to CheckboxGroup, move to second task, toggle with Space.
  app.press("tab")
  app.press("down")
  app.press("space")

  const surface = store.get("plan")
  assert.ok(surface && surface.kind === "markdown")
  assert.equal(surface.checklist[1]?.checked, true)
  assert.ok(surface.content.includes("- [x] Next task"))
  assert.ok(app.screen().join("\n").includes("Checklist (2/2)"))

  // Add a note with Ctrl+E (works even when CheckboxGroup has focus) and submit.
  app.press("ctrl+e")
  app.type("Looks ready to ship")
  app.press("enter")
  assert.equal(surface.notes.length, 1)
  assert.equal(surface.notes[0]?.text, "Looks ready to ship")

  // Send feedback via Ctrl+S.
  app.press("ctrl+s")
  assert.equal(sent.length, 1)
  assert.ok(sent[0]!.summary.includes("Checked (2): Done task; Next task"))
  assert.ok(sent[0]!.summary.includes("Looks ready to ship"))
})

test("QuickLook renders binary file card and invokes host opener on 'o'", () => {
  const pdfPath = join(tmpdir(), `bypane-test-${process.pid}.pdf`)
  writeFileSync(pdfPath, Buffer.from("%PDF-1.4\n%fake\n\0\0"))
  try {
    const store = new WorkspaceStore("test-file")
    store.present({ kind: "file", path: pdfPath })
    const opened: string[] = []
    const ui = createBypaneUi(store, "/tmp/test.sock", {
      onOpenExternal: (target) => {
        opened.push(target)
        return { ok: true, via: "rex open" }
      },
    })
    const app = createTestApp({ columns: 80, rows: 20, theme: bypaneTheme, view: ui.view, keys: ui.keys })
    const screen = app.screen().join("\n")
    assert.ok(screen.includes("QuickLook · External File"))
    assert.ok(screen.includes("Press [o] to open"))

    app.press("o")
    assert.deepEqual(opened, [pdfPath])
  } finally {
    unlinkSync(pdfPath)
  }
})

test("Table filters live, sorts numerically, copies selection; Chart and Log render cleanly", () => {
  const store = new WorkspaceStore("test-data")
  store.present({
    id: "tbl",
    kind: "table",
    title: "Bench",
    columns: ["name", "latency"],
    rows: [
      { id: "a", name: "alpha", latency: "120 ms" },
      { id: "b", name: "beta", latency: "14 ms" },
      { id: "c", name: "gamma", latency: "45 ms" },
    ],
  })
  store.present({
    id: "chr",
    kind: "chart",
    title: "Latency",
    unit: "ms",
    series: [{ name: "p95", values: [12, 18, 9, 25, 14, 11] }],
    focus: false,
  })
  store.present({
    id: "lg",
    kind: "log",
    title: "Worker Log",
    lines: ["INFO boot ok", "WARN retry 1", "ERROR timeout"],
    focus: false,
  })

  const ui = createBypaneUi(store, "/tmp/test.sock")
  const app = createTestApp({ columns: 80, rows: 24, theme: bypaneTheme, view: ui.view, keys: ui.keys })

  // Filter table for "beta"
  app.press("ctrl+f")
  app.type("beta")
  app.press("enter")
  const filtered = app.screen().join("\n")
  assert.ok(filtered.includes("1/3"))
  assert.ok(filtered.includes("beta"))
  assert.ok(!filtered.includes("alpha"))

  // Copy selected row
  app.press("enter")
  app.press("y")
  assert.ok(app.copied().join("\n").includes("beta"))

  // Clear filter and verify numeric sort via 'r' (col 0 asc -> desc -> col 1 asc: 14 ms before 120 ms)
  app.press("ctrl+f")
  app.press("backspace")
  app.press("backspace")
  app.press("backspace")
  app.press("backspace")
  app.press("enter")
  app.press("r") // col 0 asc
  app.press("r") // col 0 desc
  app.press("r") // col 1 asc (latency: 14 ms, 45 ms, 120 ms)
  const sortedScreen = app.screen().join("\n")
  assert.ok(sortedScreen.indexOf("14 ms") < sortedScreen.indexOf("120 ms"))

  // Switch to Chart tab (tab 2)
  app.press("2")
  const chartScreen = app.screen().join("\n")
  assert.ok(chartScreen.includes("p95"))
  assert.ok(chartScreen.includes("last 11.00 ms"))

  // Switch to Log tab (tab 3), append a line, filter for ERROR
  app.press("3")
  store.appendLog("lg", ["ERROR fatal crash"])
  app.frame.redraw()
  app.settle()
  app.press("/")
  app.type("ERROR")
  app.press("enter")
  const logScreen = app.screen().join("\n")
  assert.ok(logScreen.includes("2/4 lines"))
  assert.ok(logScreen.includes("fatal crash"))
})

test("Ask surface enforces human-only submission against tui/agent while allowing real human submit", async () => {
  const store = new WorkspaceStore("test-ask")
  store.present({
    id: "gate",
    kind: "ask",
    title: "Approve Deploy",
    mode: "select",
    prompt: "Choose rollout channel",
    options: [
      { value: "canary", label: "Canary (5%)" },
      { value: "prod", label: "Production (100%)" },
    ],
  })

  const ui = createBypaneUi(store, "/tmp/test.sock")
  const app = createTestApp({ columns: 80, rows: 22, theme: bypaneTheme, view: ui.view, keys: ui.keys })
  const agent = createAgent(app, { allow: ui.allowAgentStep })

  // Agent can inspect snapshot and highlight an option, but MUST be refused on select or untargeted enter.
  const snap = agent.snapshot()
  assert.ok(snap.components.some((c) => c.ref === "ask-select-gate"))

  const hiRes = agent.act({ steps: [{ ref: "ask-select-gate", action: "highlight", args: ["prod"] }] })
  assert.equal(hiRes.ok, true)

  const blockedSelect = agent.act({ steps: [{ ref: "ask-select-gate", action: "select", args: ["prod"] }] })
  assert.equal(blockedSelect.ok, false)

  const blockedEnter = agent.act({ steps: [{ ref: "", action: "press", args: ["enter"] }] })
  assert.equal(blockedEnter.ok, false)

  const askSurf = store.get("gate")
  assert.ok(askSurf && askSurf.kind === "ask")
  assert.equal(askSurf.answer.status, "pending")

  // Real human presses Enter -> waiter resolves immediately!
  const waiter = store.waitForAsk("gate", 2000)
  app.press("enter")
  const ans = await waiter
  assert.equal(ans.status, "submitted")
  assert.equal(ans.value, "prod")
  assert.ok(app.screen().join("\n").includes("✓ ANSWERED"))
})

test("Unix socket IPC and MCP tool bridge work end-to-end including blocking ask", async () => {
  const session = `bypane-test-ipc-${process.pid}`
  const store = new WorkspaceStore(session)
  const ui = createBypaneUi(store, "/tmp/test.sock")
  const app = createTestApp({ columns: 80, rows: 24, theme: bypaneTheme, view: ui.view, keys: ui.keys })
  const driver = createAgent(app, { allow: ui.allowAgentStep })

  const server = startIpcServer(
    session,
    createIpcHandler(
      store,
      () => driver,
      () => {
        app.frame.redraw()
        app.settle()
      },
    ),
  )

  try {
    // 1. Present a markdown plan over MCP tool handler
    const pres = await handleMcpToolCall(
      session,
      "bypane_present",
      {
        id: "spec",
        kind: "markdown",
        title: "Spec",
        content: "# Spec\n\n- [ ] Step A\n",
      },
      false,
    )
    assert.equal(pres.isError, false)

    // 2. List surfaces over IPC
    const listRes = await sendIpc(session, { id: "1", op: "list" }, { autoDock: false })
    assert.equal(listRes.ok, true)
    assert.equal(store.surfaces.length, 1)

    // 3. Call blocking bypane_ask over MCP while simulating human submit 40ms later
    const askPromise = handleMcpToolCall(
      session,
      "bypane_ask",
      {
        id: "confirm-1",
        title: "Confirm",
        mode: "confirm",
        prompt: "Proceed with release?",
        wait: true,
        timeoutMs: 3000,
      },
      false,
    )

    setTimeout(() => {
      app.press("enter")
    }, 50)

    const askOut = await askPromise
    assert.equal(askOut.isError, false)
    const parsed = JSON.parse(askOut.text) as { answer: { status: string; value: boolean } }
    assert.equal(parsed.answer.status, "submitted")
    assert.equal(parsed.answer.value, true)

    // 4. Snapshot + demo load sanity check
    const snapRes = await handleMcpToolCall(session, "bypane_snapshot", {}, false)
    assert.equal(snapRes.isError, false)
    assert.ok(snapRes.text.includes("ANSWERED"))

    loadDemoSurfaces(store)
    assert.ok(store.surfaces.length >= 5)
  } finally {
    server.close()
  }
})

test("Tab underline snaps cleanly under active tab when pane is resized / zoomed", () => {
  const store = new WorkspaceStore("test-resize")
  loadDemoSurfaces(store)
  const ui = createBypaneUi(store, "/tmp/test.sock")
  const app = createTestApp({ columns: 60, rows: 24, theme: bypaneTheme, view: ui.view, keys: ui.keys })

  // Select tab 2 while narrow (60 cols) and settle spring
  app.press("2")
  for (let i = 0; i < 30; i++) app.advance(30)

  // Simulate Rex zoom to 140 cols
  app.resize(140, 40)
  app.settle()
  const zoomed = app.screen()
  const tabRow = zoomed[1] ?? ""
  const ruleRow = zoomed[2] ?? ""
  const tabStart = tabRow.indexOf("2:preview.png")
  const barStart = ruleRow.indexOf("━")
  assert.ok(tabStart > 0, `Expected full tab 2 label after zoom, got: ${tabRow}`)
  assert.ok(Math.abs(barStart - (tabStart - 1)) <= 1, `Expected underline near col ${tabStart - 1}, got ${barStart}`)

  // Unzoom back to 60 cols
  app.resize(60, 24)
  app.settle()
  const unzoomed = app.screen()
  const tab2Col = (unzoomed[1] ?? "").indexOf("2:")
  const barCol = (unzoomed[2] ?? "").indexOf("━")
  assert.ok(tab2Col > 0)
  assert.ok(Math.abs(barCol - (tab2Col - 1)) <= 1, `Expected underline near col ${tab2Col - 1}, got ${barCol}`)
})

test("Skill repo file matches embedded SKILL.md, installs/removes safely, and setup wizard persists config", async () => {
  const repoSkill = readFileSync(new URL("../skills/bypane/SKILL.md", import.meta.url), "utf8")
  assert.equal(repoSkill, BYPANE_SKILL_MD)

  const fakeHome = mkdtempSync(join(tmpdir(), "bypane-home-"))
  try {
    // Non-interactive setup wizard invokes permanent CLI install automatically, writes config + skill
    let installCalled = 0
    let setupOut = ""
    await runSetupWizard({
      yes: true,
      overrideHome: fakeHome,
      writeOut: (s) => {
        setupOut += s
      },
      installCli: () => {
        installCalled++
        return { status: "installed", via: "npm install -g @bypane/cli" }
      },
    })
    assert.equal(installCalled, 1)
    assert.ok(setupOut.includes("bypane mcp"))
    const cfg = loadConfig(fakeHome)
    assert.equal(cfg.autoDock, true)
    assert.equal(cfg.splitDirection, "right")
    assert.equal(cfg.splitRatio, 44)

    const targets = discoverSkillTargets(fakeHome, fakeHome)
    const agents = targets.find((t) => t.id === "agents")
    assert.ok(agents && agents.installed && agents.managed)
    assert.equal(existsSync(agents.path), true)

    // Save custom layout config and verify roundtrip
    saveConfig({ autoDock: true, splitDirection: "below", splitRatio: 38 }, fakeHome)
    const updatedCfg = loadConfig(fakeHome)
    assert.equal(updatedCfg.splitDirection, "below")
    assert.equal(updatedCfg.splitRatio, 38)

    // Managed skill removes cleanly
    const removed = removeSkillFrom(agents.path)
    assert.equal(removed.status, "removed")
    assert.equal(existsSync(agents.path), false)

    // Unmanaged custom SKILL.md is protected unless force=true
    installSkillTo(agents.path)
    writeFileSync(agents.path, "# Custom user skill\n", "utf8")
    assert.equal(removeSkillFrom(agents.path, false).status, "unmanaged")
    assert.equal(removeSkillFrom(agents.path, true).status, "removed")
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test("tui/prompt selectPrompt works cleanly with bypaneTheme for setup wizard", () => {
  let picked: string | null = null
  const app = createTestApp({
    columns: 72,
    rows: 10,
    ...selectPrompt(
      {
        theme: bypaneTheme,
        message: "Auto-dock placement?",
        items: [
          { value: "right:44", label: "Right (44%)" },
          { value: "below:38", label: "Below (38%)" },
        ],
        defaultValue: "right:44",
      },
      (v) => {
        picked = v
      },
    ),
  })
  assert.ok(app.screen().join("\n").includes("Auto-dock placement?"))
  app.press("down")
  app.press("enter")
  assert.equal(picked, "below:38")
})

