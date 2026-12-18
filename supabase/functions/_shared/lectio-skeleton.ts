// Structural skeletons of Lectio pages for the change radar (lectio-canary).
//
// PRIVACY CONTRACT (the donor is a real student):
// - The raw HTML and the parsed tree only ever live in memory.
// - A skeleton contains tag names, normalized ids/classes, a short allowlist
//   of structural attributes, and table header texts ONLY when the header is
//   part of Lectio's UI vocabulary (HEADER_VOCABULARY). Any other header text
//   becomes a shape token (#text / #num / #empty). No other text is kept.
// - Digit runs in ids/classes become "#", so element ids that embed student,
//   activity or message ids are not stored.
// - Repeated siblings with the same structure collapse to one node with a
//   count bucket, so the number of assignments/messages/lessons is never
//   stored exactly (and does not affect the hash).
//
// A deliberately small, dependency-free HTML parser is used instead of a DOM
// library: we only need tags, attributes and a little text for health checks,
// and keeping it local means no third-party code ever sees the donor's HTML.

// ── Minimal tolerant HTML parser ──────────────────────────────────────────

export interface HtmlElement {
  tag: string
  attrs: Record<string, string>
  children: Array<HtmlElement | string>
  parent: HtmlElement | null
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
])
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "iframe", "noembed", "noframes"])
const BLOCK_CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "div", "dl", "fieldset", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre",
  "section", "table", "ul",
])
const SCOPE_BOUNDARY = new Set(["table", "td", "th", "caption", "template", "html"])
const TABLE_BOUNDARY = new Set(["table", "template", "html"])
const TABLE_INTERNAL_END = new Set(["td", "th", "tr", "thead", "tbody", "tfoot", "caption"])

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", shy: "­",
  aelig: "æ", AElig: "Æ", oslash: "ø", Oslash: "Ø", aring: "å", Aring: "Å",
  eacute: "é", Eacute: "É", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü",
  ndash: "–", mdash: "—", hellip: "…",
}

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[body] ?? match
  })
}

const TAG_NAME_RE = /<([a-zA-Z][a-zA-Z0-9:-]*)/y
const END_TAG_RE = /<\/([a-zA-Z][a-zA-Z0-9:-]*)[^>]*>/y
const ATTR_RE = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y

function newElement(tag: string, attrs: Record<string, string>, parent: HtmlElement | null): HtmlElement {
  return { tag, attrs, children: [], parent }
}

/** Parse HTML into a light element tree. Never throws on malformed input. */
export function parseHtml(html: string): HtmlElement {
  const root = newElement("#root", {}, null)
  const stack: HtmlElement[] = [root]
  const lower = html.toLowerCase()
  const len = html.length
  const top = () => stack[stack.length - 1]

  const pushText = (raw: string) => {
    if (!raw) return
    top().children.push(decodeEntities(raw))
  }

  // Pop up to and including the nearest element in `targets`, unless a
  // `boundary` element is found first.
  const closeNearest = (targets: Set<string>, boundary: Set<string>): boolean => {
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = stack[i].tag
      if (targets.has(tag)) {
        stack.length = i
        return true
      }
      if (boundary.has(tag)) return false
    }
    return false
  }

  const startTag = (tag: string, attrs: Record<string, string>, selfClosing: boolean) => {
    if (tag === "p" || BLOCK_CLOSES_P.has(tag)) {
      if (top().tag === "p") stack.pop()
    }
    if (tag === "li") closeNearest(new Set(["li"]), new Set(["ul", "ol", "table", "html"]))
    else if (tag === "dt" || tag === "dd") closeNearest(new Set(["dt", "dd"]), new Set(["dl", "table", "html"]))
    else if (tag === "option") { if (top().tag === "option") stack.pop() }
    else if (tag === "td" || tag === "th") closeNearest(new Set(["td", "th"]), new Set(["tr", "table", "html"]))
    else if (tag === "tr") closeNearest(new Set(["tr"]), new Set(["thead", "tbody", "tfoot", "table", "html"]))
    else if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
      closeNearest(new Set(["thead", "tbody", "tfoot"]), new Set(["table", "html"]))
    }
    const el = newElement(tag, attrs, top())
    top().children.push(el)
    if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(el)
  }

  const endTag = (tag: string) => {
    if (VOID_TAGS.has(tag)) return
    const boundary = tag === "table"
      ? new Set(["template", "html"])
      : TABLE_INTERNAL_END.has(tag) ? TABLE_BOUNDARY : SCOPE_BOUNDARY
    closeNearest(new Set([tag]), boundary)
  }

  let i = 0
  while (i < len) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      pushText(html.slice(i))
      break
    }
    if (lt > i) pushText(html.slice(i, lt))
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4)
      i = end < 0 ? len : end + 3
      continue
    }
    const next = html[lt + 1]
    if (next === "!" || next === "?") {
      const end = html.indexOf(">", lt)
      i = end < 0 ? len : end + 1
      continue
    }
    if (next === "/") {
      END_TAG_RE.lastIndex = lt
      const m = END_TAG_RE.exec(html)
      if (m) {
        endTag(m[1].toLowerCase())
        i = lt + m[0].length
      } else {
        pushText("<")
        i = lt + 1
      }
      continue
    }
    TAG_NAME_RE.lastIndex = lt
    const nameMatch = TAG_NAME_RE.exec(html)
    if (!nameMatch) {
      pushText("<")
      i = lt + 1
      continue
    }
    const tag = nameMatch[1].toLowerCase()
    const attrs: Record<string, string> = {}
    let j = lt + nameMatch[0].length
    let selfClosing = false
    while (j < len) {
      const ch = html[j]
      if (ch === ">") { j++; break }
      if (ch === "/" && html[j + 1] === ">") { selfClosing = true; j += 2; break }
      if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\f" || ch === "/") { j++; continue }
      ATTR_RE.lastIndex = j
      const am = ATTR_RE.exec(html)
      if (!am || am[0].length === 0) { j++; continue }
      const name = am[1].toLowerCase()
      if (!(name in attrs)) attrs[name] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? "")
      j += am[0].length
    }
    startTag(tag, attrs, selfClosing)
    i = j
    if (RAW_TEXT_TAGS.has(tag) && !selfClosing) {
      const close = lower.indexOf(`</${tag}`, i)
      const contentEnd = close < 0 ? len : close
      if (tag === "textarea" || tag === "title") pushText(html.slice(i, contentEnd))
      stack.pop()
      if (close < 0) { i = len; break }
      const gt = html.indexOf(">", close)
      i = gt < 0 ? len : gt + 1
    }
  }
  return root
}

// ── Tree helpers (in-memory only) ─────────────────────────────────────────

export function* walk(el: HtmlElement): Generator<HtmlElement> {
  for (const child of el.children) {
    if (typeof child === "string") continue
    yield child
    yield* walk(child)
  }
}

export function textContent(el: HtmlElement): string {
  let out = ""
  for (const child of el.children) out += typeof child === "string" ? child : textContent(child)
  return out
}

export function classList(el: HtmlElement): string[] {
  return (el.attrs.class ?? "").split(/\s+/).filter(Boolean)
}

export function findFirst(el: HtmlElement, pred: (e: HtmlElement) => boolean): HtmlElement | null {
  for (const node of walk(el)) if (pred(node)) return node
  return null
}

export function closestAncestor(el: HtmlElement, tag: string): HtmlElement | null {
  let cur = el.parent
  while (cur) {
    if (cur.tag === tag) return cur
    cur = cur.parent
  }
  return null
}

/** Rows that belong to `table` itself (not to a nested table). */
export function ownRows(table: HtmlElement): HtmlElement[] {
  const rows: HtmlElement[] = []
  for (const node of walk(table)) {
    if (node.tag === "tr" && closestAncestor(node, "table") === table) rows.push(node)
  }
  return rows
}

function cells(row: HtmlElement): HtmlElement[] {
  return row.children.filter((c): c is HtmlElement => typeof c !== "string" && (c.tag === "td" || c.tag === "th"))
}

/** Same semantics as the extension's lib/page-health.ts dataRowCount. */
export function dataRowCount(table: HtmlElement, minFilledCells = 2): number {
  let count = 0
  for (const row of ownRows(table)) {
    const cs = cells(row)
    if (cs.length > 0 && cs.every((c) => c.tag === "th")) continue
    const filled = cs.filter((c) => textContent(c).trim().length > 0).length
    if (filled >= minFilledCells) count++
  }
  return count
}

export function normalizeLabel(text: string): string {
  return text
    .replace(/­/g, "")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("da-DK")
    .replace(/\s*:$/, "")
}

/** Raw (in-memory) header labels of a table's first row that contains <th>. */
export function headerLabels(table: HtmlElement): string[] {
  const headerRow = ownRows(table).find((row) => cells(row).some((c) => c.tag === "th"))
  if (!headerRow) return []
  return cells(headerRow).filter((c) => c.tag === "th").map((th) => normalizeLabel(textContent(th)))
}

function columnCount(table: HtmlElement): number {
  let max = 0
  for (const row of ownRows(table)) {
    let n = 0
    for (const c of cells(row)) n += Math.max(1, Math.min(50, parseInt(c.attrs.colspan ?? "1", 10) || 1))
    max = Math.max(max, n)
  }
  return max
}

// ── Normalization (what may be stored) ────────────────────────────────────

/**
 * Lectio UI vocabulary for table headers. Only these exact (normalized)
 * header texts are stored; anything else becomes a shape token.
 */
export const HEADER_VOCABULARY: ReadonlySet<string> = new Set([
  "dato", "aktivitet", "lektier", "note", "note & lektier", "opgavetitel", "opgave", "frist",
  "hold", "fag", "hold/fag", "xprs fag", "årskarakter", "karakter", "karakterer", "karaktertype",
  "karakternote", "eksamenskarakter", "1.standpunkt", "2.standpunkt", "1. standpunkt", "2. standpunkt",
  "vægt", "termin", "skala", "medtæller", "evalueringsform", "indskrevet", "type", "lærer", "lærere",
  "elevnote", "opgavenote", "emne", "seneste besked", "afsender", "modtagere", "uge", "registreret",
  "almindeligt fravær", "skriftligt fravær", "fravær", "fraværsårsag", "årsag", "bemærkning",
  "opgjort", "periode", "moduler", "procent", "elevtid", "status", "afventer", "afleveret",
  "titel", "navn", "ændret", "sidst ændret", "oprettet", "størrelse", "ejer", "beskrivelse",
  "tidspunkt", "lokale", "lokaler", "modul", "timer", "ansvarlig", "kommentar", "antal", "i alt",
  "fra", "til", "ugedag", "elev", "elever",
])

export function headerToken(label: string): string {
  if (!label) return "#empty"
  if (HEADER_VOCABULARY.has(label)) return label
  if (/^[\d\s.,/:%()\-–]+$/.test(label)) return "#num"
  return "#text"
}

const SAFE_TOKEN_RE = /^[A-Za-z0-9_$:#.\-]{1,96}$/

/** Normalize an id or class token: digit runs → "#", reject odd characters. */
export function normalizeToken(value: string): string {
  const replaced = value.trim().replace(/\d+/g, "#")
  if (!replaced) return ""
  return SAFE_TOKEN_RE.test(replaced) ? replaced : "~"
}

/**
 * Classes that describe the donor's data state, not Lectio's markup: an unread
 * dot, an unread message row, a changed/cancelled lesson, a missing
 * assignment, an empty grid. They come and go with the donor's data, so they
 * are noise for the radar, and they reveal the donor's state (privacy). They
 * are dropped before anything is stored or hashed. Compared after
 * normalizeToken (digits -> "#") and lowercased.
 */
export const STATE_CLASSES: ReadonlySet<string> = new Set([
  "notification-dot",
  "unread",
  "s#changed",
  "s#cancelled",
  "exercisemissing",
  "norecord",
])

/**
 * Ids of controls that only exist in some data states (the header's
 * "mark all as read" button appears only with unread messages). An element
 * with such an id is left out of the skeleton together with its subtree.
 */
const STATE_ID_SUFFIXES: readonly string[] = ["markreadbuttonmobile"]

/** True for a normalized class token that only describes data state. */
export function isStateClass(token: string): boolean {
  return STATE_CLASSES.has(token.toLowerCase())
}

/** True for a normalized id that only exists in some data states. */
export function isStateId(id: string): boolean {
  const lower = id.toLowerCase()
  return STATE_ID_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

/**
 * Ids of ASP.NET row controls (`..._ctl#_...` after normalization) belong to
 * a data row, not to the page structure: which of them exist depends on the
 * rows the donor has. The anchor grids themselves end in `_ctl#` (no trailing
 * underscore) and are not affected.
 */
export function isDataRowId(id: string): boolean {
  return /_ctl#_/.test(id)
}

export function normalizeClasses(value: string | undefined): string[] {
  if (!value) return []
  const out = new Set<string>()
  for (const token of value.split(/\s+/)) {
    const t = normalizeToken(token)
    if (t && !isStateClass(t)) out.add(t)
  }
  return [...out].sort().slice(0, 12)
}

/** Structural attributes kept (value-normalized). Everything else is dropped. */
const KEPT_ATTRS = ["lec-role", "colspan", "rowspan", "type", "role"] as const
/** Attributes recorded by presence only (value never kept). */
const PRESENCE_ATTRS = ["data-lectiocontextcard"] as const
/** Subtrees never included in the skeleton (noise, scripts, user-authored). */
const DROPPED_TAGS = new Set(["script", "style", "noscript", "template", "link", "meta", "head", "title", "iframe", "object", "embed"])
/** Elements kept as leaves (their insides are not structural for us). */
const LEAF_TAGS = new Set(["svg", "select", "textarea", "img", "canvas", "video", "audio"])

// ── Skeleton ──────────────────────────────────────────────────────────────

export interface SkeletonNode {
  /** tag */
  t: string
  /** normalized id */
  i?: string
  /** normalized classes */
  c?: string[]
  /** kept structural attributes */
  a?: Record<string, string>
  /** header token (th only) */
  h?: string
  /** children (deduplicated by structure) */
  k?: SkeletonNode[]
  /** multiplicity bucket when identical siblings were collapsed (not hashed) */
  n?: string
}

export interface TableSummary {
  /** stable key: table id, or nearest-ancestor id + table index */
  key: string
  headers: string[]
  cols: number
}

export interface PageSkeleton {
  v: 1
  root: SkeletonNode
  tables: TableSummary[]
  truncated: boolean
}

export function countBucket(n: number): string {
  if (n <= 0) return "0"
  if (n <= 5) return "1-5"
  if (n <= 20) return "6-20"
  return "21+"
}

/** cyrb53: small, fast, sync 53-bit string hash (structure signatures only). */
export function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const MAX_NODES = 4000
const MAX_DEPTH = 64

interface BuildState {
  nodes: number
  truncated: boolean
}

function buildNode(el: HtmlElement, depth: number, state: BuildState): { node: SkeletonNode; sig: string } | null {
  if (DROPPED_TAGS.has(el.tag)) return null
  if (el.tag === "input" && (el.attrs.type ?? "").toLowerCase() === "hidden") return null
  if (el.attrs.id && isStateId(normalizeToken(el.attrs.id))) return null
  if (state.nodes >= MAX_NODES || depth > MAX_DEPTH) {
    state.truncated = true
    return null
  }
  state.nodes++
  const node: SkeletonNode = { t: el.tag }
  if (el.attrs.id) {
    const id = normalizeToken(el.attrs.id)
    if (id) node.i = id
  }
  const classes = normalizeClasses(el.attrs.class)
  if (classes.length) node.c = classes
  const attrs: Record<string, string> = {}
  for (const name of KEPT_ATTRS) {
    const raw = el.attrs[name]
    if (raw === undefined) continue
    if (name === "type" && el.tag !== "input" && el.tag !== "button") continue
    const value = normalizeToken(raw.toLowerCase())
    if (value) attrs[name] = value
  }
  for (const name of PRESENCE_ATTRS) if (name in el.attrs) attrs[name] = "1"
  if (Object.keys(attrs).length) node.a = attrs
  if (el.tag === "th") node.h = headerToken(normalizeLabel(textContent(el)))

  const childSigs: string[] = []
  if (!LEAF_TAGS.has(el.tag)) {
    const bySig = new Map<string, { node: SkeletonNode; count: number }>()
    const order: string[] = []
    for (const child of el.children) {
      if (typeof child === "string") continue
      const built = buildNode(child, depth + 1, state)
      if (!built) continue
      const existing = bySig.get(built.sig)
      if (existing) {
        existing.count++
        // Count the collapsed duplicate's nodes back out of the budget.
        state.nodes -= countNodes(built.node)
      } else {
        bySig.set(built.sig, { node: built.node, count: 1 })
        order.push(built.sig)
      }
    }
    if (order.length) {
      node.k = order.map((sig) => {
        const entry = bySig.get(sig)!
        if (entry.count > 1) entry.node.n = countBucket(entry.count)
        return entry.node
      })
      childSigs.push(...order)
    }
  }
  const sig = cyrb53([
    node.t, node.i ?? "", (node.c ?? []).join("."),
    node.a ? Object.entries(node.a).map(([k, v]) => `${k}=${v}`).join(",") : "",
    node.h ?? "", childSigs.join(","),
  ].join("|"))
  return { node, sig }
}

function countNodes(node: SkeletonNode): number {
  let n = 1
  for (const child of node.k ?? []) n += countNodes(child)
  return n
}

function tableKey(table: HtmlElement, indexByAnchor: Map<string, number>): string | null {
  if (table.attrs.id) return normalizeToken(table.attrs.id)
  let cur = table.parent
  while (cur && !cur.attrs.id) cur = cur.parent
  const anchor = cur?.attrs.id ? `#${normalizeToken(cur.attrs.id)}` : "body"
  const index = indexByAnchor.get(anchor) ?? 0
  indexByAnchor.set(anchor, index + 1)
  return `${anchor}>table[${index}]`
}

export function summarizeTables(root: HtmlElement): TableSummary[] {
  const out: TableSummary[] = []
  const indexByAnchor = new Map<string, number>()
  for (const node of walk(root)) {
    if (node.tag !== "table") continue
    const key = tableKey(node, indexByAnchor)
    const labels = headerLabels(node)
    if (!node.attrs.id && labels.length === 0) continue
    if (!key) continue
    out.push({ key, headers: labels.map(headerToken), cols: columnCount(node) })
    if (out.length >= 60) break
  }
  return out
}

export function bodyOf(root: HtmlElement): HtmlElement {
  return findFirst(root, (e) => e.tag === "body") ?? root
}

export function buildSkeleton(root: HtmlElement): PageSkeleton {
  const state: BuildState = { nodes: 0, truncated: false }
  const body = bodyOf(root)
  const built = buildNode({ ...body, tag: "body" }, 0, state)
  return {
    v: 1,
    root: built?.node ?? { t: "body" },
    tables: summarizeTables(body),
    truncated: state.truncated,
  }
}

/** Canonical JSON for hashing: drops multiplicity buckets (data-dependent). */
export function canonicalSkeleton(skeleton: PageSkeleton): string {
  const strip = (node: SkeletonNode): unknown => [
    node.t, node.i ?? null, node.c ?? null, node.a ?? null, node.h ?? null,
    (node.k ?? []).map(strip),
  ]
  return JSON.stringify([skeleton.v, strip(skeleton.root), skeleton.tables])
}

export async function hashSkeleton(skeleton: PageSkeleton): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalSkeleton(skeleton))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest).slice(0, 16)).map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** "Lectio version 24.092" from the master footer, or null. */
export function extractLectioVersion(html: string): string | null {
  const m = /Lectio\s+version\s+(\d{1,3}\.\d{1,4})/i.exec(html)
  return m ? m[1] : null
}
