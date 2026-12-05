# bypane

A side pane next to your terminal coding agent for things that read poorly in scrolling chat: plans, checklists, screenshots, files, tables, charts, and approval prompts.

When your agent has something visual or interactive to share, `bypane` opens beside your chat automatically. You review plans, check off tasks, filter data, add notes, or pick an option, then press `s` to send your structured feedback straight back into your agent's prompt.

## What you get

- **One-key feedback back to your agent (`s`):** Check off plan items, highlight a table row, or attach quick notes (`n`), then press `s`. `bypane` formats a compact summary of your exact choices and notes and injects it directly into the agent pane that sent the tab, ready for you to hit Enter. No copy-pasting or re-explaining line numbers.
- **Interactive plans and checklists:** Read Markdown plans without them scrolling off screen, toggle `- [ ]` tasks with `Space` or a click, and leave notes on any tab. Agents can also read your live state at any time with `bypane state`.
- **QuickLook for files, screenshots, and binaries (`o`):** View PNG screenshots right inside Kitty or Ghostty (with half-block fallback everywhere else), jump straight to highlighted lines of code, and press `o` on PDFs, videos, images, or archives to open them in your local desktop apps.
- **Live tables, charts, and logs:** Filter table rows as you type (`/`), sort columns (`r`), inspect braille line charts for metrics or benchmarks, and filter streaming logs without leaving the terminal.
- **Human-only decision prompts:** Answer single-choice, multi-choice, free-text, or confirmation prompts in a dedicated tab. Agents can pre-highlight a suggested default, while final submission stays strictly human-only.

## Smooth Rex Integration

`bypane` works in any terminal (and in tmux), and is tuned to feel native inside [Rex](https://superlogical.com/rex):

- **Zero-setup auto-docking:** The first time an agent pushes a plan, image, table, or prompt, `bypane` automatically splits a companion pane beside your chat (`rex split --focus=false`) without stealing your cursor.
- **One-key remote file open (`o`):** Working on a remote Linux devbox over Rex? Pressing `o` on a PDF, screenshot, or video runs `rex open`, transferring and opening it directly in your Mac's native app.
- **Direct push-back (`s`) and origin jump (`g`):** Each tab remembers which Rex block pushed it. Press `s` to send your feedback straight into that pane (`rex send`), or `g` to jump focus back to it (`rex focus`) when juggling multiple agents.
- **Automatic per-window isolation:** Each Rex window gets its own `bypane` workspace automatically, so separate projects stay separate.

## Quick Start

Requires Node.js 24+.

### Option 1: One command

```bash
npm install -g bypane && bypane setup
```

*(Or run the wizard directly with `npx bypane setup`.)*

The inline setup wizard pre-selects your installed agent skill folders, lets you pick how `bypane` auto-splits in Rex or tmux, prints optional MCP config, and offers to launch a live demo pane.

### Option 2: Let your coding agent set it up

Copy and paste this into Claude Code, Codex, OpenCode, or Antigravity:

> Install `bypane` globally with `npm install -g bypane`, run `bypane setup --yes` so you have the `bypane` skill and default config, then run `bypane demo` so I can try it.

### Try the demo without installing anything

```bash
npx bypane --demo
```

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `s` or `Ctrl+S` | Push your checklist, notes, or selected row straight into the agent pane |
| `o` or `Ctrl+O` | Open the current file or image on your local machine (`rex open` / `open`) |
| `n` or `Ctrl+E` | Add a note for the agent on the current tab |
| `g` | Jump focus back to the Rex or tmux pane that pushed the current tab |
| `1–9` / `[` `]` | Switch tabs (or click with mouse) |
| `Tab` | Move focus between document, checklist, filter, and tabs |
| `Space` / `Enter` | Toggle checklist items or submit a decision prompt |
| `/` or `Ctrl+F` | Filter table rows or log lines |
| `r` | Cycle column sort (tables) |
| `y` | Copy the selected row, file path, or feedback summary to clipboard |
| `w` or `Ctrl+W` | Close the current tab |
| `?` | Show or hide shortcuts |

---

## Technical Details

### Architecture

`bypane` is built with [`tui-sdk`](https://tui-sdk.dev) and has zero other runtime dependencies. The TUI pane, CLI commands, and MCP server talk over a per-window Unix domain socket (scoped by Rex window, tmux window, working directory, or `--session <name>`).

Compiled with [`scriptc`](https://www.npmjs.com/package/scriptc), the same TypeScript codebase builds into a single native executable (~2 ms startup, ~4 MB RAM).

### CLI Reference

Agents and shell scripts can push tabs directly from the command line:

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

# Read current tab state (checked items, notes, selected row, ask answers)
bypane state

# Manage installed agent skill files
bypane skill setup | status | show | remove
```

### MCP Server (Optional)

Agents can use `bypane` via the installed skill and CLI alone, or connect over MCP (`bypane mcp`) for structured tools:

- `bypane_present`: create or update `markdown`, `file`, `image`, `table`, `chart`, or `log` tabs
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
