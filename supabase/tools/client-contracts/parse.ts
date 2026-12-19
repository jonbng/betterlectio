// Finds the backend calls in one client source file and the names they send.
//
// Pure (no I/O): extract.ts feeds it files from `git show <ref>:<path>` and a
// type lookup backed by `git grep`; the Deno test feeds it fixtures.
//
// What it recognises (literal names only; a computed name is skipped):
//   TS     .rpc('fn', {..}) · sendRpc('fn', {..}) · functions.invoke('fn', { body })
//          `/functions/v1/<fn>` · .from('t').select('..').eq('c') · .upsert({..})
//          message objects { table: 't', select, filters, data, method, filter }
//   Swift  .rpc("fn", params: X) · .functions.invoke("fn", options: .init(body: X))
//          "functions/v1/<fn>" · .from("t").select("..").eq("c", ..).upsert(X, onConflict:)
//   Kotlin postgrest.rpc("fn", X) / rpc(function = "fn", parameters = X)
//          functions.invoke("fn") { setBody(X) } · from("t").select(Columns.list(..)) { filter { eq("c", ..) } }
//
// X is resolved to its serialized key names: object/dictionary/map literals,
// Swift structs (CodingKeys first, else stored properties), Kotlin classes
// (@SerialName first, else the property name), through local variables and
// helper functions in the same file. Anything else is "unresolved" (null) and
// must be curated by hand in curated.json.

import {
  bracketPairs,
  innermost,
  isIdentChar,
  isInsideNonCode,
  type Lang,
  matchClose,
  skipNonCode,
  splitTopLevel,
  stringLiteral,
  stripComments,
  uniqSorted,
} from "./scan.ts"

export type Kind = "rpc" | "function" | "table"
export type TableOp = "select" | "insert" | "upsert" | "update" | "delete" | "subscribe"

export interface RawCall {
  kind: Kind
  name: string
  file: string
  /** rpc: argument names of this call · function: request fields · table: columns. null = unresolved. */
  names: string[] | null
  /** table only */
  ops?: TableOp[]
}

export interface TypeSource {
  file: string
  source: string
}

/** Finds the declaration of a type (struct/class) by name; the extractor backs it with git grep. */
export type TypeLookup = (typeName: string, fromFile: string) => TypeSource | null

export function langOf(path: string): Lang | null {
  if (/\.(ts|tsx|js|jsx|mjs)$/.test(path)) return "ts"
  if (path.endsWith(".swift")) return "swift"
  if (path.endsWith(".kt")) return "kotlin"
  return null
}

/** Cheap prefilter for `git grep -l`. */
export const CANDIDATE_PATTERN =
  String.raw`\.rpc\(|rpc\(\s*$|sendRpc\(|functions\.invoke|functions/v1/|rest/v1/rpc/|\.from\(|from\("|table:\s*['"]|postgrest\.rpc|postgrest\[`

interface Ctx {
  src: string
  lang: Lang
  file: string
  lookup: TypeLookup
  parens: Array<[number, number]>
  braces: Array<[number, number]>
}

export function extractCalls(src: string, file: string, lookup: TypeLookup = () => null): RawCall[] {
  const lang = langOf(file)
  if (!lang) return []
  const ctx: Ctx = {
    src,
    lang,
    file,
    lookup,
    parens: bracketPairs(src, lang, "("),
    braces: bracketPairs(src, lang, "{"),
  }
  const calls: RawCall[] = []
  calls.push(...findRpcCalls(ctx))
  calls.push(...findRestRpcCalls(ctx))
  calls.push(...findFunctionCalls(ctx))
  calls.push(...findTableCalls(ctx))
  if (lang === "ts") calls.push(...findMessageObjects(ctx))
  return calls
}

// ── helpers ─────────────────────────────────────────────────────────

function* matchesInCode(ctx: Ctx, re: RegExp): Generator<RegExpExecArray> {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")
  let m: RegExpExecArray | null
  while ((m = g.exec(ctx.src))) {
    if (isInsideNonCode(ctx.src, m.index, ctx.lang)) continue
    yield m
  }
}

/** Arguments of the call whose "(" is at `open`. */
function callArgs(ctx: Ctx, open: number): { args: string[]; end: number } {
  const close = matchClose(ctx.src, open, ctx.lang)
  return { args: splitTopLevel(ctx.src.slice(open + 1, close), ctx.lang), end: close }
}

/** Trailing lambda `{ ... }` right after a call (Kotlin/Swift). */
function trailingBlock(ctx: Ctx, after: number): { body: string; end: number } | null {
  let i = after + 1
  while (i < ctx.src.length && /[ \t]/.test(ctx.src[i])) i++
  if (ctx.src[i] !== "{") return null
  const close = matchClose(ctx.src, i, ctx.lang)
  return { body: ctx.src.slice(i + 1, close), end: close }
}

/** Splits `label: expr` (Swift, TS object entry) or `label = expr` (Kotlin named arg). */
function labelOf(arg: string, lang: Lang): { label: string | null; expr: string } {
  const re = lang === "kotlin" ? /^([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]*)$/ : /^([A-Za-z_]\w*)\s*:\s*([\s\S]*)$/
  const m = re.exec(arg.trim())
  return m ? { label: m[1], expr: m[2].trim() } : { label: null, expr: arg.trim() }
}

function namedArg(args: string[], label: string, lang: Lang): string | null {
  for (const a of args) {
    const l = labelOf(a, lang)
    if (l.label === label) return l.expr
  }
  return null
}

function positional(args: string[], lang: Lang): string[] {
  return args.filter((a) => labelOf(a, lang).label === null)
}

/** Keys of a TS object literal `{ a, b: 1, 'c': x }`. null when it spreads or computes keys. */
export function objectLiteralEntries(text: string, lang: Lang): Array<{ key: string; value: string }> | null {
  const t = text.trim()
  if (!t.startsWith("{")) return null
  const inner = t.slice(1, matchClose(t, 0, lang))
  const entries: Array<{ key: string; value: string }> = []
  for (const rawPart of splitTopLevel(inner, lang)) {
    const part = stripComments(rawPart, lang).trim()
    if (!part) continue
    if (part.startsWith("...")) return null
    let m = /^(?:(["'])([^"']+)\1|([A-Za-z_$][\w$]*))\s*:\s*([\s\S]*)$/.exec(part)
    if (m) {
      entries.push({ key: m[2] ?? m[3], value: m[4].trim() })
      continue
    }
    m = /^([A-Za-z_$][\w$]*)$/.exec(part)
    if (m) {
      entries.push({ key: m[1], value: m[1] })
      continue
    }
    m = /^([A-Za-z_$][\w$]*)\s*\(/.exec(part) // method shorthand
    if (m) {
      entries.push({ key: m[1], value: "" })
      continue
    }
    return null
  }
  return entries
}

// ── expression → serialized key names ──────────────────────────────

function resolveKeys(ctx: Ctx, expr: string, at: number, depth = 0): string[] | null {
  if (depth > 4) return null
  let e = expr.trim().replace(/^try\s+|^await\s+/, "").replace(/\s+as\s+\S+$/, "").replace(/!$/, "")
  if (!e) return null
  if (ctx.lang === "ts") return resolveTsKeys(ctx, e, at, depth)

  // Swift dictionary literal / Kotlin mapOf
  if (ctx.lang === "swift" && e.startsWith("[")) {
    const inner = e.slice(1, matchClose(e, 0, ctx.lang)).trim()
    if (inner === ":" || inner === "") return []
    const keys: string[] = []
    for (const part of splitTopLevel(inner, ctx.lang)) {
      const m = /^"([^"\\]+)"\s*:/.exec(part)
      if (!m) return null
      keys.push(m[1])
    }
    return keys
  }
  if (ctx.lang === "kotlin") {
    if (/^buildJsonObject\s*\{/.test(e)) return kotlinBuilderKeys(ctx, e, e.indexOf("{"), ["put", "putJsonObject", "putJsonArray"])
    // MultiPartFormDataContent(formData { append("studentId", …); append("file", bytes, …) })
    const form = /^(?:MultiPartFormDataContent\s*\(\s*)?formData\s*\{/.exec(e)
    if (form) return kotlinBuilderKeys(ctx, e, form.index + form[0].length - 1, ["append"])
    const mapOf = /^(?:mapOf|mutableMapOf|hashMapOf)\s*\(/.exec(e)
    if (mapOf) {
      const open = e.indexOf("(")
      const keys: string[] = []
      for (const part of splitTopLevel(e.slice(open + 1, matchClose(e, open, ctx.lang)), ctx.lang)) {
        const m = /^"([^"\\]+)"\s+to\b/.exec(part)
        if (!m) return null
        keys.push(m[1])
      }
      return keys
    }
    // json.encodeToString(Foo.serializer(), value) → value
    const enc = /\.encodeToString\s*\(/.exec(e)
    if (enc && enc.index < 40) {
      const open = e.indexOf("(", enc.index)
      const args = splitTopLevel(e.slice(open + 1, matchClose(e, open, ctx.lang)), ctx.lang)
      return resolveKeys(ctx, args[args.length - 1] ?? "", at, depth + 1)
    }
  }
  if (ctx.lang === "swift") {
    // JSONEncoder().encode(value)
    const enc = /\.encode\s*\(/.exec(e)
    if (enc && enc.index < 40) {
      const open = e.indexOf("(", enc.index)
      const args = splitTopLevel(e.slice(open + 1, matchClose(e, open, ctx.lang)), ctx.lang)
      return resolveKeys(ctx, args[0] ?? "", at, depth + 1)
    }
  }

  // Type(...) / Type.init(...)
  const ctor = /^([A-Z][A-Za-z0-9_]*)(?:\.init)?\s*\(/.exec(e)
  if (ctor) {
    const fields = typeFields(ctx, ctor[1])
    if (fields) return fields
    // Unknown type: fall back to the call's argument labels.
    const open = e.indexOf("(")
    const args = splitTopLevel(e.slice(open + 1, matchClose(e, open, ctx.lang)), ctx.lang)
    const labels = args.map((a) => labelOf(a, ctx.lang).label)
    return labels.every((l) => l !== null) ? (labels as string[]) : null
  }

  // helper(...) → fun helper(...) = Type(...) / func helper(...) -> Type
  const call = /^([a-z_][A-Za-z0-9_]*)\s*\(/.exec(e)
  if (call) {
    const def = findFunctionReturn(ctx, call[1])
    return def ? resolveKeys(ctx, def, at, depth + 1) : null
  }

  // identifier → its declaration before `at`
  const ident = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(e)
  if (ident) {
    const decl = findDeclaration(ctx, ident[1], at)
    if (!decl) return null
    if (decl.type) {
      const fields = typeFields(ctx, decl.type)
      if (fields) return fields
    }
    if (decl.expr) return resolveKeys(ctx, decl.expr, decl.at, depth + 1)
    return null
  }

  // something.map { Type(...) } and similar: the first constructor we can resolve
  for (const m of e.matchAll(/\b([A-Z][A-Za-z0-9_]*)\s*\(/g)) {
    const fields = typeFields(ctx, m[1])
    if (fields) return fields
  }
  return null
}

function resolveTsKeys(ctx: Ctx, e: string, at: number, depth: number): string[] | null {
  const literal = stringLiteral(e, ctx.lang)
  if (literal !== null) {
    // body: '{}' or another literal JSON object
    try {
      const parsed = JSON.parse(literal)
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : null
    } catch {
      return null
    }
  }
  if (e.startsWith("{")) {
    const entries = objectLiteralEntries(e, ctx.lang)
    return entries ? entries.map((x) => x.key) : null
  }
  const stringify = /^JSON\.stringify\s*\(/.exec(e)
  if (stringify) {
    const open = e.indexOf("(")
    const args = splitTopLevel(e.slice(open + 1, matchClose(e, open, ctx.lang)), ctx.lang)
    return resolveKeys(ctx, args[0] ?? "", at, depth + 1)
  }
  const ident = /^([A-Za-z_$][\w$]*)$/.exec(e)
  if (ident) {
    const decl = findDeclaration(ctx, ident[1], at)
    if (decl?.expr === "new FormData()") return formDataKeys(ctx, ident[1], decl.at)
    if (decl?.expr) return resolveKeys(ctx, decl.expr, decl.at, depth + 1)
  }
  return null
}

function formDataKeys(ctx: Ctx, name: string, from: number): string[] {
  const keys: string[] = []
  const re = new RegExp(String.raw`\b${name}\.(?:append|set)\(\s*(['"\`])([^'"\`]+)\1`, "g")
  re.lastIndex = from
  let m: RegExpExecArray | null
  while ((m = re.exec(ctx.src))) keys.push(m[2])
  return keys
}

/** Keys of a Kotlin builder block: `put("k", …)` / `append("k", …)` calls at its top level only. */
function kotlinBuilderKeys(ctx: Ctx, e: string, open: number, fns: string[]): string[] | null {
  const body = e.slice(open + 1, matchClose(e, open, ctx.lang))
  const head = new RegExp(String.raw`^(?:${fns.join("|")})\s*\(\s*"([^"\\]+)"`)
  const keys: string[] = []
  let depth = 0
  let i = 0
  while (i < body.length) {
    const skipped = skipNonCode(body, i, ctx.lang)
    if (skipped !== -1) {
      i = skipped
      continue
    }
    const c = body[i]
    if (c === "{" || c === "(" || c === "[") depth++
    else if (c === "}" || c === ")" || c === "]") depth--
    else if (depth === 0 && !isIdentChar(body[i - 1])) {
      const m = head.exec(body.slice(i))
      if (m) keys.push(m[1])
    }
    i++
  }
  return keys.length ? keys : null
}

interface Decl {
  type: string | null
  expr: string | null
  at: number
}

/** Nearest declaration of `name` before `at`: let/var/val/const, or a parameter `name: Type`. */
function findDeclaration(ctx: Ctx, name: string, at: number): Decl | null {
  const before = ctx.src.slice(0, at)
  const declRe = ctx.lang === "ts"
    ? new RegExp(String.raw`\b(?:const|let|var)\s+${name}\s*(?::\s*([A-Za-z_][\w.<>\[\]]*))?\s*=\s*`, "g")
    : new RegExp(String.raw`\b(?:let|var|val)\s+${name}\s*(?::\s*\[?([A-Z][A-Za-z0-9_]*)\]?[?!]?)?\s*=\s*`, "g")
  let best: Decl | null = null
  let m: RegExpExecArray | null
  while ((m = declRe.exec(before))) {
    const exprStart = m.index + m[0].length
    best = { type: m[1] && /^[A-Z]/.test(m[1]) ? m[1] : null, expr: readExpression(ctx, exprStart), at: exprStart }
  }
  if (best) return best
  if (ctx.lang !== "ts") {
    const paramRe = new RegExp(String.raw`[(,]\s*(?:_\s+)?${name}\s*:\s*\[?([A-Z][A-Za-z0-9_]*)\]?`, "g")
    let p: RegExpExecArray | null
    while ((p = paramRe.exec(before))) best = { type: p[1], expr: null, at: p.index }
  }
  return best
}

/** Reads one expression starting at `start`: up to a newline/semicolon at bracket depth 0. */
function readExpression(ctx: Ctx, start: number): string {
  let i = start
  const src = ctx.src
  while (i < src.length) {
    const c = src[i]
    if (c === "(" || c === "[" || c === "{") {
      i = matchClose(src, i, ctx.lang) + 1
      continue
    }
    if (c === '"' || c === "'" || c === "`") {
      // reuse matchClose-free skipping: find the closing quote on the same line
      const j = src.indexOf(c, i + 1)
      i = j === -1 ? src.length : j + 1
      continue
    }
    if (c === ";" || c === "\n") {
      // a newline continues the expression when the next line starts with `.` (chained call)
      if (c === "\n" && /^\s*[.?]/.test(src.slice(i + 1, i + 40))) {
        i++
        continue
      }
      break
    }
    i++
  }
  return src.slice(start, i).trim()
}

/** `fun owner(...) = Expr`, `fun owner(...): Type`, `func owner(...) -> Type`. */
function findFunctionReturn(ctx: Ctx, name: string): string | null {
  const re = ctx.lang === "kotlin"
    ? new RegExp(String.raw`\bfun\s+${name}\s*\(`)
    : new RegExp(String.raw`\bfunc\s+${name}\s*\(`)
  const m = re.exec(ctx.src)
  if (!m) return null
  const open = ctx.src.indexOf("(", m.index)
  const close = matchClose(ctx.src, open, ctx.lang)
  const rest = ctx.src.slice(close + 1, close + 300)
  const typed = ctx.lang === "kotlin" ? /^\s*:\s*([A-Z][A-Za-z0-9_]*)/.exec(rest) : /^\s*->\s*([A-Z][A-Za-z0-9_]*)/.exec(rest)
  if (typed) return `${typed[1]}()`
  const expr = /^\s*=\s*/.exec(rest)
  if (expr) return readExpression(ctx, close + 1 + expr[0].length)
  return null
}

// ── type declarations ───────────────────────────────────────────────

const typeCache = new WeakMap<TypeLookup, Map<string, string[] | null>>()

function typeFields(ctx: Ctx, typeName: string): string[] | null {
  let cache = typeCache.get(ctx.lookup)
  if (!cache) {
    cache = new Map()
    typeCache.set(ctx.lookup, cache)
  }
  const key = `${ctx.file}|${typeName}`
  if (cache.has(key)) return cache.get(key)!
  let fields = declaredFields(ctx.src, ctx.lang, typeName)
  if (!fields) {
    const found = ctx.lookup(typeName, ctx.file)
    if (found) fields = declaredFields(found.source, ctx.lang, typeName)
  }
  cache.set(key, fields)
  return fields
}

/** Serialized field names of a Swift struct/class or Kotlin class declared in `src`. */
export function declaredFields(src: string, lang: Lang, typeName: string): string[] | null {
  if (lang === "swift") {
    const m = new RegExp(String.raw`\b(?:struct|class)\s+${typeName}\b[^{]*\{`).exec(src)
    if (!m) return null
    const open = m.index + m[0].length - 1
    const body = src.slice(open + 1, matchClose(src, open, lang))
    const top = topLevelText(body, lang)
    const codingKeys = /\benum\s+CodingKeys\b[^{]*\{/.exec(body)
    if (codingKeys) {
      const ckOpen = codingKeys.index + codingKeys[0].length - 1
      const ckBody = body.slice(ckOpen + 1, matchClose(body, ckOpen, lang))
      const names: string[] = []
      for (const line of ckBody.matchAll(/\bcase\s+([^\n]+)/g)) {
        for (const part of splitTopLevel(line[1], lang)) {
          const raw = /^(\w+)\s*=\s*"([^"]+)"/.exec(part)
          if (raw) names.push(raw[2])
          else if (/^\w+$/.test(part)) names.push(part)
        }
      }
      return names
    }
    const names: string[] = []
    for (const line of top.split("\n")) {
      if (/\bstatic\b|\bfunc\b|\binit\b|\bcase\b/.test(line)) continue
      const p = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|fileprivate|internal|nonisolated|final|lazy)\s+)*(?:let|var)\s+(\w+)\s*(?::\s*[^={]+)?(=.*)?$/.exec(line)
      if (p && !line.trimEnd().endsWith("{")) names.push(p[1])
    }
    return names
  }
  if (lang === "kotlin") {
    const m = new RegExp(String.raw`\bclass\s+${typeName}\b\s*(?:<[^>]*>)?\s*(?:(?:private|internal|public)\s+)?(?:@\w+\s+)*(?:constructor\s*)?\(`).exec(src)
    if (!m) return null
    const open = m.index + m[0].length - 1
    const params = splitTopLevel(src.slice(open + 1, matchClose(src, open, lang)), lang)
    const names: string[] = []
    for (const p of params) {
      if (/@Transient\b/.test(p)) continue
      const prop = /\b(?:val|var)\s+(\w+)/.exec(p)
      if (!prop) continue
      const serial = /@SerialName\s*\(\s*"([^"]+)"\s*\)/.exec(p)
      names.push(serial ? serial[1] : prop[1])
    }
    return names
  }
  return null
}

/** Text of `body` with nested bracket contents blanked, so only top-level members remain. */
function topLevelText(body: string, lang: Lang): string {
  let out = ""
  let i = 0
  while (i < body.length) {
    const c = body[i]
    if (c === "{") {
      const close = matchClose(body, i, lang)
      out += "{}" + "\n".repeat((body.slice(i, close).match(/\n/g) ?? []).length)
      i = close + 1
      continue
    }
    out += c
    i++
  }
  return out
}

// ── RPC ─────────────────────────────────────────────────────────────

function findRpcCalls(ctx: Ctx): RawCall[] {
  const out: RawCall[] = []
  const re = ctx.lang === "ts" ? /(?:\.rpc|\bsendRpc)\s*\(/ : /\.rpc\s*\(/
  for (const m of matchesInCode(ctx, re)) {
    const open = m.index + m[0].length - 1
    const { args } = callArgs(ctx, open)
    if (args.length === 0) continue
    let nameExpr: string | null
    let paramsExpr: string | null
    if (ctx.lang === "kotlin") {
      nameExpr = namedArg(args, "function", ctx.lang) ?? positional(args, ctx.lang)[0] ?? null
      paramsExpr = namedArg(args, "parameters", ctx.lang) ??
        (namedArg(args, "function", ctx.lang) ? positional(args, ctx.lang)[0] : positional(args, ctx.lang)[1]) ?? null
    } else if (ctx.lang === "swift") {
      nameExpr = positional(args, ctx.lang)[0] ?? null
      paramsExpr = namedArg(args, "params", ctx.lang)
    } else {
      nameExpr = args[0]
      paramsExpr = args[1] ?? null
    }
    const name = nameExpr ? stringLiteral(nameExpr, ctx.lang) : null
    if (!name || !/^[a-z_][a-z0-9_]*$/.test(name)) continue
    const names = paramsExpr === null ? [] : resolveKeys(ctx, paramsExpr, m.index)
    out.push({ kind: "rpc", name, file: ctx.file, names: names === null ? null : uniqSorted(names) })
  }
  return out
}

// ── Edge functions ──────────────────────────────────────────────────

function findFunctionCalls(ctx: Ctx): RawCall[] {
  const out: RawCall[] = []
  for (const m of matchesInCode(ctx, /functions\.invoke\s*\(/)) {
    const open = m.index + m[0].length - 1
    const { args, end } = callArgs(ctx, open)
    const nameExpr = ctx.lang === "kotlin"
      ? namedArg(args, "function", ctx.lang) ?? positional(args, ctx.lang)[0]
      : positional(args, ctx.lang)[0]
    const name = nameExpr ? stringLiteral(nameExpr, ctx.lang) : null
    if (!name || !/^[a-z0-9-]+$/.test(name)) continue
    let body: string | null = null
    if (ctx.lang === "ts") {
      const opts = args[1] ? objectLiteralEntries(args[1], ctx.lang) : null
      body = opts?.find((x) => x.key === "body")?.value ?? null
      if (args[1] && !opts) body = "<unknown>"
    } else if (ctx.lang === "swift") {
      const options = namedArg(args, "options", ctx.lang)
      if (options) {
        const open2 = options.indexOf("(")
        body = open2 === -1 ? "<unknown>" : namedArg(splitTopLevel(options.slice(open2 + 1, matchClose(options, open2, ctx.lang)), ctx.lang), "body", ctx.lang) ?? "<unknown>"
      }
    } else {
      body = namedArg(args, "body", ctx.lang)
      const block = trailingBlock(ctx, end)
      if (!body && block) {
        const sb = /\bsetBody\s*\(/.exec(block.body)
        if (sb) {
          const o = block.body.indexOf("(", sb.index)
          body = block.body.slice(o + 1, matchClose(block.body, o, ctx.lang)).trim()
        }
      }
    }
    const names = body === null ? [] : body === "<unknown>" ? null : resolveKeys(ctx, body, m.index)
    out.push({ kind: "function", name, file: ctx.file, names: names === null ? null : uniqSorted(names) })
  }

  // The URL sits inside a string literal, so matchesInCode would skip it.
  const urlRe = /functions\/v1\/([a-z0-9-]+)/g
  let u: RegExpExecArray | null
  while ((u = urlRe.exec(ctx.src))) {
    if (isComment(ctx, u.index)) continue
    out.push({ kind: "function", name: u[1], file: ctx.file, names: urlCallFields(ctx, u.index) })
  }
  return out
}

/**
 * Anonymous PostgREST calls by URL: `/rest/v1/rpc/<fn>` (TS template, Kotlin
 * `addPathSegments("rest/v1/rpc/$RPC")`). The name may be a constant declared
 * in the same file. Arguments: query parameters plus a JSON body.
 */
function findRestRpcCalls(ctx: Ctx): RawCall[] {
  const out: RawCall[] = []
  const re = /rest\/v1\/rpc\/(?:([a-z_][a-z0-9_]*)\b|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)|\\\(([A-Za-z_]\w*)\))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(ctx.src))) {
    if (isComment(ctx, m.index)) continue
    const ident = m[2] ?? m[3] ?? m[4]
    const name = m[1] ?? (ident ? constantValue(ctx, ident) : null)
    if (!name) continue
    const names: string[] = []
    let unresolved = false
    // ?p_a=…&p_b=… right in the URL template
    const tail = /^[^"'`\n]*/.exec(ctx.src.slice(m.index + m[0].length))?.[0] ?? ""
    for (const q of tail.matchAll(/[?&]([a-z_][a-z0-9_]*)=/g)) names.push(q[1])
    const block = innermost(ctx.braces, m.index)
    const scope = block ? ctx.src.slice(block[0], block[1]) : ctx.src
    for (const q of scope.matchAll(/\baddQueryParameter\(\s*"([a-z_][a-z0-9_]*)"/g)) names.push(q[1])
    for (const q of scope.matchAll(/\bURLQueryItem\(\s*name:\s*"([a-z_][a-z0-9_]*)"/g)) names.push(q[1])
    if (ctx.lang === "ts") {
      const body = urlCallFields(ctx, m.index)
      if (body) names.push(...body)
      else unresolved = true
    }
    out.push({ kind: "rpc", name, file: ctx.file, names: unresolved ? null : uniqSorted(names) })
  }
  return out
}

function constantValue(ctx: Ctx, ident: string): string | null {
  const m = new RegExp(String.raw`\b(?:const|val|let|var)\s+${ident}\s*(?::\s*\w+)?\s*=\s*(["'])([a-z_][a-z0-9_]*)\1`).exec(ctx.src)
  return m ? m[2] : null
}

/** True when `index` is inside a comment (not merely inside a string). */
function isComment(ctx: Ctx, index: number): boolean {
  const lineStart = ctx.src.lastIndexOf("\n", index) + 1
  const line = ctx.src.slice(lineStart, index)
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return true
  return /(^|[^:"'`])\/\/[^"'`]*$/.test(line)
}

/**
 * Fields sent to a `/functions/v1/<name>` URL used in a fetch-like call (TS):
 * the `body` of the call's options. Native URLRequest bodies are curated.
 * [] when the call has no body (GET), null when it cannot be resolved.
 */
function urlCallFields(ctx: Ctx, index: number): string[] | null {
  if (ctx.lang !== "ts") return null
  const call = innermost(ctx.parens, index)
  if (!call) return []
  const args = splitTopLevel(ctx.src.slice(call[0] + 1, call[1]), ctx.lang)
  if (args.length < 2) return []
  const opts = objectLiteralEntries(args[1], ctx.lang)
  if (!opts) return null
  const body = opts.find((x) => x.key === "body")
  if (!body) return []
  const keys = resolveKeys(ctx, body.value, index)
  return keys === null ? null : uniqSorted(keys)
}

// ── Tables ──────────────────────────────────────────────────────────

const FILTER_METHODS = new Set([
  "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "in", "is", "isIn", "isExact", "exact",
  "contains", "containedBy", "order", "match", "filter", "not", "textSearch", "overlaps", "likeAllOf",
])

function findTableCalls(ctx: Ctx): RawCall[] {
  const out: RawCall[] = []
  const re = ctx.lang === "kotlin" ? /\??\.from\s*\(|postgrest\s*\[/ : /\.from\s*\(/
  for (const m of matchesInCode(ctx, re)) {
    const isIndex = m[0].endsWith("[")
    const open = m.index + m[0].length - 1
    const close = matchClose(ctx.src, open, ctx.lang)
    const args = splitTopLevel(ctx.src.slice(open + 1, close), ctx.lang)
    if (args.length !== 1) continue
    const name = stringLiteral(args[0], ctx.lang)
    if (!name || !/^[a-z_][a-z0-9_]*$/.test(name)) continue
    if (!isIndex && isStorageFrom(ctx, m.index)) continue
    const { columns, ops } = parseChain(ctx, close)
    out.push({ kind: "table", name, file: ctx.file, names: uniqSorted(columns), ops: uniqSorted(ops) as TableOp[] })
  }
  return out
}

function isStorageFrom(ctx: Ctx, index: number): boolean {
  const before = ctx.src.slice(Math.max(0, index - 40), index).replace(/\s+/g, "")
  return /storage[?!]?$/.test(before)
}

/** Walks `.method(args) { block }` links after a `.from(...)` and collects columns + operations. */
function parseChain(ctx: Ctx, from: number): { columns: string[]; ops: string[] } {
  const columns: string[] = []
  const ops: string[] = []
  let i = from + 1
  const src = ctx.src
  for (;;) {
    const link = /^\s*(?:\?\.|!\.|\.)\s*([A-Za-z_]\w*)\s*(\(|\{)?/.exec(src.slice(i, i + 200))
    if (!link) break
    const method = link[1]
    let args: string[] = []
    let end = i + link[0].length - 1
    if (link[2] === "(") {
      const o = i + link[0].length - 1
      const c = matchClose(src, o, ctx.lang)
      args = splitTopLevel(src.slice(o + 1, c), ctx.lang)
      end = c
    } else if (link[2] === "{") {
      end = i + link[0].length - 2
    } else {
      // property access without call (e.g. `.value`): end of chain
      break
    }
    const block = trailingBlock(ctx, end)
    applyLink(ctx, method, args, block?.body ?? null, columns, ops, i)
    i = (block ? block.end : end) + 1
    if (["execute", "decodeList", "decodeSingle", "decodeAs", "decodeSingleOrNull", "single", "maybeSingle", "then"].includes(method)) break
  }
  if (ops.length === 0) ops.push("select")
  return { columns, ops }
}

function applyLink(
  ctx: Ctx,
  method: string,
  args: string[],
  block: string | null,
  columns: string[],
  ops: string[],
  at: number,
) {
  const lang = ctx.lang
  const firstString = () => {
    const a = positional(args, lang)[0] ?? namedArg(args, "column", lang)
    return a ? stringLiteral(a, lang) : null
  }
  if (method === "select") {
    ops.push("select")
    const colExpr = namedArg(args, "columns", lang) ?? positional(args, lang)[0]
    if (colExpr) columns.push(...selectExprColumns(colExpr, lang))
  } else if (method === "insert" || method === "upsert" || method === "update") {
    ops.push(method)
    const value = positional(args, lang)[0] ?? namedArg(args, "values", lang) ?? namedArg(args, "value", lang)
    if (value && !(lang === "kotlin" && value.startsWith("{"))) {
      const keys = resolveKeys(ctx, value, at)
      if (keys) columns.push(...keys)
    }
    if (lang === "kotlin" && value?.startsWith("{")) columns.push(...kotlinSetColumns(value))
    const conflict = namedArg(args, "onConflict", lang) ?? tsOption(args[1], "onConflict", lang)
    const conflictValue = conflict ? stringLiteral(conflict, lang) : null
    if (conflictValue) columns.push(...conflictValue.split(",").map((s) => s.trim()).filter(Boolean))
  } else if (method === "delete") {
    ops.push("delete")
  } else if (FILTER_METHODS.has(method)) {
    const col = firstString()
    if (col) columns.push(filterColumn(col))
  }
  if (block) {
    // supabase-kt DSL: select { filter { eq("c", v) }; order("c", ...) }, upsert(x) { onConflict = "a,b" }
    for (const f of block.matchAll(/\b([a-zA-Z]+)\s*\(\s*(?:column\s*=\s*)?"([a-z_][a-z0-9_.]*)"/g)) {
      if (FILTER_METHODS.has(f[1])) columns.push(filterColumn(f[2]))
    }
    for (const c of block.matchAll(/\bonConflict\s*=\s*"([^"]+)"/g)) {
      columns.push(...c[1].split(",").map((s) => s.trim()).filter(Boolean))
    }
    if (method === "select" || method === "update") columns.push(...kotlinSetColumns(`{${block}}`))
  }
}

function tsOption(arg: string | undefined, key: string, lang: Lang): string | null {
  if (!arg || lang !== "ts") return null
  return objectLiteralEntries(arg, lang)?.find((x) => x.key === key)?.value ?? null
}

function kotlinSetColumns(block: string): string[] {
  return [...block.matchAll(/\bset\s*\(\s*"([a-z_][a-z0-9_]*)"/g)].map((m) => m[1])
}

/** `lessons.week_key` stays dotted (column of the embedded table); `col.desc` style suffixes do not occur in filters. */
function filterColumn(col: string): string {
  return col.replace(/->.*$/, "")
}

function selectExprColumns(expr: string, lang: Lang): string[] {
  const literal = stringLiteral(expr, lang)
  if (literal !== null) return parseSelect(literal)
  // Kotlin Columns.list("a", "b") / Columns.raw("a,b")
  const list = /^Columns\.list\s*\(([\s\S]*)\)$/.exec(expr.trim())
  if (list) return splitTopLevel(list[1], lang).map((a) => stringLiteral(a, lang)).filter((x): x is string => !!x).flatMap((s) => parseSelect(s))
  const raw = /^Columns\.raw\s*\(([\s\S]*)\)$/.exec(expr.trim())
  if (raw) {
    const v = stringLiteral(raw[1], lang)
    return v ? parseSelect(v) : []
  }
  return []
}

/**
 * PostgREST select string → columns. Embedded resources become `rel.col`
 * (`rel` is the embedded table): "id, name, schools(name), alias:col::text,
 * lessons!inner(lesson_key)" → id, name, schools.name, col, lessons.lesson_key.
 */
export function parseSelect(select: string, prefix = ""): string[] {
  const out: string[] = []
  for (const raw of splitTopLevel(select.replace(/\s+/g, " "), "ts")) {
    let part = raw.trim().replace(/^\.\.\./, "")
    if (!part || part === "*") continue
    const paren = part.indexOf("(")
    if (paren !== -1) {
      let rel = part.slice(0, paren).trim()
      if (rel.includes(":")) rel = rel.slice(rel.indexOf(":") + 1)
      rel = rel.split("!")[0].trim()
      const inner = part.slice(paren + 1, part.lastIndexOf(")"))
      if (!rel || /^(count|sum|avg|min|max)$/.test(rel)) continue
      out.push(...parseSelect(inner, `${rel}.`))
      continue
    }
    if (part.includes(":")) part = part.slice(part.indexOf(":") + 1)
    part = part.split("::")[0].replace(/->.*$/, "").trim()
    if (/^[a-z_][a-z0-9_]*$/.test(part)) out.push(prefix + part)
  }
  return out
}

// ── TS message objects (extension content-script ↔ background proxy) ─

function findMessageObjects(ctx: Ctx): RawCall[] {
  const out: RawCall[] = []
  for (const m of matchesInCode(ctx, /\btable\s*:\s*(['"`])([a-z_][a-z0-9_]*)\1/)) {
    const obj = innermost(ctx.braces, m.index)
    if (!obj) continue
    const entries = objectLiteralEntries(ctx.src.slice(obj[0], obj[1] + 1), ctx.lang)
    if (!entries) continue
    const keys = new Set(entries.map((e) => e.key))
    const isQuery = ["select", "filters", "order", "single", "allPages", "limit", "schoolId"].some((k) => keys.has(k))
    const isMutation = keys.has("method") || keys.has("data")
    const isSubscribe = keys.has("channel") || keys.has("event")
    if (!isQuery && !isMutation && !isSubscribe) continue
    const columns: string[] = []
    const ops: TableOp[] = []
    let unresolved = false
    const get = (k: string) => entries.find((e) => e.key === k)?.value
    const select = get("select")
    if (select) {
      const lit = stringLiteral(select, ctx.lang)
      if (lit !== null) columns.push(...parseSelect(lit))
    }
    const filters = get("filters")
    if (filters) for (const f of filters.matchAll(/\bcolumn\s*:\s*(['"`])([a-z_][a-z0-9_.]*)\1/g)) columns.push(f[2])
    const order = get("order")
    if (order) for (const f of order.matchAll(/\bcolumn\s*:\s*(['"`])([a-z_][a-z0-9_.]*)\1/g)) columns.push(f[2])
    const method = get("method")
    const methodName = method ? stringLiteral(method, ctx.lang) : null
    if (isSubscribe) {
      ops.push("subscribe")
      const filter = get("filter")
      const lit = filter ? stringLiteral(filter, ctx.lang) : null
      const tmpl = filter ? /^`([a-z_][a-z0-9_]*)=/.exec(filter.trim()) : null
      const col = lit ? /^([a-z_][a-z0-9_]*)=/.exec(lit)?.[1] : tmpl?.[1]
      if (col) columns.push(col)
    } else if (methodName && ["insert", "update", "upsert", "delete"].includes(methodName)) {
      ops.push(methodName as TableOp)
      const data = get("data")
      if (data) {
        const k = resolveKeys(ctx, data, m.index)
        if (k) columns.push(...k)
        else unresolved = true
      }
      // const { mutate: save } = useMutation({ table, method }) … save({ col: v }, [{ column: 'id', … }])
      const hook = /const\s*\{\s*mutate\s*:\s*([A-Za-z_$][\w$]*)\s*\}\s*=\s*useMutation\s*(?:<[^(]*>)?\s*\(\s*$/.exec(ctx.src.slice(Math.max(0, obj[0] - 200), obj[0]))
      if (hook) {
        const callRe = new RegExp(String.raw`(?<![\w$.])${hook[1]}\s*\(`, "g")
        callRe.lastIndex = obj[1]
        let call: RegExpExecArray | null
        while ((call = callRe.exec(ctx.src))) {
          if (isInsideNonCode(ctx.src, call.index, ctx.lang)) continue
          const { args } = callArgs(ctx, call.index + call[0].length - 1)
          const k = args[0] ? resolveKeys(ctx, args[0], call.index) : []
          if (k) columns.push(...k)
          else unresolved = true
          for (const f of (args[1] ?? "").matchAll(/\bcolumn\s*:\s*(['"`])([a-z_][a-z0-9_.]*)\1/g)) columns.push(f[2])
        }
      }
    } else if (isMutation && !methodName) {
      continue // method is computed: we cannot tell what it does
    } else {
      ops.push("select")
    }
    out.push({ kind: "table", name: m[2], file: ctx.file, names: uniqSorted(columns), ops: uniqSorted(ops) as TableOp[] })
    if (unresolved) out.push({ kind: "table", name: m[2], file: ctx.file, names: null, ops: uniqSorted(ops) as TableOp[] })
  }
  return out
}
