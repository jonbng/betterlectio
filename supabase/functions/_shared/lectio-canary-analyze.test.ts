import { assert, assertEquals } from "jsr:@std/assert@1"
import { analyzePage, diffSkeletons, emptiedFailures, pageStatus } from "./lectio-canary-analyze.ts"
import { buildSkeleton, parseHtml } from "./lectio-skeleton.ts"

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
  const diff = diffSkeletons(before.skeleton, after.skeleton)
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
  const diff = diffSkeletons(before.skeleton, after.skeleton)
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
  const diff = diffSkeletons(before.skeleton, after.skeleton)
  assertEquals(diff.significance, "none")
  assertEquals(diff.paths.added_count + diff.paths.removed_count, 0)
  assertEquals(pageStatus([], diff), "ok")
})

Deno.test("added island is a minor change with path examples", () => {
  const before = buildSkeleton(parseHtml(master(`<div class="a"></div>`)))
  const after = buildSkeleton(parseHtml(master(`<div class="a"></div><section class="new-island"><span></span></section>`)))
  const diff = diffSkeletons(before, after)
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
