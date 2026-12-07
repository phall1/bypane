import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { loadConfig } from "./config.ts"
import type { SurfaceOrigin } from "./types.ts"

export interface RexIdentity {
  sessionId?: string
  windowId?: string
  blockId?: string
}

export interface HerdrIdentity {
  workspaceId?: string
  tabId?: string
  paneId?: string
}

let cachedRex: RexIdentity | null | undefined

export function detectHerdrIdentity(): HerdrIdentity | null {
  if (process.env.HERDR_ENV !== "1" && !process.env.HERDR_PANE_ID) {
    return null
  }
  const workspaceId = process.env.HERDR_WORKSPACE_ID || undefined
  const tabId = process.env.HERDR_TAB_ID || undefined
  const paneId = process.env.HERDR_PANE_ID || undefined
  if (paneId || tabId) {
    return { workspaceId, tabId, paneId }
  }
  try {
    const out = execFileSync("herdr", ["pane", "current", "--current"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    })
    const parsed = JSON.parse(out) as {
      result?: { pane?: { workspace_id?: string; tab_id?: string; pane_id?: string } }
    }
    const p = parsed.result?.pane
    if (p?.pane_id || p?.tab_id) {
      return { workspaceId: p.workspace_id, tabId: p.tab_id, paneId: p.pane_id }
    }
  } catch {
    // Ignore if herdr server is unreachable.
  }
  return null
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

export function detectRexIdentity(): RexIdentity | null {
  if (cachedRex !== undefined) return cachedRex
  if (!process.env.REX_BLOCK && !process.env.REX_SERVER) {
    cachedRex = null
    return null
  }
  try {
    const out = execFileSync("rex", ["whoami", "--json"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    })
    const parsed = JSON.parse(out) as {
      session_id?: string
      window_id?: string
      block_id?: string
    }
    cachedRex = {
      sessionId: parsed.session_id,
      windowId: parsed.window_id,
      blockId: parsed.block_id ?? process.env.REX_BLOCK,
    }
    return cachedRex
  } catch {
    cachedRex = process.env.REX_BLOCK ? { blockId: process.env.REX_BLOCK } : null
    return cachedRex
  }
}

export function detectTmuxWindow(): { windowId: string; paneId: string } | null {
  if (!process.env.TMUX) return null
  try {
    const out = execFileSync(
      "tmux",
      ["display-message", "-p", "#{session_id}:#{window_id}|#{pane_id}"],
      {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim()
    const [win, pane] = out.split("|")
    if (win) {
      return { windowId: win, paneId: pane || process.env.TMUX_PANE || "" }
    }
  } catch {
    // Fallback to TMUX_PANE below.
  }
  if (process.env.TMUX_PANE) {
    return { windowId: process.env.TMUX_PANE, paneId: process.env.TMUX_PANE }
  }
  return null
}

function sanitizeKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 72)
}

/**
 * Resolves the workspace session key in priority order:
 * 1. explicit `--session` or `BYPANE_SESSION`
 * 2. current Herdr tab (`HERDR_TAB_ID` / `HERDR_PANE_ID`)
 * 3. current Rex window (`rex whoami --json` -> `window_id`)
 * 4. current tmux window (`session_id:window_id`)
 * 5. stable short hash of `$PWD`
 */
export function resolveSessionKey(explicit?: string): string {
  const chosen = explicit || process.env.BYPANE_SESSION
  if (chosen) return sanitizeKey(chosen)

  const herdr = detectHerdrIdentity()
  if (herdr?.tabId) return `herdr-${sanitizeKey(herdr.tabId)}`
  if (herdr?.paneId) return `herdr-${sanitizeKey(herdr.paneId)}`

  const rex = detectRexIdentity()
  if (rex?.windowId) return `rex-${sanitizeKey(rex.windowId)}`
  if (rex?.blockId) return `rex-${sanitizeKey(rex.blockId)}`

  const tmux = detectTmuxWindow()
  if (tmux?.windowId) return `tmux-${sanitizeKey(tmux.windowId)}`

  const cwdHash = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12)
  return `cwd-${cwdHash}`
}

export function detectCallerOrigin(label?: string): SurfaceOrigin {
  const herdr = detectHerdrIdentity()
  if (herdr?.paneId) {
    return {
      mux: "herdr",
      paneId: herdr.paneId,
      label,
      cwd: process.cwd(),
    }
  }
  const rex = detectRexIdentity()
  if (rex?.blockId) {
    return {
      mux: "rex",
      paneId: rex.blockId,
      label,
      cwd: process.cwd(),
    }
  }
  const tmux = detectTmuxWindow()
  if (tmux?.paneId) {
    return {
      mux: "tmux",
      paneId: tmux.paneId,
      label,
      cwd: process.cwd(),
    }
  }
  return {
    mux: "standalone",
    label,
    cwd: process.cwd(),
  }
}

/**
 * Resolves the argv needed to spawn another instance of this same `bypane` program,
 * working both under `node src/cli.ts` and as a `scriptc`-compiled native binary.
 */
function selfLaunchArgs(session: string): { cmd: string; args: string[] } {
  const selfUrl = import.meta.url
  const isTs = selfUrl.endsWith(".ts")
  const isJs = selfUrl.endsWith(".js") || selfUrl.endsWith(".mjs")
  if (isTs || isJs) {
    const cliPath = fileURLToPath(new URL(isTs ? "./cli.ts" : "./cli.js", selfUrl))
    return { cmd: process.execPath, args: [cliPath, "--session", session] }
  }
  return { cmd: process.execPath, args: ["--session", session] }
}

export function canAutoDock(): boolean {
  return Boolean(
    process.env.HERDR_ENV === "1" ||
      process.env.HERDR_PANE_ID ||
      process.env.REX_BLOCK ||
      process.env.REX_SERVER ||
      process.env.TMUX,
  )
}

/**
 * Auto-splits a companion pane in Herdr, Rex, or tmux without stealing focus from the agent pane.
 */
export function autoDockPane(
  session: string,
): { ok: boolean; via?: "herdr" | "rex" | "tmux"; error?: string } {
  const cfg = loadConfig()
  const launch = selfLaunchArgs(session)

  if (process.env.HERDR_ENV === "1" || process.env.HERDR_PANE_ID) {
    try {
      const direction = cfg.splitDirection === "below" || cfg.splitDirection === "above" ? "down" : "right"
      // Herdr `--ratio` sizes the existing pane; convert bypane's splitRatio (companion %) to the caller's share.
      const callerRatio = Math.max(0.15, Math.min(0.85, (100 - cfg.splitRatio) / 100))
      const targetFlags = process.env.HERDR_PANE_ID
        ? ["--pane", process.env.HERDR_PANE_ID]
        : ["--current"]
      const splitOut = execFileSync(
        "herdr",
        [
          "pane",
          "split",
          ...targetFlags,
          "--direction",
          direction,
          "--ratio",
          callerRatio.toFixed(2),
          "--cwd",
          process.cwd(),
          "--env",
          `BYPANE_SESSION=${session}`,
          "--no-focus",
        ],
        {
          encoding: "utf8",
          timeout: 4000,
          stdio: ["ignore", "pipe", "pipe"],
        },
      )
      const parsed = JSON.parse(splitOut) as {
        result?: { pane?: { pane_id?: string } }
      }
      const newPaneId = parsed.result?.pane?.pane_id
      if (!newPaneId) {
        return { ok: false, error: "herdr pane split did not return a pane_id" }
      }
      try {
        execFileSync("herdr", ["pane", "rename", newPaneId, "bypane"], {
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"],
        })
      } catch {
        // Rename is best-effort.
      }
      const execCmd = `exec ${shellQuote(launch.cmd)} ${launch.args.map(shellQuote).join(" ")}`
      execFileSync("herdr", ["pane", "run", newPaneId, execCmd], {
        encoding: "utf8",
        timeout: 4000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "herdr" }
    } catch (err) {
      return { ok: false, error: `herdr pane split failed: ${(err as Error).message}` }
    }
  }

  if (process.env.REX_BLOCK || process.env.REX_SERVER) {
    try {
      const rexArgs = [
        "split",
        `--split=${cfg.splitDirection}`,
        `--ratio=${cfg.splitRatio}`,
        "--focus=false",
        "--label=bypane",
        "--shell=none",
      ]
      if (process.env.REX_BLOCK) {
        rexArgs.push("-b", process.env.REX_BLOCK)
      }
      rexArgs.push("--", launch.cmd, ...launch.args)
      execFileSync("rex", rexArgs, {
        encoding: "utf8",
        timeout: 4000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "rex" }
    } catch (err) {
      return { ok: false, error: `rex split failed: ${(err as Error).message}` }
    }
  }

  if (process.env.TMUX) {
    try {
      const dirFlag = cfg.splitDirection === "below" || cfg.splitDirection === "above" ? "-v" : "-h"
      const beforeFlag = cfg.splitDirection === "left" || cfg.splitDirection === "above" ? ["-b"] : []
      const cmdArgs = [
        "split-window",
        dirFlag,
        ...beforeFlag,
        "-d",
        "-p",
        String(cfg.splitRatio),
        launch.cmd,
        ...launch.args,
      ]
      execFileSync("tmux", cmdArgs, {
        encoding: "utf8",
        timeout: 4000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "tmux" }
    } catch (err) {
      return { ok: false, error: `tmux split-window failed: ${(err as Error).message}` }
    }
  }

  return { ok: false, error: "Not inside Herdr, Rex, or tmux; start `bypane` in another split." }
}

/**
 * Opens a file or URL on the user's machine (`rex open` on remote Rex hosts, `open`/`xdg-open` locally).
 */
export function openExternally(target: string): { ok: boolean; via: string; error?: string } {
  if (process.env.REX_BLOCK || process.env.REX_SERVER) {
    try {
      const child = spawn("rex", ["open", target], {
        detached: true,
        stdio: "ignore",
      })
      child.unref()
      return { ok: true, via: "rex open" }
    } catch (err) {
      return { ok: false, via: "rex open", error: (err as Error).message }
    }
  }

  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open"
  const args = process.platform === "win32" ? ["/c", "start", "", target] : [target]
  try {
    const child = spawn(opener, args, {
      detached: true,
      stdio: "ignore",
    })
    child.unref()
    return { ok: true, via: opener }
  } catch (err) {
    return { ok: false, via: opener, error: (err as Error).message }
  }
}

/**
 * Sends feedback text back to the originating pane (without pressing Enter so the user stays in control).
 */
export function sendToOriginPane(
  origin: SurfaceOrigin | undefined,
  text: string,
): { ok: boolean; via: string; error?: string } {
  const mux = origin?.mux
  const paneId = origin?.paneId
  // End with a blank line so consecutive push-backs never glue onto the previous line in chat composers.
  const payload = text.endsWith("\n") ? text : `${text}\n\n`

  if (mux === "herdr" && paneId) {
    try {
      // Normalize CRLF -> LF so we never send raw CR (Enter) into raw-mode agent composers.
      const herdrPayload = payload.replace(/\r\n/g, "\n")
      execFileSync("herdr", ["pane", "send-text", paneId, herdrPayload], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: `herdr send (${paneId})` }
    } catch (err) {
      return { ok: false, via: "herdr send", error: (err as Error).message }
    }
  }

  if (mux === "rex" && paneId) {
    try {
      execFileSync("rex", ["send", "-b", paneId, payload], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: `rex send (${paneId.slice(0, 14)}…)` }
    } catch (err) {
      return { ok: false, via: "rex send", error: (err as Error).message }
    }
  }

  if (mux === "tmux" && paneId) {
    try {
      execFileSync("tmux", ["send-keys", "-t", paneId, "-l", payload], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: `tmux send-keys (${paneId})` }
    } catch (err) {
      return { ok: false, via: "tmux send-keys", error: (err as Error).message }
    }
  }

  return { ok: false, via: "clipboard", error: "No originating mux pane" }
}

/**
 * Jumps focus back to the originating Herdr/Rex/tmux pane.
 */
export function focusOriginPane(
  origin: SurfaceOrigin | undefined,
): { ok: boolean; via: string; error?: string } {
  if (origin?.mux === "herdr" && origin.paneId) {
    try {
      execFileSync("herdr", ["agent", "focus", origin.paneId], {
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "herdr agent focus" }
    } catch {
      // Originating pane may be a plain shell (not a recognized agent); locate via directional neighbor.
    }
    const selfFlags = process.env.HERDR_PANE_ID
      ? ["--pane", process.env.HERDR_PANE_ID]
      : ["--current"]
    for (const dir of ["left", "up", "right", "down"] as const) {
      try {
        const out = execFileSync(
          "herdr",
          ["pane", "neighbor", ...selfFlags, "--direction", dir],
          {
            encoding: "utf8",
            timeout: 1500,
            stdio: ["ignore", "pipe", "ignore"],
          },
        )
        const parsed = JSON.parse(out) as {
          result?: { neighbor?: { neighbor_pane_id?: string | null } }
        }
        if (parsed.result?.neighbor?.neighbor_pane_id === origin.paneId) {
          execFileSync("herdr", ["pane", "focus", ...selfFlags, "--direction", dir], {
            encoding: "utf8",
            timeout: 2000,
            stdio: ["ignore", "pipe", "pipe"],
          })
          return { ok: true, via: `herdr pane focus (${dir})` }
        }
      } catch {
        // Continue checking remaining directions.
      }
    }
    return { ok: false, via: "herdr focus", error: `Could not locate pane ${origin.paneId}` }
  }
  if (origin?.mux === "rex" && origin.paneId) {
    try {
      execFileSync("rex", ["focus", origin.paneId], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "rex focus" }
    } catch (err) {
      return { ok: false, via: "rex focus", error: (err as Error).message }
    }
  }
  if (origin?.mux === "tmux" && origin.paneId) {
    try {
      execFileSync("tmux", ["select-pane", "-t", origin.paneId], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      return { ok: true, via: "tmux select-pane" }
    } catch (err) {
      return { ok: false, via: "tmux select-pane", error: (err as Error).message }
    }
  }
  return { ok: false, via: "none", error: "No originating pane recorded" }
}
