import { assert, assertEquals } from "jsr:@std/assert@1"
import {
  analyzePage,
  compareToBaseline,
  diffSkeletons,
  emptiedFailures,
  headerMatches,
  pageStatus,
  summarizeRun,
  versionChangedAlert,
} from "./lectio-canary-analyze.ts"
import { buildSkeleton, type PageSkeleton, parseHtml } from "./lectio-skeleton.ts"
import { decideRadarPush, previousRadarState } from "./radar-webhook.ts"

// Synthetic markup only.

const master = (content: string) =>
  `<html><body><div id="s_m_HeaderContent_MainTitle"></div><div id="s_m_Content_Content_root">${content}</div></body></html>`

const opgaver = (opts: { id?: string; headers?: string[]; rows?: number; extraCol?: boolean } = {}) => {
  const id = opts.id ?? "s_m_Content_Content_ExerciseGV"
  const headers = opts.headers ?? ["Opgavetitel", "Frist", "Status"]
  const th = headers.map((h) => `<th>${h}</th>`).join("") + (opts.extraCol ? "<th>Elevtid</th>" : "")
  const td = headers.map(() => "<td>x</td>").join("") + (opts.extraCol ? "<td>1</td>" : "")
  const rows = Array.from({ length: opts.rows ?? 3 }, () => `<tr>${td}</tr>`).join("")
  return master(`<table id="${id}" class="lf-grid"><tr>${th}</tr>${rows}</table>`)
}

Deno.test("healthy page: anchor found by id, row bucket recorded", async () => {
  const a = await analyzePage("opgaver", opgaver())
  assertEquals(a.anchors.opgaver_table, "id")
  assertEquals(a.counts.opgaver_table, "1-5")
  assertEquals(a.failures, [])
})

Deno.test("renamed id is rescued by header text (not broken) but shows up in the diff", async () => {
  const before = await analyzePage("opgaver", opgaver())
  const after = await analyzePage("opgaver", opgaver({ id: "s_m_Content_Content_ExerciseGridView" }))
  assertEquals(after.anchors.opgaver_table, "headers")
  assertEquals(after.failures, [])
  const diff = diffSkeletons(before.skeleton, after.skeleton, "opgaver")
  assertEquals(diff.significance, "major")
  assert(diff.ids.removed.includes("s_m_Content_Content_ExerciseGV"))
  assert(diff.ids.added.includes("s_m_Content_Content_ExerciseGridView"))
  assertEquals(pageStatus(after.failures, diff), "changed")
})

Deno.test("anchor gone by id and by headers = critical / broken", async () => {
  const a = await analyzePage("opgaver", opgaver({ id: "other", headers: ["Titel", "Deadline"] }))
  assertEquals(a.failures, [{ code: "anchor_missing:opgaver_table", severity: "critical" }])
  assertEquals(pageStatus(a.failures, null), "broken")
})

Deno.test("header rename and new column are reported per table", async () => {
  const before = await analyzePage("opgaver", opgaver())
  const after = await analyzePage("opgaver", opgaver({ headers: ["Opgavetitel", "Afleveringsfrist", "Status"], extraCol: true }))
  const diff = diffSkeletons(before.skeleton, after.skeleton, "opgaver")
  const t = diff.tables.changed.find((c) => c.key === "s_m_Content_Content_ExerciseGV")!
  assertEquals(t.headers_removed, ["frist"])
  assertEquals(t.headers_added.sort(), ["#text", "elevtid"].sort())
  assertEquals([t.cols_before, t.cols_after], [3, 4])
  assertEquals(diff.significance, "major")
})

Deno.test("data-only changes give an empty diff", async () => {
  const before = await analyzePage("opgaver", opgaver({ rows: 2 }))
  const after = await analyzePage("opgaver", opgaver({ rows: 15 }))
  assertEquals(before.hash, after.hash)
  const diff = diffSkeletons(before.skeleton, after.skeleton, "opgaver")
  assertEquals(diff.significance, "none")
  assertEquals(diff.paths.added_count + diff.paths.removed_count, 0)
  assertEquals(pageStatus([], diff), "ok")
})

Deno.test("added island is a minor change with path examples", () => {
  const before = buildSkeleton(parseHtml(master(`<div class="a"></div>`)))
  const after = buildSkeleton(parseHtml(master(`<div class="a"></div><section class="new-island"><span></span></section>`)))
  const diff = diffSkeletons(before, after, "forside")
  assertEquals(diff.significance, "minor")
  assert(diff.classes.added.includes("new-island"))
  assert(diff.paths.added.some((p) => p.startsWith("#s_m_Content_Content_root>section.new-island")))
})

Deno.test("was-non-empty-last-time check only fires for watched counters", async () => {
  const empty = await analyzePage("opgaver", opgaver({ rows: 0 }))
  assertEquals(empty.counts.opgaver_table, "0")
  assertEquals(empty.failures, [], "an empty native table alone is fine")
  assertEquals(emptiedFailures("opgaver", empty.counts, { opgaver_table: "6-20" }), [
    { code: "emptied:opgaver_table", severity: "warn" },
  ])
  assertEquals(emptiedFailures("opgaver", empty.counts, { opgaver_table: "0" }), [])
  assertEquals(emptiedFailures("opgaver", empty.counts, null), [])
  // Lektier legitimately empty in holidays: not watched.
  assertEquals(emptiedFailures("lektier", { lektier_table: "0" }, { lektier_table: "1-5" }), [])
})

Deno.test("schedule anchor by class and brick counter", async () => {
  const html = master(`<table class="s2skema"><tr><td><a class="s2skemabrik" href="#">x</a><a class="s2skemabrik">y</a></td></tr></table>`)
  const a = await analyzePage("skema", html)
  assertEquals(a.anchors.skema_table, "id")
  assertEquals(a.counts.skema_bricks, "1-5")
})

Deno.test("forside island counters count rows with links only", async () => {
  const html = master(`<div id="s_m_Content_Content_LektierIsland_pa"><table>
    <tr><td><a href="/x">a</a></td></tr><tr><td>Ingen lektier</td></tr></table></div>`)
  const a = await analyzePage("forside", html)
  assertEquals(a.counts.forside_lektier_rows, "1-5")
  assertEquals(a.counts.forside_opgaver_rows, "0")
  assert(a.failures.some((f) => f.code === "anchor_missing:aktuel_island" && f.severity === "warn"))
})

// ── Exact header matching (T10) ──────────────────────────────────────────

Deno.test("header matching is exact, never substring", () => {
  assert(headerMatches("Karakter", "karakter"))
  assert(!headerMatches("Karaktertype", "karakter"))
  assert(!headerMatches("Holdelement", "hold"))
  assert(headerMatches(" Hold: ", "hold"))
  assert(headerMatches("Note & Lektier", ["note & lektier", "lektier"]))
  assert(headerMatches("Fra­vær", "fravær"))
  assert(!headerMatches("", "hold"))
})

Deno.test("an anchor table is not found by a header that merely contains the wanted label", async () => {
  // Old substring matching accepted "Opgavetitelnote" for "opgavetitel".
  const a = await analyzePage("opgaver", opgaver({ id: "other", headers: ["Opgavetitelnote", "Fristdato"] }))
  assertEquals(a.anchors.opgaver_table, "missing")
  const lektier = master(`<table id="x"><tr><th>Dato</th><th>Aktivitet</th><th>Note &amp; Lektier</th></tr>
    <tr><td>1/2</td><td>a</td><td>b</td></tr></table>`)
  assertEquals((await analyzePage("lektier", lektier)).anchors.lektier_table, "headers", "the 2026 label is an accepted alternative")
})

// ── Data-state robustness (C3/C9) ────────────────────────────────────────
// Shapes from the real run-4 diffs: unread dot, a conditional dashboard island,
// an emptied missing-reasons grid. All synthetic markup.

const aarsager = (opts: { emptyMissing?: boolean; dot?: boolean; island?: boolean; unread?: boolean } = {}) => {
  const missing = opts.emptyMissing
    ? `<table id="s_m_Content_Content_FatabMissingAarsagerGV" class="ls-table-layout1"><tr><td colspan="6"><div class="noRecord">Ingen</div></td></tr></table>`
    : `<table id="s_m_Content_Content_FatabMissingAarsagerGV" class="ls-table-layout1"><tr><th>Uge</th><th>Aktivitet</th><th>Registreret</th><th>Fravær</th><th>Årsag</th><th>Bemærkning</th></tr>
       <tr class="${opts.unread ? "unread" : ""}"><td>1</td><td>a</td><td>b</td><td>c</td><td>d</td><td>e</td></tr></table>`
  const records = `<table id="s_m_Content_Content_FatabAbsenceFravaerGV" class="ls-table-layout1"><tr><th>Uge</th><th>Aktivitet</th><th>Registreret</th></tr>
    <tr><td>1</td><td>a</td><td>b</td></tr></table>`
  const header = `<div id="s_m_HeaderContent_MainTitle"><span class="${opts.dot ? "ls-icon notification-dot" : "ls-icon"}"></span>${opts.dot ? `<a id="s_m_HeaderContent_MarkReadButtonMobile"></a>` : ""}</div>`
  const island = opts.island ? `<div id="s_m_Content_Content_RegistreringerIsland_pa" class="island"><div class="DashBoardBlock"></div></div>` : ""
  return `<html><body>${header}<div id="s_m_Content_Content_root">${island}${missing}${records}</div>
    <span id="s_m_masterfooterversioninfoSpan">Lectio version 24.095</span></body></html>`
}

Deno.test("state classes and state ids are not structure: the unread dot changes nothing", async () => {
  const plain = await analyzePage("fravaer_aarsager", aarsager())
  const dotted = await analyzePage("fravaer_aarsager", aarsager({ dot: true, unread: true }))
  assertEquals(plain.hash, dotted.hash)
  const json = JSON.stringify(dotted.skeleton)
  for (const token of ["notification-dot", "unread", "MarkReadButtonMobile"]) assert(!json.includes(token), token)
})

Deno.test("old baselines that still contain state classes do not diff against the new filter", async () => {
  const today = await analyzePage("fravaer_aarsager", aarsager())
  // A skeleton stored before the filter existed: same structure plus state tokens.
  const legacy = structuredClone(today.skeleton) as PageSkeleton
  const header = legacy.root.k!.find((n) => n.i === "s_m_HeaderContent_MainTitle")!
  header.k![0].c = ["ls-icon", "notification-dot"]
  header.k!.push({ t: "a", i: "s_m_HeaderContent_MarkReadButtonMobile" })
  assertEquals(diffSkeletons([legacy], today.skeleton, "fravaer_aarsager").significance, "none")
})

Deno.test("an emptied grid (noRecord, no header row) is not a header/column change", async () => {
  const before = await analyzePage("fravaer_aarsager", aarsager())
  const after = await analyzePage("fravaer_aarsager", aarsager({ emptyMissing: true }))
  assertEquals(after.skeleton.tables.find((t) => t.key === "s_m_Content_Content_FatabMissingAarsagerGV")?.headers, [])
  const diff = diffSkeletons(before.skeleton, after.skeleton, "fravaer_aarsager")
  assertEquals(diff.tables.changed, [])
  assert(diff.significance !== "major")
  assert(!JSON.stringify(after.skeleton).toLowerCase().includes("norecord"), "the empty-state class is not stored")
})

Deno.test("a conditional island that disappears is minor, not major", async () => {
  const before = await analyzePage("fravaer_aarsager", aarsager({ island: true }))
  const after = await analyzePage("fravaer_aarsager", aarsager())
  const diff = diffSkeletons(before.skeleton, after.skeleton, "fravaer_aarsager")
  assert(diff.ids.removed.includes("s_m_Content_Content_RegistreringerIsland_pa"))
  assertEquals(diff.significance, "minor")
})

Deno.test("removed counts only against ALL of the last N skeletons, added against NONE", async () => {
  const withIsland = (await analyzePage("fravaer_aarsager", aarsager({ island: true }))).skeleton
  const without = (await analyzePage("fravaer_aarsager", aarsager())).skeleton
  // The island came and went in the history: neither its absence nor its return is news.
  assertEquals(diffSkeletons([withIsland, without, withIsland], without, "fravaer_aarsager").ids.removed, [])
  assertEquals(diffSkeletons([without, withIsland, without], withIsland, "fravaer_aarsager").ids.added, [])
  assertEquals(diffSkeletons([without, withIsland], withIsland, "fravaer_aarsager").significance, "none")
  // Present in every stored skeleton and gone today: that is a removal.
  const d = diffSkeletons([withIsland, withIsland, withIsland], without, "fravaer_aarsager")
  assert(d.ids.removed.includes("s_m_Content_Content_RegistreringerIsland_pa"))
})

Deno.test("ASP.NET row-control ids (_ctl#_) are data rows, not structure", () => {
  const page = (rows: number) => master(`<table id="s_m_Content_Content_threadGV_ctl00"><tr><th>Emne</th><th>Seneste besked</th></tr>${
    Array.from({ length: rows }, (_, i) => `<tr><td><a id="s_m_Content_Content_threadGV_ctl00_ctl0${i + 2}_link${i % 2 ? "Unread" : ""}">x</a></td><td>y</td></tr>`).join("")
  }</table>`)
  const diff = diffSkeletons(buildSkeleton(parseHtml(page(3))), buildSkeleton(parseHtml(page(1))), "beskeder")
  assertEquals(diff.ids.removed, [])
  assertEquals(diff.ids.added, [])
  assert(diff.significance !== "major")
})

Deno.test("major only for PAGE_SPECS anchors", async () => {
  // A non-anchor table loses a header: minor.
  const extra = (h: string[]) => opgaver().replace("</div></body>", `<table id="s_m_Content_Content_Other"><tr>${h.map((x) => `<th>${x}</th>`).join("")}</tr></table></div></body>`)
  const a = buildSkeleton(parseHtml(extra(["Hold", "Fag"])))
  const b = buildSkeleton(parseHtml(extra(["Hold"])))
  const minor = diffSkeletons(a, b, "opgaver")
  assertEquals(minor.tables.changed.map((t) => t.key), ["s_m_Content_Content_Other"])
  assertEquals(minor.significance, "minor")
  // The anchor table loses its id: major.
  const renamed = buildSkeleton(parseHtml(opgaver({ id: "s_m_Content_Content_ExerciseGrid" })))
  assertEquals(diffSkeletons(buildSkeleton(parseHtml(opgaver())), renamed, "opgaver").significance, "major")
  // An unknown page key never yields major.
  assertEquals(diffSkeletons(buildSkeleton(parseHtml(opgaver())), renamed, "unknown_page").significance, "minor")
})

Deno.test("compareToBaseline: first, same, known variant, new", async () => {
  const one = await analyzePage("fravaer_aarsager", aarsager())
  const two = await analyzePage("fravaer_aarsager", aarsager({ island: true }))
  assertEquals(compareToBaseline("fravaer_aarsager", one.hash, one.skeleton, { lastHash: null, hashSeenBefore: false, history: [] }),
    { verdict: "first", diff: null })
  assertEquals(compareToBaseline("fravaer_aarsager", one.hash, one.skeleton, { lastHash: one.hash, hashSeenBefore: true, history: [] }).verdict, "same")
  // Seen before (a variant that came back): no diff, so no flip-flop alerts.
  assertEquals(compareToBaseline("fravaer_aarsager", one.hash, one.skeleton, { lastHash: two.hash, hashSeenBefore: true, history: [two.skeleton] }),
    { verdict: "known", diff: null })
  const fresh = compareToBaseline("fravaer_aarsager", one.hash, one.skeleton, { lastHash: two.hash, hashSeenBefore: false, history: [two.skeleton] })
  assertEquals(fresh.verdict, "new")
  assertEquals(fresh.diff?.significance, "minor")
})

Deno.test("acceptance: two same-version captures that differ only in data state give minor and no push", async () => {
  const yesterday = await analyzePage("fravaer_aarsager", aarsager())
  const today = await analyzePage("fravaer_aarsager", aarsager({ dot: true, unread: true, island: true, emptyMissing: true }))
  assertEquals(yesterday.lectioVersion, today.lectioVersion)
  assert(yesterday.hash !== today.hash)
  const { verdict, diff } = compareToBaseline("fravaer_aarsager", today.hash, today.skeleton, {
    lastHash: yesterday.hash, hashSeenBefore: false, history: [yesterday.skeleton],
  })
  assertEquals(verdict, "new")
  assertEquals(diff?.significance, "minor")
  const status = pageStatus(today.failures, diff)
  assertEquals(status, "changed")
  const run = summarizeRun([{ page: "fravaer_aarsager", status, failures: today.failures, diff }])
  assertEquals(run.alerts.map((a) => [a.severity, a.kind]), [["info", "markup_drift"]])
  // Neither a first run nor a run after a green one pushes for it.
  assertEquals(decideRadarPush(null, run.alerts, run.status), null)
  assertEquals(decideRadarPush(previousRadarState([{ id: 1, status: "ok" }], []), run.alerts, run.status), null)
})

// ── Run summary ──────────────────────────────────────────────────────────

Deno.test("summarizeRun: status and alerts from page rows", () => {
  const run = summarizeRun([
    { page: "forside", status: "ok" },
    { page: "skema", status: "broken", failures: [{ code: "anchor_missing:skema_table", severity: "critical" }] },
    { page: "opgaver", status: "error", outcome: "analysis_error", httpStatus: 200 },
    { page: "lektier", status: "error", outcome: "lectio_unavailable", httpStatus: 503 },
    { page: "beskeder", status: "skipped" },
  ])
  assertEquals(run.status, "broken")
  assertEquals(run.pagesOk, 1)
  assertEquals(run.alerts.map((a) => a.kind), ["health_failed", "canary_error"])
  assertEquals(run.alerts[1].pages, ["opgaver"], "maintenance is not a canary error")
})

Deno.test("versionChangedAlert: info, only for a real, well-formed bump", () => {
  assertEquals(versionChangedAlert(null, "24.096"), null)
  assertEquals(versionChangedAlert("24.096", "24.096"), null)
  assertEquals(versionChangedAlert("24.096", "x"), null)
  const alert = versionChangedAlert("24.095", "24.096")!
  assertEquals([alert.severity, alert.kind], ["info", "version_changed"])
  assertEquals(alert.details, { before: "24.095", after: "24.096" })
})

Deno.test("the schedule grid's column count follows the week's data: not major", () => {
  const week = (days: number) => master(`<table id="s_m_Content_Content_SkemaMedNavigation_skema_skematabel" class="s2skema"><tr><th></th>${
    "<th>Mandag (1/12)</th>".repeat(days)}</tr><tr>${"<td><a class=\"s2skemabrik\" href=\"#\">x</a></td>".repeat(days + 1)}</tr></table>`)
  const diff = diffSkeletons(buildSkeleton(parseHtml(week(7))), buildSkeleton(parseHtml(week(5))), "skema")
  assertEquals(diff.tables.changed.map((t) => [t.cols_before, t.cols_after]), [[8, 6]])
  assertEquals(diff.significance, "minor")
})
