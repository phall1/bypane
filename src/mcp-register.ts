import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export type McpTargetId = "claude" | "codex" | "agy" | "opencode" | "cursor"

export interface McpTarget {
  id: McpTargetId
  label: string
  configPath: string
  detected: boolean
  installed: boolean
}

export interface McpCommandSpec {
  command: string
  args: string[]
  shell: string
  viaNpx: boolean
}

export interface McpInstallResult {
  id: McpTargetId
  path: string
  status: "installed" | "updated" | "failed"
  via: string
  error?: string
}

export interface McpRemoveResult {
  id: McpTargetId
  path: string
  status: "removed" | "missing" | "failed"
  via: string
  error?: string
}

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
    // Fall through to empty object if malformed.
  }
  return {}
}

function writeJsonAtomic(filePath: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const existed = existsSync(filePath)
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    ...(existed ? {} : { mode: 0o600 }),
  })
}

function hasJsonServer(filePath: string, containerKey: "mcpServers" | "mcp"): boolean {
  const doc = readJsonSafe(filePath)
  const bag = doc[containerKey]
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return false
  return "bypane" in (bag as Record<string, unknown>)
}

function hasCodexServer(tomlPath: string): boolean {
  if (!existsSync(tomlPath)) return false
  try {
    const raw = readFileSync(tomlPath, "utf8")
    return /^\[mcp_servers\.bypane\]\s*$/m.test(raw)
  } catch {
    return false
  }
}

function stripTomlSection(raw: string, headerName: string): { next: string; removed: boolean } {
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  let removed = false
  const exactPrefix = `[${headerName}]`
  const subPrefix = `[${headerName}.`

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      if (trimmed === exactPrefix || trimmed.startsWith(subPrefix)) {
        skipping = true
        removed = true
        continue
      }
      skipping = false
    }
    if (!skipping) out.push(line)
  }
  return { next: out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd(), removed }
}

function upsertCodexToml(tomlPath: string, spec: McpCommandSpec): void {
  mkdirSync(dirname(tomlPath), { recursive: true })
  const existed = existsSync(tomlPath)
  const raw = existed ? readFileSync(tomlPath, "utf8") : ""
  const { next } = stripTomlSection(raw, "mcp_servers.bypane")
  const argsToml = `[${spec.args.map((a) => JSON.stringify(a)).join(", ")}]`
  const block = `[mcp_servers.bypane]\ncommand = ${JSON.stringify(spec.command)}\nargs = ${argsToml}\n`
  const combined = next ? `${next}\n\n${block}` : block
  writeFileSync(tomlPath, combined, {
    encoding: "utf8",
    ...(existed ? {} : { mode: 0o600 }),
  })
}

export function discoverMcpTargets(overrideHome?: string): McpTarget[] {
  const home = homeDir(overrideHome)
  const checkBin = !overrideHome

  const claudePath = join(home, ".claude.json")
  const codexPath = join(home, ".codex", "config.toml")
  const agyPath = join(home, ".gemini", "config", "mcp_config.json")
  const opencodePath = join(home, ".config", "opencode", "opencode.json")
  const cursorPath = join(home, ".cursor", "mcp.json")

  return [
    {
      id: "claude",
      label: "Claude Code (~/.claude.json)",
      configPath: claudePath,
      detected:
        existsSync(join(home, ".claude")) ||
        existsSync(claudePath) ||
        (checkBin && hasBinary("claude")),
      installed: hasJsonServer(claudePath, "mcpServers"),
    },
    {
      id: "codex",
      label: "Codex (~/.codex/config.toml)",
      configPath: codexPath,
      detected:
        existsSync(join(home, ".codex")) ||
        existsSync(codexPath) ||
        (checkBin && hasBinary("codex")),
      installed: hasCodexServer(codexPath),
    },
    {
      id: "agy",
      label: "Antigravity (~/.gemini/config/mcp_config.json)",
      configPath: agyPath,
      detected:
        existsSync(join(home, ".gemini")) ||
        existsSync(agyPath) ||
        (checkBin && hasBinary("agy")),
      installed: hasJsonServer(agyPath, "mcpServers"),
    },
    {
      id: "opencode",
      label: "OpenCode (~/.config/opencode/opencode.json)",
      configPath: opencodePath,
      detected:
        existsSync(join(home, ".config", "opencode")) ||
        existsSync(join(home, ".opencode")) ||
        existsSync(opencodePath) ||
        (checkBin && hasBinary("opencode")),
      installed: hasJsonServer(opencodePath, "mcp"),
    },
    {
      id: "cursor",
      label: "Cursor (~/.cursor/mcp.json)",
      configPath: cursorPath,
      detected: existsSync(join(home, ".cursor")) || existsSync(cursorPath),
      installed: hasJsonServer(cursorPath, "mcpServers"),
    },
  ]
}

export function installMcpTarget(
  target: McpTarget,
  spec: McpCommandSpec,
  overrideHome?: string,
): McpInstallResult {
  const status: "installed" | "updated" = target.installed ? "updated" : "installed"
  const allowCli = !overrideHome

  try {
    if (target.id === "claude") {
      if (allowCli && hasBinary("claude")) {
        try {
          execFileSync("claude", ["mcp", "remove", "-s", "user", "bypane"], {
            stdio: "ignore",
            timeout: 8000,
          })
        } catch {
          // Not previously registered.
        }
        execFileSync(
          "claude",
          ["mcp", "add", "-s", "user", "bypane", "--", spec.command, ...spec.args],
          { stdio: ["ignore", "pipe", "pipe"], timeout: 8000 },
        )
        return { id: target.id, path: target.configPath, status, via: "claude mcp add -s user" }
      }
      const doc = readJsonSafe(target.configPath)
      const servers =
        doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)
          ? { ...(doc.mcpServers as Record<string, unknown>) }
          : {}
      servers.bypane = { type: "stdio", command: spec.command, args: spec.args, env: {} }
      writeJsonAtomic(target.configPath, { ...doc, mcpServers: servers })
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    if (target.id === "codex") {
      if (allowCli && hasBinary("codex")) {
        try {
          execFileSync("codex", ["mcp", "remove", "bypane"], { stdio: "ignore", timeout: 8000 })
        } catch {
          // Not previously registered.
        }
        execFileSync("codex", ["mcp", "add", "bypane", "--", spec.command, ...spec.args], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        })
        return { id: target.id, path: target.configPath, status, via: "codex mcp add" }
      }
      upsertCodexToml(target.configPath, spec)
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    if (target.id === "agy") {
      if (allowCli && hasBinary("agy")) {
        execFileSync("agy", ["mcp", "add", "bypane", "--", spec.command, ...spec.args], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        })
        return { id: target.id, path: target.configPath, status, via: "agy mcp add" }
      }
      const doc = readJsonSafe(target.configPath)
      const servers =
        doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)
          ? { ...(doc.mcpServers as Record<string, unknown>) }
          : {}
      servers.bypane = { command: spec.command, args: spec.args, disabled: false }
      writeJsonAtomic(target.configPath, { ...doc, mcpServers: servers })
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    if (target.id === "opencode") {
      const doc = readJsonSafe(target.configPath)
      const mcp =
        doc.mcp && typeof doc.mcp === "object" && !Array.isArray(doc.mcp)
          ? { ...(doc.mcp as Record<string, unknown>) }
          : {}
      mcp.bypane = {
        type: "local",
        command: [spec.command, ...spec.args],
        enabled: true,
      }
      writeJsonAtomic(target.configPath, { ...doc, mcp })
      return { id: target.id, path: target.configPath, status, via: target.configPath }
    }

    // Cursor (~/.cursor/mcp.json)
    const doc = readJsonSafe(target.configPath)
    const servers =
      doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)
        ? { ...(doc.mcpServers as Record<string, unknown>) }
        : {}
    servers.bypane = { command: spec.command, args: spec.args }
    writeJsonAtomic(target.configPath, { ...doc, mcpServers: servers })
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

export function removeMcpTarget(target: McpTarget, overrideHome?: string): McpRemoveResult {
  if (!target.installed) {
    return { id: target.id, path: target.configPath, status: "missing", via: target.id }
  }
  const allowCli = !overrideHome

  try {
    if (target.id === "claude") {
      if (allowCli && hasBinary("claude")) {
        execFileSync("claude", ["mcp", "remove", "-s", "user", "bypane"], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        })
        return { id: target.id, path: target.configPath, status: "removed", via: "claude mcp remove" }
      }
      const doc = readJsonSafe(target.configPath)
      if (doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)) {
        delete (doc.mcpServers as Record<string, unknown>).bypane
        writeJsonAtomic(target.configPath, doc)
      }
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }

    if (target.id === "codex") {
      if (allowCli && hasBinary("codex")) {
        execFileSync("codex", ["mcp", "remove", "bypane"], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        })
        return { id: target.id, path: target.configPath, status: "removed", via: "codex mcp remove" }
      }
      const raw = readFileSync(target.configPath, "utf8")
      const { next } = stripTomlSection(raw, "mcp_servers.bypane")
      writeFileSync(target.configPath, next ? `${next}\n` : "", "utf8")
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }

    if (target.id === "agy") {
      if (allowCli && hasBinary("agy")) {
        execFileSync("agy", ["mcp", "remove", "bypane"], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        })
        return { id: target.id, path: target.configPath, status: "removed", via: "agy mcp remove" }
      }
      const doc = readJsonSafe(target.configPath)
      if (doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)) {
        delete (doc.mcpServers as Record<string, unknown>).bypane
        writeJsonAtomic(target.configPath, doc)
      }
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }

    if (target.id === "opencode") {
      const doc = readJsonSafe(target.configPath)
      if (doc.mcp && typeof doc.mcp === "object" && !Array.isArray(doc.mcp)) {
        delete (doc.mcp as Record<string, unknown>).bypane
        writeJsonAtomic(target.configPath, doc)
      }
      return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
    }

    const doc = readJsonSafe(target.configPath)
    if (doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)) {
      delete (doc.mcpServers as Record<string, unknown>).bypane
      writeJsonAtomic(target.configPath, doc)
    }
    return { id: target.id, path: target.configPath, status: "removed", via: target.configPath }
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
