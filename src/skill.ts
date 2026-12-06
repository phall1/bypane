import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const SKILL_MARKER =
  '<!-- Installed by "bypane skill setup". Remove with "bypane skill remove". -->'

export const BYPANE_SKILL_MD = `---
name: bypane
description: >
  Use bypane to project interactive visual surfaces (Markdown plans with
  checklists, QuickLook files and PNG images, filterable tables, braille charts,
  live logs, human-gated decisions, and custom generative TUIs with sliders,
  toggles, segmented pickers, meters, and interactive timelines) into a companion
  terminal pane beside the user's chat. Use when sharing plans, screenshots,
  binary files, comparison tables, metric series, multi-option decisions, or
  bespoke interactive controls that are easier to comprehend and manipulate
  spatially than in scrolling chat text.
license: MIT
---

# bypane

\`bypane\` is a 2 ms companion terminal pane shared between you and the user.
Inside Rex or tmux, calling \`bypane\` auto-splits a companion pane beside the
active pane without stealing focus.

## When to use bypane

- **Plans & checklists (\`markdown\`):** Push multi-step plans with \`- [ ]\` tasks
  instead of printing long walls of text in chat. The user can toggle tasks
  directly and leave notes (\`n\`); read their edits back with \`state\`.
- **Files, screenshots & binaries (\`show\`):** Push code snippets with line
  ranges (\`path:start-end\`), PNG screenshots (rendered inline via Kitty/Ghostty
  or half-blocks), or binary files (PDFs, videos, archives) so the user can
  press \`o\` to open them on their local host (\`rex open\` / \`open\`).
- **Comparisons & data (\`table\` / \`chart\` / \`log\`):** Push structured rows as a
  filterable, sortable table, numeric series as a braille chart, or streaming
  output as a live log surface.
- **Branching human decisions (\`ask\`):** Use \`ask\` for explicit select,
  multiselect, text, or confirm prompts. \`ask\` is strictly human-gated—agents
  can pre-highlight an option, never submit on the user's behalf.
- **Custom generative TUIs (\`ui\`):** When a preset isn't enough, compose an
  interactive surface from \`tui-sdk\` primitives—\`col\`, \`row\`, \`box\`, \`divider\`,
  \`text\`, \`badge\`, \`stat\`, \`markdown\`, \`meter\`, \`sparkline\`, \`chart\`, \`canvas\`,
  \`table\`, \`slider\`, \`toggle\`, \`segmented\`, \`select\`, \`checkboxes\`, \`input\`,
  \`timeline\` (\`steps\` | \`gantt\`), and \`button\`—with reactive \`{{expr}}\` formulas,
  human-gated \`submit: true\` buttons, and automatic state push-back.
- **Arbitrary \`tui-sdk\` apps (\`app\`):** When you need custom drawing, shaders,
  live animations, interactive canvases, physics/motion visualizers, or bespoke
  multi-pane tools beyond declarative primitives, push a TypeScript/JavaScript
  module with \`bypane app\` / \`bypane_app\`. It runs inside an isolated worker
  with full access to \`"tui"\` and \`"bypane/primitives"\`, sharing \`bypane\`'s
  tabs, scoped notes (\`n\`), and push-back (\`ctx.submit\`, \`ctx.send\`, \`s\`).

Do not use \`bypane\` for short one-line replies or routine command noise.

## Using MCP vs. CLI

Prefer the \`bypane_*\` MCP tools when the \`bypane\` MCP server is attached;
otherwise call the \`bypane\` CLI directly over shell (both speak to the exact
same workspace socket).

### MCP tools (\`bypane mcp\`)

- \`bypane_present\` — show or update \`markdown\`, \`file\`, \`image\`, \`table\`, \`chart\`, \`log\`, \`ui\`, or \`app\`
- \`bypane_ui\` — compose a custom generative terminal UI tree (\`root\`, \`state\`, optional \`wait: true\` with human-gated \`submit: true\` button)
- \`bypane_app\` — run arbitrary TypeScript/JavaScript \`tui\` SDK code in an isolated companion worker (\`path\` or inline \`code\`, live \`state\` streaming, optional \`wait: true\` with \`ctx.submit\`)
- \`bypane_append_log\` — append lines to an existing \`log\` surface
- \`bypane_ask\` — human-gated \`select\` | \`multiselect\` | \`text\` | \`confirm\` (blocks until submitted unless \`wait: false\`)
- \`bypane_list\` — list open tabs and active surface
- \`bypane_state\` — read checked tasks, human notes, selected rows, and \`ask\` answers
- \`bypane_close\` — close a surface tab
- \`bypane_snapshot\` / \`bypane_act\` — inspect live UI components or perform non-destructive actions (tab switch, scroll, filter, pre-highlight)

### CLI commands

If \`bypane\` is not on \`PATH\`, prefix commands with \`npx -y @bypane/cli ...\`.

\`\`\`bash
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
bypane chart --id latency --title "Latency" --unit ms \\
  --series p50:14,12,13,11 --series p99:41,38,34,29

# Present a human-gated decision (prints JSON answer when user submits)
bypane ask --id deploy --title "Deploy" --mode select \\
  --prompt "Pick rollout channel" --option canary --option prod

# Compose a generative interactive UI (sliders, timelines, reactive stats/charts)
bypane ui --id tuner --title "Rollout Tuner" --wait <<'EOF'
{
  "state": { "replicas": 4, "canaryPct": 20, "region": "us-east", "autoRollback": true },
  "root": {
    "type": "col", "gap": 1,
    "children": [
      { "type": "row", "gap": 1, "children": [
        { "type": "box", "title": "Cost", "child": { "type": "stat", "label": "{{replicas}} pods", "value": "\${{replicas * 38}}/mo" } },
        { "type": "box", "title": "Exposure", "child": { "type": "meter", "value": "{{canaryPct}}", "min": 0, "max": 100 } }
      ]},
      { "type": "slider", "bind": "replicas", "label": "Replicas", "min": 1, "max": 16, "step": 1, "unit": "pods" },
      { "type": "slider", "bind": "canaryPct", "label": "Canary", "min": 5, "max": 100, "step": 5, "unit": "%" },
      { "type": "segmented", "bind": "region", "label": "Region", "options": ["us-east", "eu-west", "global"] },
      { "type": "toggle", "bind": "autoRollback", "label": "Auto-rollback on error spike" },
      { "type": "button", "action": "apply", "label": "Apply Rollout", "variant": "primary", "submit": true }
    ]
  }
}
EOF

# Run an arbitrary custom tui-sdk TypeScript app (or stream live state updates)
bypane app examples/spring-studio.ts --id spring --title "Spring Studio"
bypane app --id spring --state '{"stiffness":320,"damping":20}'

# Read back human edits (checked tasks, notes, selected table rows, UI/app state)
bypane state
bypane state plan
\`\`\`

## Updating in place & reading feedback

- Reuse \`--id <stable-id>\` (or \`id\` in MCP) when updating an existing plan,
  table, chart, UI, or app so you refresh the same tab instead of spawning duplicates.
- When the user highlights a Markdown/code fragment and adds a note (\`n\` → \`Enter\`),
  clicks a \`submit\` button, or presses \`s\` in \`bypane\`, a compact \`[bypane · <Title> (<kind>)]\`
  block with the active state or \`Quote:\` snippet is sent into your pane without duplicating
  previously transmitted notes.
`

export interface SkillTarget {
  id: string
  label: string
  path: string
  detected: boolean
  installed: boolean
  managed: boolean
}

function homeDir(overrideHome?: string): string {
  return overrideHome || process.env.HOME || homedir()
}

export function discoverSkillTargets(overrideHome?: string, cwd = process.cwd()): SkillTarget[] {
  const home = homeDir(overrideHome)
  const candidates: { id: string; label: string; root: string; file: string; alwaysShow?: boolean }[] = [
    {
      id: "agents",
      label: "~/.agents/skills/bypane (universal: Codex, Antigravity, OpenCode, Claude)",
      root: join(home, ".agents"),
      file: join(home, ".agents", "skills", "bypane", "SKILL.md"),
      alwaysShow: true,
    },
    {
      id: "claude",
      label: "~/.claude/skills/bypane (Claude Code)",
      root: join(home, ".claude"),
      file: join(home, ".claude", "skills", "bypane", "SKILL.md"),
    },
    {
      id: "codex",
      label: "~/.codex/skills/bypane (Codex)",
      root: join(home, ".codex"),
      file: join(home, ".codex", "skills", "bypane", "SKILL.md"),
    },
    {
      id: "project",
      label: "./.agents/skills/bypane (current project only)",
      root: cwd,
      file: join(cwd, ".agents", "skills", "bypane", "SKILL.md"),
      alwaysShow: true,
    },
  ]

  return candidates.map((c) => {
    const installed = existsSync(c.file)
    let managed = false
    if (installed) {
      try {
        managed = readFileSync(c.file, "utf8").includes(SKILL_MARKER)
      } catch {
        managed = false
      }
    }
    return {
      id: c.id,
      label: c.label,
      path: c.file,
      detected: c.alwaysShow ? c.id === "agents" : existsSync(c.root),
      installed,
      managed,
    }
  })
}

export function formatInstalledSkill(): string {
  // Insert marker right after frontmatter closing "---" so frontmatter stays valid YAML.
  const endFm = BYPANE_SKILL_MD.indexOf("\n---\n", 4)
  if (endFm < 0) return `${SKILL_MARKER}\n\n${BYPANE_SKILL_MD}`
  const splitAt = endFm + 5
  return `${BYPANE_SKILL_MD.slice(0, splitAt)}\n${SKILL_MARKER}\n${BYPANE_SKILL_MD.slice(splitAt)}`
}

export function installSkillTo(filePath: string): { path: string; status: "installed" | "updated" } {
  const existed = existsSync(filePath)
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, formatInstalledSkill(), "utf8")
  return { path: filePath, status: existed ? "updated" : "installed" }
}

export function removeSkillFrom(
  filePath: string,
  force = false,
): { path: string; status: "removed" | "missing" | "unmanaged" } {
  if (!existsSync(filePath)) return { path: filePath, status: "missing" }
  const content = readFileSync(filePath, "utf8")
  if (!force && !content.includes(SKILL_MARKER)) {
    return { path: filePath, status: "unmanaged" }
  }
  rmSync(dirname(filePath), { recursive: true, force: true })
  return { path: filePath, status: "removed" }
}
