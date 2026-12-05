---
name: bypane
description: >
  Use bypane to project interactive visual surfaces (Markdown plans with
  checklists, QuickLook files and PNG images, filterable tables, braille charts,
  live logs, and human-gated decisions) into a companion terminal pane beside
  the user's chat. Use when sharing plans, screenshots, binary files, comparison
  tables, metric series, or multi-option decisions that are easier to inspect or
  act on spatially than in scrolling chat text.
license: MIT
---

# bypane

`bypane` is a 2 ms companion terminal pane shared between you and the user.
Inside Rex or tmux, calling `bypane` auto-splits a companion pane beside the
active pane without stealing focus.

## When to use bypane

- **Plans & checklists (`markdown`):** Push multi-step plans with `- [ ]` tasks
  instead of printing long walls of text in chat. The user can toggle tasks
  directly and leave notes (`n`); read their edits back with `state`.
- **Files, screenshots & binaries (`show`):** Push code snippets with line
  ranges (`path:start-end`), PNG screenshots (rendered inline via Kitty/Ghostty
  or half-blocks), or binary files (PDFs, videos, archives) so the user can
  press `o` to open them on their local host (`rex open` / `open`).
- **Comparisons & data (`table` / `chart` / `log`):** Push structured rows as a
  filterable, sortable table, numeric series as a braille chart, or streaming
  output as a live log surface.
- **Branching human decisions (`ask`):** Use `ask` for explicit select,
  multiselect, text, or confirm prompts. `ask` is strictly human-gated—agents
  can pre-highlight an option, never submit on the user's behalf.

Do not use `bypane` for short one-line replies or routine command noise.

## Using MCP vs. CLI

Prefer the `bypane_*` MCP tools when the `bypane` MCP server is attached;
otherwise call the `bypane` CLI directly over shell (both speak to the exact
same workspace socket).

### MCP tools (`bypane mcp`)

- `bypane_present` — show or update `markdown`, `file`, `image`, `table`, `chart`, or `log`
- `bypane_append_log` — append lines to an existing `log` surface
- `bypane_ask` — human-gated `select` | `multiselect` | `text` | `confirm` (blocks until submitted unless `wait: false`)
- `bypane_list` — list open tabs and active surface
- `bypane_state` — read checked tasks, human notes, selected rows, and `ask` answers
- `bypane_close` — close a surface tab
- `bypane_snapshot` / `bypane_act` — inspect live UI components or perform non-destructive actions (tab switch, scroll, filter, pre-highlight)

### CLI commands

If `bypane` is not on `PATH`, prefix commands with `npx -y @bypane/cli ...`.

```bash
# Show Markdown, code with highlighted lines, PNG images, or binary QuickLook
bypane show PLAN.md
bypane show src/server.ts:40-85
bypane show screenshot.png --caption "After layout fix"
bypane show report.pdf

# Push inline Markdown with interactive checkboxes
bypane md --id plan --title "Rollout Plan" <<'EOF'
# Rollout
- [x] Run unit tests
- [ ] Verify staging metrics
- [ ] Tag release
EOF

# Pipe JSON array or CSV/TSV into a filterable, sortable table
cat benchmarks.json | bypane table --id bench --title "Benchmarks"

# Render a braille chart
bypane chart --id latency --title "Latency" --unit ms \
  --series p50:14,12,13,11 --series p99:41,38,34,29

# Present a human-gated decision (prints JSON answer when user submits)
bypane ask --id deploy --title "Deploy" --mode select \
  --prompt "Pick rollout channel" --option canary --option prod

# Read back human edits (checked tasks, notes, selected table rows)
bypane state
bypane state plan
```

## Updating in place & reading feedback

- Reuse `--id <stable-id>` (or `id` in MCP) when updating an existing plan,
  table, or chart so you refresh the same tab instead of spawning duplicates.
- When the user presses `s` in `bypane`, a compact `[bypane · <Title> (<kind>)]`
  summary of their checked items, selected row, or notes is sent into your
  pane—treat it as direct user feedback on that surface.
