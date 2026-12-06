# bypane

Anything beyond the chat, right beside it.

`bypane` is a lightweight companion terminal pane next to your coding agent for visual and interactive work: Markdown plans with checklists, files and screenshots, filterable tables, braille charts, live logs, approval prompts, and generative terminal UIs built on [`tui-sdk`](https://tui-sdk.dev).

When an agent has something structured or interactive to share, `bypane` opens beside your chat automatically. You toggle tasks, tune sliders, inspect a timeline, add state-scoped notes (`n`), or submit a decision, and `bypane` injects the structured result straight back into the originating agent pane.

## What you get

- **State-scoped notes, inline quotes, and direct push-back (`n`, `s`):** Drag or double-click any fragment in Markdown or code to highlight it, then press `n` to attach a comment with the exact `Quote:` (and `:start-end` line range on files) straight into your agent pane. On interactive UIs, `n` → `Enter` tags the active state or stage, submit buttons push immediately, and `s` sends current state plus any unsent notes without duplicating earlier sends.
- **Generative terminal UIs (`bypane ui`):** Agents can compose custom interfaces from declarative `tui-sdk` primitives: layout containers (`col`, `row`, `box`, `divider`), visual components (`text`, `badge`, `stat`, `markdown`, `meter`, `sparkline`, `chart`, `canvas`, `table`), and interactive controls (`slider`, `toggle`, `segmented`, `select`, `checkboxes`, `input`, `timeline` in `steps` or `gantt` mode, `button`). Values update live through safe `{{expr}}` formulas with zero `eval`.
- **Custom `tui-sdk` apps (`bypane app`):** When declarative controls fall short, agents can run arbitrary TypeScript or JavaScript modules using the full `tui` SDK (`drawShader`, `createCanvas`, `createSpring`, custom widgets, mouse and drag handlers) alongside `bypane/primitives`. Each app runs in an isolated worker process, pauses animation timers when its tab is inactive, hot-reloads on code changes, accepts live state patches without restarting, and traps errors inside its own tab.
- **Interactive plans and checklists:** Read Markdown plans without them scrolling off screen, toggle `- [ ]` tasks with `Space` or a click, and let agents inspect live edits via `bypane state`.
- **QuickLook for files, screenshots, and binaries (`o`):** View PNG screenshots inline in Kitty or Ghostty (with truecolor half-block fallback everywhere else), inspect highlighted code ranges, and press `o` on PDFs, images, videos, or archives to open them in local desktop apps.
- **Live tables, charts, and logs:** Filter rows or log lines as you type (`/`), sort columns (`r`), and inspect braille line charts inside the terminal.
- **Human-only gates (`ask`, `ui --wait`, `app --wait`):** Agents can pre-highlight a default or render interactive controls, while final submission stays strictly human-only.
- **Small footprint:** Built on `tui-sdk` with zero extra runtime dependencies: ~2 ms startup and ~4 MB peak RAM as a ~2 MB native binary (via `scriptc`), or direct execution on Node.js 24 with cell-diff rendering at 60 fps.

## Smooth Rex Integration

`bypane` works in any terminal (and in tmux), and is tuned to feel native inside [Rex](https://superlogical.com/rex):

- **Zero-setup auto-docking:** The first time an agent pushes a surface, `bypane` splits a companion pane beside your chat (`rex split --focus=false`) without stealing focus.
- **One-key remote file open (`o`):** Working on a remote Linux devbox over Rex? Pressing `o` on a PDF, screenshot, or video runs `rex open`, transferring and opening it directly in your Mac's native app.
- **Direct push-back (`n`, `s`) and origin jump (`g`):** Each tab remembers which Rex block pushed it. Notes, submit actions, and `s` summaries inject directly into that pane (`rex send`), and `g` jumps focus back to it (`rex focus`) when juggling multiple agents.
- **Automatic per-window isolation:** Each Rex window gets its own `bypane` workspace automatically, so separate projects stay separate.

## Quick Start

Requires Node.js 24+.

### Option 1: One command

```bash
npx @bypane/cli setup
```

The inline setup wizard installs `bypane` permanently on your `PATH`, adds the `bypane` skill to your agent folders, registers the `bypane` MCP server in detected agents (Claude Code, Codex, Antigravity, OpenCode, Cursor), lets you pick how `bypane` auto-splits in Rex or tmux, and offers to launch a live demo pane.

### Option 2: Let your coding agent set it up

Copy and paste this into Claude Code, Codex, OpenCode, or Antigravity:

> Run `npx -y @bypane/cli setup --yes` so `bypane` and its agent skill are installed and configured, then run `bypane demo` so I can try it.

### Try the demos without configuring anything

```bash
# Built-in workspace (plans, image, table, chart, decision gate, Rollout Tuner, Release Timeline)
npx @bypane/cli --demo

# Custom tui-sdk app example (live 30 fps shader stage + braille spring curve + sliders)
bypane app examples/spring-studio.ts --id spring --title "Spring Studio"
```

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `n` or `Ctrl+E` | Add a state- or quote-scoped note (`Enter` saves and sends immediately to the agent pane) |
| `Drag` / `Double-click` | Highlight a text fragment in Markdown or code (`n` comment, `y` copy, `Esc` clear) |
| `s` or `Ctrl+S` | Push current state and any unsent notes straight into the agent pane |
| `o` or `Ctrl+O` | Open the current file or image on your local machine (`rex open` / `open`) |
| `g` | Jump focus back to the Rex or tmux pane that pushed the current tab |
| `1–9` / `[` `]` | Switch tabs (or click with mouse) |
| `Tab` / `Shift+Tab` | Cycle focus across controls, checklists, filters, custom app widgets, and tabs |
| `←` `→` / `↑` `↓` | Adjust sliders and segmented controls, step timeline stages, or scroll |
| `Space` / `Enter` | Toggle checkboxes/switches, press buttons, or submit a decision prompt |
| `/` or `Ctrl+F` | Filter table rows or log lines |
| `r` | Cycle column sort (tables) |
| `y` | Copy the selected row, file path, or full scoped summary to clipboard |
| `w` or `Ctrl+W` | Close the current tab (and stop any attached app worker) |
| `?` | Show or hide shortcuts |

---

## Technical Details

### Architecture & Performance

`bypane` is built with [`tui-sdk`](https://tui-sdk.dev) and has zero other runtime dependencies. The TUI pane, CLI commands, and MCP server communicate over a per-window Unix domain socket (scoped by Rex window, tmux window, working directory, or `--session <name>`).

Custom apps (`bypane app`) run in isolated Node 24 child processes with native TypeScript support and a module hook that resolves `"tui"`, `"tui/*"`, and `"bypane/primitives"` from any file path or inline code string. Workers stream binary `Cells` buffers and incremental style tables over Node IPC, pause animation timers when their tab is inactive, and translate host keyboard, focus, and SGR mouse events into app-local coordinates.

| Runtime | Startup | Peak RAM | Size |
| :--- | ---: | ---: | ---: |
| Native binary (`scriptc`) | ~2 ms | ~4 MB | ~2 MB |
| Node.js 24 (`npx @bypane/cli`) | ~90 ms | ~96 MB | Node runtime |

Every frame is diffed cell-by-cell so idle panes use zero CPU and scrolling, filtering, and animations stay responsive up to 60 fps. To compile a standalone native binary locally (requires `clang` + `lld`):

```bash
npm run build:native
```

### Authoring a Custom App (`bypane app`)

Export a default factory receiving `ctx` (or named `view` / `keys` exports):

```ts
import { drawShader, rgb, split } from "tui"
import { Slider } from "bypane/primitives"

export default function (ctx) {
  let gain = Number(ctx.state.gain ?? 50)
  return {
    fps: 30,
    hints: ["←/→ tune", "Enter apply"],
    summary: () => `gain=${gain}%`,
    view(frame) {
      const [stage, controls] = split(frame.rect, "rows", [-1, 4], 1)
      drawShader(frame, stage, (x, y, t) => rgb(0.1, gain / 120, 0.4 + 0.2 * Math.sin(x * 0.1 - t)))
      Slider.Root(
        frame,
        { id: "gain", label: "Gain", min: 0, max: 100, step: 5, unit: "%", value: gain, onValueChange: (v) => { gain = v; ctx.setState({ gain }) } },
        (r) => Slider.Track(r, controls),
      )
    },
    keys(key) {
      if (key.name === "enter") {
        ctx.submit("apply", { gain })
        return true
      }
      return false
    },
  }
}
```

See [`examples/spring-studio.ts`](examples/spring-studio.ts) for a complete example combining `drawShader`, `createCanvas("braille")`, `Slider`, `Button`, live `ctx.onState(...)` updates, and mouse interaction.

### CLI Reference

Agents and shell scripts can push tabs directly from the command line (or `npx -y @bypane/cli ...` if not installed globally):

```bash
# Show Markdown, code with highlighted lines, PNG images, or binary QuickLook
bypane show PLAN.md
bypane show src/ui.ts:1-60
bypane show screenshot.png --caption "After layout polish"
bypane show report.pdf

# Pipe JSON, CSV, or TSV into a filterable, sortable table
cat rows.json | bypane table --title "Results"

# Render a braille chart
bypane chart --title "Latency" --unit ms --series p50:12,14,11,10 --series p99:42,38,31,29

# Stream lines into a filterable log surface
tail -n 200 app.log | bypane log --title "App Log"

# Present a human-only decision prompt (blocks until submitted)
bypane ask --title "Deploy" --prompt "Choose rollout" --option canary --option prod

# Compose a declarative generative UI (sliders, timelines, reactive stats/charts)
cat tuner.json | bypane ui --id tuner --title "Rollout Tuner" --wait

# Run a custom tui-sdk TypeScript app (or stream live state without restarting)
bypane app examples/spring-studio.ts --id spring --title "Spring Studio"
bypane app --id spring --state '{"stiffness":420,"damping":14}'

# Read current tab state (checked items, notes, selected row, UI/app state)
bypane state

# Manage installed agent skill files and MCP registrations
bypane skill setup | status | show | remove
bypane mcp setup | status | remove
```

### MCP Server

`bypane setup` (or `bypane mcp setup`) automatically registers `bypane mcp` in detected agents (Claude Code, Codex, Antigravity, OpenCode, Cursor) so `bypane_*` tools appear directly in the model's tool list on every turn:

- `bypane_present`: create or update `markdown`, `file`, `image`, `table`, `chart`, `log`, `ui`, or `app` tabs
- `bypane_ui`: compose a declarative generative UI tree with `{{expr}}` formulas and optional `wait: true` human submission
- `bypane_app`: run arbitrary TypeScript/JavaScript `tui` SDK code (`path` or inline `code`) in an isolated worker, stream live `state` patches, or block with `wait: true`
- `bypane_append_log`: append lines to an open log tab
- `bypane_ask`: show a human-gated `select`, `multiselect`, `text`, or `confirm` prompt
- `bypane_list`, `bypane_state`, `bypane_close`: inspect open tabs, read user edits, or close tabs
- `bypane_snapshot`, `bypane_act`: inspect live UI components or run non-destructive UI actions via `tui/agent`

### Development

```bash
npm install
npm run typecheck
npm run build
npm test
```
