/**
 * Safe, zero-eval, scriptc-compatible expression and template evaluator
 * for reactive declarative `ui` surfaces in bypane.
 */

export type ExprScope = Record<string, unknown>

type TokenKind =
  | "num"
  | "str"
  | "ident"
  | "op"
  | "lparen"
  | "rparen"
  | "comma"
  | "dot"
  | "qmark"
  | "colon"
  | "eof"

interface Token {
  kind: TokenKind
  text: string
  num?: number
}

const TWO_CHAR_OPS = new Set(["==", "!=", "<=", ">=", "&&", "||"])
const ONE_CHAR_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "!"])

function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const n = src.length

  while (i < n) {
    const ch = src[i]!
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++
      continue
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < n && src[i + 1]! >= "0" && src[i + 1]! <= "9")) {
      const start = i
      let seenDot = false
      while (i < n) {
        const c = src[i]!
        if (c >= "0" && c <= "9") {
          i++
        } else if (c === "." && !seenDot) {
          seenDot = true
          i++
        } else {
          break
        }
      }
      const text = src.slice(start, i)
      tokens.push({ kind: "num", text, num: Number(text) })
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let out = ""
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const next = src[i + 1]!
          out += next === "n" ? "\n" : next === "t" ? "\t" : next
          i += 2
        } else {
          out += src[i]!
          i++
        }
      }
      if (i < n && src[i] === quote) i++
      tokens.push({ kind: "str", text: out })
      continue
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      const start = i
      while (i < n) {
        const c = src[i]!
        if (
          (c >= "a" && c <= "z") ||
          (c >= "A" && c <= "Z") ||
          (c >= "0" && c <= "9") ||
          c === "_" ||
          c === "$"
        ) {
          i++
        } else {
          break
        }
      }
      tokens.push({ kind: "ident", text: src.slice(start, i) })
      continue
    }
    if (i + 1 < n && TWO_CHAR_OPS.has(src.slice(i, i + 2))) {
      tokens.push({ kind: "op", text: src.slice(i, i + 2) })
      i += 2
      continue
    }
    if (ONE_CHAR_OPS.has(ch)) {
      tokens.push({ kind: "op", text: ch })
      i++
      continue
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", text: ch })
      i++
      continue
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", text: ch })
      i++
      continue
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", text: ch })
      i++
      continue
    }
    if (ch === ".") {
      tokens.push({ kind: "dot", text: ch })
      i++
      continue
    }
    if (ch === "?") {
      tokens.push({ kind: "qmark", text: ch })
      i++
      continue
    }
    if (ch === ":") {
      tokens.push({ kind: "colon", text: ch })
      i++
      continue
    }
    i++
  }

  tokens.push({ kind: "eof", text: "" })
  return tokens
}

function toNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0
  if (typeof v === "boolean") return v ? 1 : 0
  if (typeof v === "string") {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

function callBuiltin(name: string, args: unknown[]): unknown {
  switch (name) {
    case "min":
      return args.length ? Math.min(...args.map(toNum)) : 0
    case "max":
      return args.length ? Math.max(...args.map(toNum)) : 0
    case "clamp": {
      const v = toNum(args[0])
      const lo = toNum(args[1])
      const hi = toNum(args[2])
      return Math.max(lo, Math.min(hi, v))
    }
    case "round": {
      const v = toNum(args[0])
      const digits = args.length >= 2 ? Math.max(0, Math.min(6, Math.trunc(toNum(args[1])))) : 0
      if (digits === 0) return Math.round(v)
      const factor = Math.pow(10, digits)
      return Math.round(v * factor) / factor
    }
    case "floor":
      return Math.floor(toNum(args[0]))
    case "ceil":
      return Math.ceil(toNum(args[0]))
    case "abs":
      return Math.abs(toNum(args[0]))
    case "sqrt":
      return Math.sqrt(Math.max(0, toNum(args[0])))
    case "pow":
      return Math.pow(toNum(args[0]), toNum(args[1]))
    case "sin":
      return Math.sin(toNum(args[0]))
    case "cos":
      return Math.cos(toNum(args[0]))
    case "exp":
      return Math.exp(toNum(args[0]))
    case "log":
      return Math.log(Math.max(1e-9, toNum(args[0])))
    case "fixed": {
      const v = toNum(args[0])
      const d = args.length >= 2 ? Math.max(0, Math.min(6, Math.trunc(toNum(args[1])))) : 2
      return v.toFixed(d)
    }
    case "len": {
      const v = args[0]
      if (typeof v === "string" || Array.isArray(v)) return v.length
      return 0
    }
    case "upper":
      return String(args[0] ?? "").toUpperCase()
    case "lower":
      return String(args[0] ?? "").toLowerCase()
    case "if":
      return args[0] ? args[1] : args[2]
    default:
      return undefined
  }
}

class Parser {
  private readonly tokens: Token[]
  private readonly scope: ExprScope
  private pos = 0

  constructor(tokens: Token[], scope: ExprScope) {
    this.tokens = tokens
    this.scope = scope
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: "eof", text: "" }
  }

  private next(): Token {
    const t = this.peek()
    if (this.pos < this.tokens.length - 1) this.pos++
    return t
  }

  private matchOp(op: string): boolean {
    const t = this.peek()
    if (t.kind === "op" && t.text === op) {
      this.next()
      return true
    }
    return false
  }

  parse(): unknown {
    return this.parseTernary()
  }

  private parseTernary(): unknown {
    const cond = this.parseOr()
    if (this.peek().kind === "qmark") {
      this.next()
      const whenTrue = this.parseTernary()
      if (this.peek().kind === "colon") this.next()
      const whenFalse = this.parseTernary()
      return cond ? whenTrue : whenFalse
    }
    return cond
  }

  private parseOr(): unknown {
    let left = this.parseAnd()
    while (this.matchOp("||")) {
      const right = this.parseAnd()
      left = left || right
    }
    return left
  }

  private parseAnd(): unknown {
    let left = this.parseEquality()
    while (this.matchOp("&&")) {
      const right = this.parseEquality()
      left = left && right
    }
    return left
  }

  private parseEquality(): unknown {
    let left = this.parseComparison()
    while (true) {
      if (this.matchOp("==")) {
        const right = this.parseComparison()
        left = left === right
      } else if (this.matchOp("!=")) {
        const right = this.parseComparison()
        left = left !== right
      } else {
        break
      }
    }
    return left
  }

  private parseComparison(): unknown {
    let left = this.parseAdditive()
    while (true) {
      if (this.matchOp("<")) left = toNum(left) < toNum(this.parseAdditive())
      else if (this.matchOp("<=")) left = toNum(left) <= toNum(this.parseAdditive())
      else if (this.matchOp(">")) left = toNum(left) > toNum(this.parseAdditive())
      else if (this.matchOp(">=")) left = toNum(left) >= toNum(this.parseAdditive())
      else break
    }
    return left
  }

  private parseAdditive(): unknown {
    let left = this.parseMultiplicative()
    while (true) {
      if (this.matchOp("+")) {
        const right = this.parseMultiplicative()
        if (typeof left === "string" || typeof right === "string") {
          left = `${formatExprValue(left)}${formatExprValue(right)}`
        } else {
          left = toNum(left) + toNum(right)
        }
      } else if (this.matchOp("-")) {
        left = toNum(left) - toNum(this.parseMultiplicative())
      } else {
        break
      }
    }
    return left
  }

  private parseMultiplicative(): unknown {
    let left = this.parseUnary()
    while (true) {
      if (this.matchOp("*")) {
        left = toNum(left) * toNum(this.parseUnary())
      } else if (this.matchOp("/")) {
        const denom = toNum(this.parseUnary())
        left = denom === 0 ? 0 : toNum(left) / denom
      } else if (this.matchOp("%")) {
        const denom = toNum(this.parseUnary())
        left = denom === 0 ? 0 : toNum(left) % denom
      } else {
        break
      }
    }
    return left
  }

  private parseUnary(): unknown {
    if (this.matchOp("!")) return !this.parseUnary()
    if (this.matchOp("-")) return -toNum(this.parseUnary())
    if (this.matchOp("+")) return toNum(this.parseUnary())
    return this.parsePrimary()
  }

  private parsePrimary(): unknown {
    const t = this.peek()
    if (t.kind === "num") {
      this.next()
      return t.num ?? 0
    }
    if (t.kind === "str") {
      this.next()
      return t.text
    }
    if (t.kind === "lparen") {
      this.next()
      const val = this.parseTernary()
      if (this.peek().kind === "rparen") this.next()
      return val
    }
    if (t.kind === "ident") {
      this.next()
      const name = t.text
      if (this.peek().kind === "lparen") {
        this.next()
        const args: unknown[] = []
        if (this.peek().kind !== "rparen") {
          while (true) {
            args.push(this.parseTernary())
            if (this.peek().kind === "comma") {
              this.next()
            } else {
              break
            }
          }
        }
        if (this.peek().kind === "rparen") this.next()
        return callBuiltin(name, args)
      }
      let cur: unknown
      if (name === "true") cur = true
      else if (name === "false") cur = false
      else if (name === "null") cur = null
      else if (name === "state") cur = this.scope
      else cur = this.scope[name]

      while (this.peek().kind === "dot") {
        this.next()
        const prop = this.next()
        if (prop.kind !== "ident") break
        if (cur === null || cur === undefined) {
          cur = undefined
        } else if ((typeof cur === "string" || Array.isArray(cur)) && prop.text === "length") {
          cur = cur.length
        } else if (typeof cur === "object") {
          cur = (cur as Record<string, unknown>)[prop.text]
        } else {
          cur = undefined
        }
      }
      return cur
    }
    return undefined
  }
}

export function formatExprValue(v: unknown): string {
  if (v === undefined || v === null) return ""
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "0"
    if (Number.isInteger(v)) return String(v)
    return String(Math.round(v * 1000) / 1000)
  }
  if (typeof v === "boolean") return v ? "true" : "false"
  if (Array.isArray(v)) return v.map(formatExprValue).join(", ")
  return String(v)
}

export function evalExpr(expr: string, scope: ExprScope): unknown {
  const trimmed = expr.trim()
  if (!trimmed) return ""
  const parser = new Parser(tokenize(trimmed), scope)
  return parser.parse()
}

const TEMPLATE_RE = /\{\{([\s\S]*?)\}\}/g

export function interpolateText(template: string, scope: ExprScope): string {
  if (!template.includes("{{")) return template
  return template.replace(TEMPLATE_RE, (_m, inner: string) => {
    const val = evalExpr(inner, scope)
    return formatExprValue(val)
  })
}

export function evalNumber(
  input: number | string | undefined,
  scope: ExprScope,
  fallback = 0,
): number {
  if (typeof input === "number") return Number.isFinite(input) ? input : fallback
  if (typeof input !== "string") return fallback
  const trimmed = input.trim()
  if (!trimmed) return fallback
  const unwrapped =
    trimmed.startsWith("{{") && trimmed.endsWith("}}")
      ? trimmed.slice(2, -2).trim()
      : trimmed
  const val = evalExpr(unwrapped, scope)
  const num = typeof val === "number" ? val : Number(val)
  return Number.isFinite(num) ? num : fallback
}

export interface SeriesFormula {
  points: number
  expr: string
}

export type SeriesValuesSpec = (number | string)[] | SeriesFormula

export function evalSeriesValues(spec: SeriesValuesSpec, scope: ExprScope): number[] {
  if (Array.isArray(spec)) {
    return spec.map((item) => evalNumber(item, scope, 0))
  }
  const points = Math.max(2, Math.min(240, Math.trunc(spec.points || 16)))
  const out: number[] = []
  for (let i = 0; i < points; i++) {
    const t = points > 1 ? i / (points - 1) : 0
    const val = evalNumber(spec.expr, { ...scope, i, t, n: points }, 0)
    out.push(val)
  }
  return out
}
