// Source scanner shared by the client-contract extractor and its Deno test.
//
// Pure TypeScript with no runtime imports, so it runs under Bun (extract.ts)
// and Deno (supabase/functions/_shared/client-contracts.test.ts) alike.
//
// It is not a parser for TypeScript, Swift or Kotlin. It knows just enough to
// skip strings, comments, template/interpolation segments and (in TS) regex
// literals, so that bracket matching and top-level comma splitting are
// reliable on the call sites we care about.

export type Lang = "ts" | "swift" | "kotlin"

const IDENT_CHAR = /[A-Za-z0-9_$]/

/**
 * If `i` starts a string, comment or (TS) regex literal, returns the index
 * just past it. Otherwise returns -1.
 */
export function skipNonCode(src: string, i: number, lang: Lang): number {
  const c = src[i]
  const next = src[i + 1]
  if (c === "/" && next === "/") {
    const end = src.indexOf("\n", i)
    return end === -1 ? src.length : end
  }
  if (c === "/" && next === "*") {
    const end = src.indexOf("*/", i + 2)
    return end === -1 ? src.length : end + 2
  }
  if (c === '"' && next === '"' && src[i + 2] === '"' && lang !== "ts") {
    return skipQuoted(src, i + 3, '"""', lang)
  }
  if (c === '"') return skipQuoted(src, i + 1, '"', lang)
  if (c === "'" && lang !== "swift") return skipQuoted(src, i + 1, "'", lang)
  if (c === "`" && lang === "ts") return skipQuoted(src, i + 1, "`", lang)
  if (c === "/" && lang === "ts" && isRegexStart(src, i)) return skipRegex(src, i + 1)
  return -1
}

function skipQuoted(src: string, i: number, quote: string, lang: Lang): number {
  while (i < src.length) {
    const c = src[i]
    if (src.startsWith(quote, i)) return i + quote.length
    if (c === "\\") {
      // Swift interpolation: \( ... )
      if (lang === "swift" && src[i + 1] === "(") {
        i = matchClose(src, i + 1, lang) + 1
        continue
      }
      i += 2
      continue
    }
    // TS template / Kotlin string templates: ${ ... }
    if (c === "$" && src[i + 1] === "{" && (quote === "`" || lang === "kotlin")) {
      i = matchClose(src, i + 1, lang) + 1
      continue
    }
    // A plain single-line string never spans lines; bail out so that one
    // unbalanced quote (e.g. a Kotlin char literal we misread) cannot eat
    // the rest of the file.
    if (c === "\n" && quote.length === 1 && quote !== "`") return i
    i++
  }
  return src.length
}

function isRegexStart(src: string, i: number): boolean {
  const next = src[i + 1]
  if (next === "/" || next === "*") return false
  let j = i - 1
  while (j >= 0 && /\s/.test(src[j])) j--
  if (j < 0) return true
  const prev = src[j]
  if ("(,=:[!&|?{};+-*%<>~^".includes(prev)) return true
  // keywords that may precede a regex literal
  const word = /([A-Za-z]+)$/.exec(src.slice(Math.max(0, j - 10), j + 1))
  return !!word && ["return", "typeof", "case", "in", "of", "void"].includes(word[1])
}

function skipRegex(src: string, i: number): number {
  let inClass = false
  while (i < src.length) {
    const c = src[i]
    if (c === "\\") {
      i += 2
      continue
    }
    if (c === "\n") return i
    if (c === "[") inClass = true
    else if (c === "]") inClass = false
    else if (c === "/" && !inClass) {
      i++
      while (i < src.length && /[a-z]/.test(src[i])) i++
      return i
    }
    i++
  }
  return src.length
}

const OPEN_TO_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" }

/** Index of the bracket that closes the one at `open` (or src.length - 1). */
export function matchClose(src: string, open: number, lang: Lang): number {
  const stack: string[] = [OPEN_TO_CLOSE[src[open]]]
  let i = open + 1
  while (i < src.length) {
    const skipped = skipNonCode(src, i, lang)
    if (skipped !== -1) {
      i = skipped
      continue
    }
    const c = src[i]
    if (c in OPEN_TO_CLOSE) stack.push(OPEN_TO_CLOSE[c])
    else if (c === ")" || c === "]" || c === "}") {
      stack.pop()
      if (stack.length === 0) return i
    }
    i++
  }
  return src.length - 1
}

/** Splits `text` on commas that are not nested in brackets, strings or comments. */
export function splitTopLevel(text: string, lang: Lang, sep = ","): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < text.length) {
    const skipped = skipNonCode(text, i, lang)
    if (skipped !== -1) {
      i = skipped
      continue
    }
    const c = text[i]
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth--
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
    i++
  }
  parts.push(text.slice(start))
  return parts.map((p) => stripComments(p, lang).trim()).filter((p) => p.length > 0)
}

/** Removes comments (keeps strings), so word searches do not hit commented-out code. */
export function stripComments(src: string, lang: Lang): string {
  let out = ""
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const isComment = c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")
    const skipped = skipNonCode(src, i, lang)
    if (skipped !== -1) {
      out += isComment ? " " : src.slice(i, skipped)
      i = skipped
      continue
    }
    out += c
    i++
  }
  return out
}

/** Value of a plain string literal without interpolation, or null. */
export function stringLiteral(expr: string, lang: Lang): string | null {
  const t = expr.trim()
  const m = /^(["'`])([^"'`\\]*)\1$/.exec(t)
  if (!m) return null
  if (m[1] === "'" && lang === "swift") return null
  if (m[1] === "`" && lang !== "ts") return null
  if ((m[1] === "`" || lang === "kotlin") && m[2].includes("${")) return null
  if (lang === "swift" && m[2].includes("\\(")) return null
  return m[2]
}

/** Every [open, close] bracket pair of one kind in the file, in source order. */
export function bracketPairs(src: string, lang: Lang, open: "(" | "{"): Array<[number, number]> {
  const close = OPEN_TO_CLOSE[open]
  const pairs: Array<[number, number]> = []
  const stack: number[] = []
  let i = 0
  while (i < src.length) {
    const skipped = skipNonCode(src, i, lang)
    if (skipped !== -1) {
      i = skipped
      continue
    }
    const c = src[i]
    if (c === open) stack.push(i)
    else if (c === close) {
      const start = stack.pop()
      if (start !== undefined) pairs.push([start, i])
    }
    i++
  }
  return pairs
}

/** The innermost pair that strictly contains `index`, or null. */
export function innermost(pairs: Array<[number, number]>, index: number): [number, number] | null {
  let best: [number, number] | null = null
  for (const p of pairs) {
    if (p[0] < index && index < p[1] && (!best || p[0] > best[0])) best = p
  }
  return best
}

/** Line-based check: is `index` inside a string or comment? */
export function isInsideNonCode(src: string, index: number, lang: Lang): boolean {
  let i = 0
  while (i < index) {
    const skipped = skipNonCode(src, i, lang)
    if (skipped !== -1) {
      if (skipped > index) return true
      i = skipped
      continue
    }
    i++
  }
  return false
}

export function isIdentChar(c: string | undefined): boolean {
  return !!c && IDENT_CHAR.test(c)
}

export function uniqSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}
