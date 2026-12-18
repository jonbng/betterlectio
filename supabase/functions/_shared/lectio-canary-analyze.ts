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
  isDataRowId,
  isStateClass,
  isStateId,
  normalizeLabel,
  normalizeToken,
  type PageSkeleton,
  parseHtml,
  type SkeletonNode,
  type TableSummary,
  walk,
} from "./lectio-skeleton.ts"
import type { RadarAlert } from "./radar-webhook.ts"

export type Severity = "info" | "warn" | "critical"

interface ElementMatch {
  id?: string
  tag?: string
  cls?: string
  attr?: [string, string]
}

/** One wanted header: a label, or a list of accepted exact alternatives (same shape as the extension's lib/header-match.ts). */
export type HeaderSpec = string | readonly string[]

/**
 * Exact header match, same semantics as the extension's lib/header-match.ts
 * `headerMatches`: the whole normalized label must equal the wanted label (or
 * one of its alternatives). Never substring: "karakter" must not match
 * "karaktertype". A parity test keeps the two in sync on every corpus page.
 */
export function headerMatches(label: string | null | undefined, wanted: HeaderSpec): boolean {
  const normalized = normalizeLabel(label ?? "")
  if (!normalized) return false
  const options = typeof wanted === "string" ? [wanted] : wanted
  return options.some((option) => normalizeLabel(option) === normalized)
}

/** True when every wanted header exactly matches one of `labels`. */
export function labelsMatchHeaders(labels: readonly string[], wanted: readonly HeaderSpec[]): boolean {
  return labels.length > 0 && wanted.every((w) => labels.some((label) => headerMatches(label, w)))
}

interface AnchorSpec {
  name: string
  /** Any alternative present = anchor found. */
  anyOf: ElementMatch[]
  /** Alternative route: a table whose header row exactly matches all these labels (like page-health). */
  headers?: readonly HeaderSpec[]
  severity: Severity
  /** Count data rows of the matched table into counts[name]. */
  rows?: boolean
  /** Warn when the row/element count drops to 0 while the previous run had > 0. */
  watchEmpty?: boolean
  /** The table's column count follows the data (e.g. days shown in a week), so a column change is not "major". */
  variableColumns?: boolean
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
        // One column per day shown: weekends with lessons and holiday weeks change it.
        variableColumns: true,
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
      // Lectio 2026 labels the column "Note & Lektier"; older pages said "Lektier".
      headers: ["dato", "aktivitet", ["note & lektier", "lektier"]],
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
        if (labelsMatchHeaders(headerLabels(node), wanted)) {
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
//
// The structure of a Lectio page depends on the donor's data: an unread dot,
// a conditional island, an empty grid without a header row. A diff against
// yesterday alone therefore reports the donor's life, not Lectio's markup.
// So the diff compares today with the last N stored skeletons (`history`):
// - something is "removed" only when it was in ALL of them and is gone today,
// - something is "added" only when it is in NONE of them,
// - header/column changes skip tables in Lectio's empty state: an empty
//   ASP.NET grid (noRecord row) drops its header row and collapses to one wide
//   cell, so a table without a header row is not compared (the noRecord class
//   itself is never stored, see STATE_CLASSES),
// - ids of ASP.NET row controls (`_ctl#_`) and state classes are ignored,
// - "major" (a push) is reserved for this page's PAGE_SPECS anchors.
// Hashes that were seen before are handled earlier (compareToBaseline).

/** How many stored skeletons the diff compares against. */
export const HISTORY_DEPTH = 5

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

interface Collected {
  ids: Set<string>
  classes: Set<string>
  paths: Set<string>
  tables: Map<string, TableSummary>
}

/** Structural tokens of a skeleton, minus data-state noise (also for skeletons stored before the state filter). */
function collect(skeleton: PageSkeleton): Collected {
  const ids = new Set<string>()
  const classes = new Set<string>()
  const paths = new Set<string>()
  const visit = (node: SkeletonNode, parentPath: string) => {
    // Data-state controls (also in skeletons stored before they were filtered out).
    if (node.i && isStateId(node.i)) return
    const id = node.i && !isDataRowId(node.i) ? node.i : null
    const nodeClasses = (node.c ?? []).filter((c) => !isStateClass(c))
    if (id) ids.add(id)
    for (const c of nodeClasses) classes.add(c)
    let path = id ? `#${id}` : `${parentPath}>${node.t}${nodeClasses.length ? "." + nodeClasses.join(".") : ""}`
    if (path.length > 300) path = "…" + path.slice(-299)
    paths.add(path)
    for (const child of node.k ?? []) visit(child, path)
  }
  visit(skeleton.root, "")
  const tables = new Map<string, TableSummary>()
  for (const t of skeleton.tables ?? []) if (!isDataRowId(t.key)) tables.set(t.key, t)
  return { ids, classes, paths, tables }
}

/** Values in `today` that none of `history` has. */
function addedAgainstAll(today: Set<string>, history: Set<string>[]): string[] {
  const out: string[] = []
  for (const v of today) if (history.every((h) => !h.has(v))) out.push(v)
  return out
}

/** Values every one of `history` has and `today` lacks. */
function removedAgainstAll(today: Set<string>, history: Set<string>[]): string[] {
  if (!history.length) return []
  const out: string[] = []
  for (const v of history[0]) if (!today.has(v) && history.every((h) => h.has(v))) out.push(v)
  return out
}

function capped(values: string[], cap: number): string[] {
  return values.sort((x, y) => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)).slice(0, cap)
}

/** Normalized ids and header specs that make up this page's PAGE_SPECS anchors. */
function anchorShape(pageKey: string): { ids: Set<string>; headerSets: Array<readonly HeaderSpec[]>; variableColumns: Set<string> } {
  const spec = PAGE_SPECS[pageKey]
  const ids = new Set<string>()
  const variableColumns = new Set<string>()
  const headerSets: Array<readonly HeaderSpec[]> = []
  for (const anchor of spec?.anchors ?? []) {
    for (const m of anchor.anyOf) {
      if (!m.id) continue
      ids.add(normalizeToken(m.id))
      if (anchor.variableColumns) variableColumns.add(normalizeToken(m.id))
    }
    if (anchor.headers?.length) headerSets.push(anchor.headers)
  }
  return { ids, headerSets, variableColumns }
}

/**
 * Structured diff of today's skeleton against one or more stored skeletons
 * (most recent first). `pageKey` selects which anchors make a change "major".
 */
export function diffSkeletons(
  before: PageSkeleton | readonly PageSkeleton[],
  after: PageSkeleton,
  pageKey: string,
): SkeletonDiff {
  const historySkeletons = (Array.isArray(before) ? before : [before]) as readonly PageSkeleton[]
  const history = historySkeletons.map(collect)
  const today = collect(after)

  const idsAdded = addedAgainstAll(today.ids, history.map((h) => h.ids))
  const idsRemoved = removedAgainstAll(today.ids, history.map((h) => h.ids))
  const classesAdded = addedAgainstAll(today.classes, history.map((h) => h.classes))
  const classesRemoved = removedAgainstAll(today.classes, history.map((h) => h.classes))
  const pathsAdded = addedAgainstAll(today.paths, history.map((h) => h.paths))
  const pathsRemoved = removedAgainstAll(today.paths, history.map((h) => h.paths))
  const todayTableKeys = new Set(today.tables.keys())
  const historyTableKeys = history.map((h) => new Set(h.tables.keys()))
  const tablesAdded = addedAgainstAll(todayTableKeys, historyTableKeys)
  const tablesRemoved = removedAgainstAll(todayTableKeys, historyTableKeys)

  const anchors = anchorShape(pageKey)
  const changed: TableDiff[] = []
  const anchorTableChanged: boolean[] = []
  // An empty grid has no header row and one wide cell: nothing to compare.
  // (The stored shape must stay {key, headers, cols}: the radar-fixer's leak
  // check rejects unknown keys, so emptiness is read from the shape itself.)
  const comparable = (t: TableSummary | undefined): t is TableSummary => !!t && t.headers.length > 0
  for (const [key, now] of today.tables) {
    if (!comparable(now)) continue
    const versions = history.map((h) => h.tables.get(key)).filter(comparable)
    if (!versions.length) continue
    const added = addedAgainstAll(new Set(now.headers), versions.map((t) => new Set(t.headers)))
    const removed = removedAgainstAll(new Set(now.headers), versions.map((t) => new Set(t.headers)))
    const colsChanged = versions.every((t) => t.cols !== now.cols)
    if (!added.length && !removed.length && !colsChanged) continue
    changed.push({ key, headers_added: added, headers_removed: removed, cols_before: versions[0].cols, cols_after: now.cols })
    const isAnchor = anchors.ids.has(key) ||
      anchors.headerSets.some((wanted) => versions.some((t) => labelsMatchHeaders(t.headers, wanted)))
    const structuralCols = colsChanged && !anchors.variableColumns.has(key)
    anchorTableChanged.push(isAnchor && (removed.length > 0 || structuralCols))
  }

  const major = idsRemoved.some((id) => anchors.ids.has(id)) ||
    tablesRemoved.some((key) => anchors.ids.has(key)) ||
    anchorTableChanged.some(Boolean)
  const any = major || idsAdded.length > 0 || idsRemoved.length > 0 || classesAdded.length > 0 ||
    classesRemoved.length > 0 || pathsAdded.length > 0 || pathsRemoved.length > 0 ||
    tablesAdded.length > 0 || tablesRemoved.length > 0 || changed.length > 0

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

/** What the canary knows about a page's earlier structure (loaded from Supabase). */
export interface PageBaseline {
  /** Hash of the most recent stored skeleton, or null on the first run. */
  lastHash: string | null
  /** Today's hash already exists in lectio_canary_skeletons for this page. */
  hashSeenBefore: boolean
  /** The last HISTORY_DEPTH distinct stored skeletons, most recent first. */
  history: PageSkeleton[]
}

/**
 * - first: no earlier skeleton, nothing to compare.
 * - same: identical to the most recent skeleton.
 * - known: a structure seen before (a data-state variant that came back).
 * - new: a structure never seen; diffed against the history.
 */
export type BaselineVerdict = "first" | "same" | "known" | "new"

export function compareToBaseline(
  pageKey: string,
  hash: string,
  skeleton: PageSkeleton,
  baseline: PageBaseline,
): { verdict: BaselineVerdict; diff: SkeletonDiff | null } {
  if (baseline.lastHash === hash) return { verdict: "same", diff: null }
  if (baseline.hashSeenBefore) return { verdict: "known", diff: null }
  if (!baseline.lastHash && !baseline.history.length) return { verdict: "first", diff: null }
  if (!baseline.history.length) return { verdict: "new", diff: null }
  return { verdict: "new", diff: diffSkeletons(baseline.history, skeleton, pageKey) }
}

export type PageStatus = "ok" | "changed" | "degraded" | "broken"

/** Combine health and diff into one page status. */
export function pageStatus(failures: HealthFailure[], diff: SkeletonDiff | null): PageStatus {
  if (failures.some((f) => f.severity === "critical")) return "broken"
  if (failures.length > 0) return "degraded"
  if (diff && diff.significance !== "none") return "changed"
  return "ok"
}

// ── Run summary (pure: alerts and status from per-page results) ──────────

export type StoredPageStatus = PageStatus | "session_dead" | "error" | "skipped"

export interface PageResultSummary {
  page: string
  status: StoredPageStatus
  failures?: HealthFailure[]
  diff?: SkeletonDiff | null
  /** Fetch outcome for error rows (e.g. timeout, analysis_error, http_error). */
  outcome?: string
  httpStatus?: number | null
}

export interface RunSummary {
  alerts: RadarAlert[]
  status: "ok" | "changed" | "degraded" | "broken"
  pagesOk: number
}

/** Alerts and overall status for a run, from its stored page rows. */
export function summarizeRun(pages: readonly PageResultSummary[]): RunSummary {
  const alerts: RadarAlert[] = []
  const broken: string[] = []
  const degraded: Array<{ page: string; codes: string[] }> = []
  const majorChanges: Array<{ page: string; diff: SkeletonDiff }> = []
  const minorChanges: string[] = []
  const errored: Array<{ page: string; outcome: string; http_status: number | null }> = []
  let pagesOk = 0

  for (const p of pages) {
    if (p.status === "ok" || p.status === "changed") pagesOk++
    if (p.status === "broken") broken.push(p.page)
    if (p.status === "degraded") degraded.push({ page: p.page, codes: (p.failures ?? []).map((f) => f.code) })
    // Lectio maintenance/503 gets its own info alert; don't page for it.
    if (p.status === "error" && p.outcome !== "lectio_unavailable") {
      errored.push({ page: p.page, outcome: p.outcome ?? "error", http_status: p.httpStatus ?? null })
    }
    if (p.diff?.significance === "major") majorChanges.push({ page: p.page, diff: p.diff })
    else if (p.diff?.significance === "minor") minorChanges.push(p.page)
  }

  if (broken.length) {
    alerts.push({
      severity: "critical", kind: "health_failed", title: "Lectio-markup ser ud til at være brudt (anker-tabel mangler)",
      pages: broken, details: { pages: broken },
    })
  }
  if (degraded.length) {
    alerts.push({
      severity: "warn", kind: "health_degraded", title: "Sider mangler forventet indhold (tom/ankre)",
      pages: degraded.map((d) => d.page), details: { pages: degraded },
    })
  }
  if (majorChanges.length) {
    alerts.push({
      severity: "warn", kind: "markup_changed", title: "Lectio-markup ændret (anker-ids/tabeller/kolonner)",
      pages: majorChanges.map((m) => m.page),
      details: {
        pages: majorChanges.map((m) => ({
          page: m.page, ids_removed: m.diff.ids.removed, tables_removed: m.diff.tables.removed, tables_changed: m.diff.tables.changed,
        })),
      },
    })
  }
  if (minorChanges.length) {
    alerts.push({ severity: "info", kind: "markup_drift", title: "Mindre markup-ændringer", pages: minorChanges, details: { pages: minorChanges } })
  }
  if (errored.length) {
    alerts.push({ severity: "warn", kind: "canary_error", title: "Canary kunne ikke hente nogle sider", pages: errored.map((e) => e.page), details: { pages: errored } })
  }

  const statuses = pages.map((p) => p.status)
  const status = statuses.includes("broken") ? "broken"
    : statuses.includes("degraded") || statuses.includes("error") ? "degraded"
    : statuses.includes("changed") ? "changed"
    : "ok"
  return { alerts, status, pagesOk }
}

const VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,4}$/

/** Info alert for a Lectio version bump. Admin-only: it never pushes on its own. */
export function versionChangedAlert(before: string | null, after: string | null): RadarAlert | null {
  if (!before || !after || before === after) return null
  if (!VERSION_RE.test(before) || !VERSION_RE.test(after)) return null
  return { severity: "info", kind: "version_changed", title: `Lectio version ${before} → ${after}`, pages: [], details: { before, after } }
}
