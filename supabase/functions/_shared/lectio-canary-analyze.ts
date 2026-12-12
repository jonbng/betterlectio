// Per-page structural analysis and diffing for the Lectio change radar.
//
// Health checks run on the in-memory tree (where text exists) but only emit
// static codes and count buckets. They mirror the extension's
// lib/page-health.ts native signals: anchor tables found by id OR by header
// text, so an id rename alone is reported as a markup change, not a break.

import {
  buildSkeleton,
  classList,
  countBucket,
  dataRowCount,
  extractLectioVersion,
  hashSkeleton,
  headerLabels,
  type HtmlElement,
  normalizeToken,
  type PageSkeleton,
  parseHtml,
  type SkeletonNode,
  walk,
} from "./lectio-skeleton.ts"

export type Severity = "info" | "warn" | "critical"

interface ElementMatch {
  id?: string
  tag?: string
  cls?: string
  attr?: [string, string]
}

interface AnchorSpec {
  name: string
  /** Any alternative present = anchor found. */
  anyOf: ElementMatch[]
  /** Alternative route: a table whose header row contains all these labels (substring, like page-health). */
  headers?: string[]
  severity: Severity
  /** Count data rows of the matched table into counts[name]. */
  rows?: boolean
  /** Warn when the row/element count drops to 0 while the previous run had > 0. */
  watchEmpty?: boolean
}

interface CounterSpec {
  name: string
  match: ElementMatch
  /** Only count inside the element with this id. */
  within?: string
  /** Count `tr` rows (inside `within`) that contain a matching element. */
  rowsContaining?: boolean
  watchEmpty?: boolean
}

export interface PageSpec {
  anchors: AnchorSpec[]
  counters?: CounterSpec[]
}

export const PAGE_SPECS: Record<string, PageSpec> = {
  forside: {
    anchors: [
      { name: "aktuel_island", anyOf: [{ id: "s_m_Content_Content_AktuelInformationIsland_pa" }], severity: "warn" },
      { name: "lektier_island", anyOf: [{ id: "s_m_Content_Content_LektierIsland_pa" }], severity: "warn" },
      { name: "opgaver_island", anyOf: [{ id: "s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa" }], severity: "warn" },
      { name: "beskeder_island", anyOf: [{ id: "s_m_Content_Content_kommIsland_pa" }], severity: "warn" },
    ],
    counters: [
      { name: "forside_lektier_rows", match: { tag: "a" }, within: "s_m_Content_Content_LektierIsland_pa", rowsContaining: true },
      { name: "forside_opgaver_rows", match: { tag: "a" }, within: "s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa", rowsContaining: true },
      { name: "forside_beskeder_rows", match: { tag: "a" }, within: "s_m_Content_Content_kommIsland_pa", rowsContaining: true },
    ],
  },
  skema: {
    anchors: [
      {
        name: "skema_table",
        anyOf: [{ id: "s_m_Content_Content_SkemaMedNavigation_skema_skematabel" }, { tag: "table", cls: "s2skema" }],
        severity: "critical",
      },
    ],
    counters: [{ name: "skema_bricks", match: { tag: "a", cls: "s2skemabrik" } }],
  },
  opgaver: {
    anchors: [{
      name: "opgaver_table",
      anyOf: [{ id: "s_m_Content_Content_ExerciseGV" }],
      headers: ["opgavetitel", "frist"],
      severity: "critical",
      rows: true,
      watchEmpty: true,
    }],
  },
  lektier: {
    anchors: [{
      name: "lektier_table",
      anyOf: [{ id: "s_m_Content_Content_MaterialLektieOverblikGV" }],
      headers: ["dato", "aktivitet", "lektier"],
      severity: "critical",
      rows: true,
    }],
  },
  beskeder: {
    anchors: [{
      name: "beskeder_table",
      anyOf: [{ id: "s_m_Content_Content_threadGV_ctl00" }, { id: "s_m_Content_Content_threadGV" }],
      headers: ["emne", "seneste besked"],
      severity: "critical",
      rows: true,
      watchEmpty: true,
    }],
    counters: [{ name: "beskeder_folders", match: { attr: ["lec-role", "treeviewnodecontainer"] } }],
  },
  karakterer: {
    anchors: [{
      name: "karakter_table",
      anyOf: [{ id: "s_m_Content_Content_karakterView_KarakterGV" }],
      headers: ["hold", "fag", "årskarakter"],
      severity: "critical",
      rows: true,
      watchEmpty: true,
    }],
  },
  fravaer: {
    anchors: [{
      name: "fravaer_table",
      anyOf: [{ id: "s_m_Content_Content_ElevUpdatePanel_FravaerOversigt_SFTabStudentAbsenceDataTable" }],
      headers: ["hold", "almindeligt fravær"],
      severity: "critical",
      rows: true,
      watchEmpty: true,
    }],
  },
  fravaer_aarsager: {
    anchors: [{
      name: "fravaer_records_table",
      anyOf: [{ id: "s_m_Content_Content_FatabAbsenceFravaerGV" }],
      headers: ["uge", "aktivitet", "registreret"],
      severity: "warn",
      rows: true,
    }],
  },
  dokumenter: {
    anchors: [{
      name: "dokument_folders",
      anyOf: [{ attr: ["lec-role", "treeviewnodecontainer"] }],
      severity: "critical",
    }],
    counters: [{ name: "dokument_folder_nodes", match: { attr: ["lec-role", "treeviewnodecontainer"] }, watchEmpty: true }],
  },
}

function matches(el: HtmlElement, m: ElementMatch): boolean {
  if (m.tag && el.tag !== m.tag) return false
  if (m.id && normalizeToken(el.attrs.id ?? "") !== normalizeToken(m.id)) return false
  if (m.cls && !classList(el).includes(m.cls)) return false
  if (m.attr && (el.attrs[m.attr[0]] ?? "").toLowerCase() !== m.attr[1].toLowerCase()) return false
  return true
}

function findById(root: HtmlElement, id: string): HtmlElement | null {
  const want = normalizeToken(id)
  for (const node of walk(root)) if (node.attrs.id && normalizeToken(node.attrs.id) === want) return node
  return null
}

function tableOf(el: HtmlElement): HtmlElement | null {
  if (el.tag === "table") return el
  for (const node of walk(el)) if (node.tag === "table") return node
  return null
}

export interface HealthFailure {
  code: string
  severity: Severity
}

export interface PageAnalysis {
  skeleton: PageSkeleton
  hash: string
  lectioVersion: string | null
  /** count buckets ("0", "1-5", "6-20", "21+") */
  counts: Record<string, string>
  /** anchors found (by which route) */
  anchors: Record<string, "id" | "headers" | "missing">
  failures: HealthFailure[]
}

/** Parse + analyze one page. Raw HTML is not retained in the result. */
export async function analyzePage(pageKey: string, html: string): Promise<PageAnalysis> {
  const root = parseHtml(html)
  const spec = PAGE_SPECS[pageKey] ?? { anchors: [] }
  const counts: Record<string, string> = {}
  const anchors: Record<string, "id" | "headers" | "missing"> = {}
  const failures: HealthFailure[] = []

  for (const anchor of spec.anchors) {
    let found: HtmlElement | null = null
    let via: "id" | "headers" | "missing" = "missing"
    for (const node of walk(root)) {
      if (anchor.anyOf.some((m) => matches(node, m))) {
        found = node
        via = "id"
        break
      }
    }
    if (!found && anchor.headers?.length) {
      const wanted = anchor.headers
      for (const node of walk(root)) {
        if (node.tag !== "table") continue
        const labels = headerLabels(node)
        if (labels.length && wanted.every((w) => labels.some((l) => l.includes(w)))) {
          found = node
          via = "headers"
          break
        }
      }
    }
    anchors[anchor.name] = via
    if (!found) failures.push({ code: `anchor_missing:${anchor.name}`, severity: anchor.severity })
    if (anchor.rows) {
      const table = found ? tableOf(found) : null
      counts[anchor.name] = countBucket(table ? dataRowCount(table) : 0)
    }
  }

  for (const counter of spec.counters ?? []) {
    const scope = counter.within ? findById(root, counter.within) : root
    let n = 0
    if (scope) {
      if (counter.rowsContaining) {
        for (const node of walk(scope)) {
          if (node.tag !== "tr") continue
          let hit = false
          for (const inner of walk(node)) {
            if (matches(inner, counter.match) && (counter.match.tag !== "a" || inner.attrs.href)) { hit = true; break }
          }
          if (hit) n++
        }
      } else {
        for (const node of walk(scope)) if (matches(node, counter.match)) n++
      }
    }
    counts[counter.name] = countBucket(n)
  }

  const skeleton = buildSkeleton(root)
  return {
    skeleton,
    hash: await hashSkeleton(skeleton),
    lectioVersion: extractLectioVersion(html),
    counts,
    anchors,
    failures,
  }
}

/** Names whose emptiness (prev > 0, now 0) is suspicious for this page. */
export function watchedEmptyNames(pageKey: string): string[] {
  const spec = PAGE_SPECS[pageKey]
  if (!spec) return []
  return [
    ...spec.anchors.filter((a) => a.rows && a.watchEmpty).map((a) => a.name),
    ...(spec.counters ?? []).filter((c) => c.watchEmpty).map((c) => c.name),
  ]
}

/** "Was non-empty last time" check (page-health's idea, run server-side). */
export function emptiedFailures(
  pageKey: string,
  counts: Record<string, string>,
  previousCounts: Record<string, string> | null,
): HealthFailure[] {
  if (!previousCounts) return []
  return watchedEmptyNames(pageKey)
    .filter((name) => counts[name] === "0" && previousCounts[name] !== undefined && previousCounts[name] !== "0")
    .map((name) => ({ code: `emptied:${name}`, severity: "warn" as const }))
}

// ── Skeleton diff ─────────────────────────────────────────────────────────

export interface TableDiff {
  key: string
  headers_added: string[]
  headers_removed: string[]
  cols_before: number
  cols_after: number
}

export interface SkeletonDiff {
  significance: "none" | "minor" | "major"
  ids: { added: string[]; removed: string[] }
  classes: { added: string[]; removed: string[] }
  tables: { added: string[]; removed: string[]; changed: TableDiff[] }
  paths: { added_count: number; removed_count: number; added: string[]; removed: string[] }
}

const LIST_CAP = 25
const PATH_EXAMPLES = 12

function collect(skeleton: PageSkeleton) {
  const ids = new Set<string>()
  const classes = new Set<string>()
  const paths = new Set<string>()
  const visit = (node: SkeletonNode, parentPath: string) => {
    if (node.i) ids.add(node.i)
    for (const c of node.c ?? []) classes.add(c)
    let path = node.i ? `#${node.i}` : `${parentPath}>${node.t}${node.c?.length ? "." + node.c.join(".") : ""}`
    if (path.length > 300) path = "…" + path.slice(-299)
    paths.add(path)
    for (const child of node.k ?? []) visit(child, path)
  }
  visit(skeleton.root, "")
  return { ids, classes, paths }
}

function setDiff(a: Set<string>, b: Set<string>): string[] {
  const out: string[] = []
  for (const v of a) if (!b.has(v)) out.push(v)
  return out
}

function capped(values: string[], cap: number): string[] {
  return values.sort((x, y) => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)).slice(0, cap)
}

/** Structured diff between yesterday's (`before`) and today's (`after`) skeleton. */
export function diffSkeletons(before: PageSkeleton, after: PageSkeleton): SkeletonDiff {
  const a = collect(before)
  const b = collect(after)
  const idsAdded = setDiff(b.ids, a.ids)
  const idsRemoved = setDiff(a.ids, b.ids)
  const classesAdded = setDiff(b.classes, a.classes)
  const classesRemoved = setDiff(a.classes, b.classes)
  const pathsAdded = setDiff(b.paths, a.paths)
  const pathsRemoved = setDiff(a.paths, b.paths)

  const beforeTables = new Map(before.tables.map((t) => [t.key, t]))
  const afterTables = new Map(after.tables.map((t) => [t.key, t]))
  const tablesAdded = [...afterTables.keys()].filter((k) => !beforeTables.has(k))
  const tablesRemoved = [...beforeTables.keys()].filter((k) => !afterTables.has(k))
  const changed: TableDiff[] = []
  for (const [key, t1] of beforeTables) {
    const t2 = afterTables.get(key)
    if (!t2) continue
    const h1 = new Set(t1.headers)
    const h2 = new Set(t2.headers)
    const added = setDiff(h2, h1)
    const removed = setDiff(h1, h2)
    if (added.length || removed.length || t1.cols !== t2.cols) {
      changed.push({ key, headers_added: added, headers_removed: removed, cols_before: t1.cols, cols_after: t2.cols })
    }
  }

  const major = idsRemoved.length > 0 || tablesRemoved.length > 0 ||
    changed.some((c) => c.headers_removed.length > 0 || c.cols_before !== c.cols_after)
  const any = major || idsAdded.length > 0 || classesAdded.length > 0 || classesRemoved.length > 0 ||
    pathsAdded.length > 0 || pathsRemoved.length > 0 || tablesAdded.length > 0 || changed.length > 0

  return {
    significance: major ? "major" : any ? "minor" : "none",
    ids: { added: capped(idsAdded, LIST_CAP), removed: capped(idsRemoved, LIST_CAP) },
    classes: { added: capped(classesAdded, LIST_CAP), removed: capped(classesRemoved, LIST_CAP) },
    tables: { added: capped(tablesAdded, LIST_CAP), removed: capped(tablesRemoved, LIST_CAP), changed: changed.slice(0, LIST_CAP) },
    paths: {
      added_count: pathsAdded.length,
      removed_count: pathsRemoved.length,
      added: capped(pathsAdded, PATH_EXAMPLES),
      removed: capped(pathsRemoved, PATH_EXAMPLES),
    },
  }
}

export type PageStatus = "ok" | "changed" | "degraded" | "broken"

/** Combine health and diff into one page status. */
export function pageStatus(failures: HealthFailure[], diff: SkeletonDiff | null): PageStatus {
  if (failures.some((f) => f.severity === "critical")) return "broken"
  if (failures.length > 0) return "degraded"
  if (diff && diff.significance !== "none") return "changed"
  return "ok"
}
