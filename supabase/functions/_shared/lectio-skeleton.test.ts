import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1"
import {
  buildSkeleton,
  canonicalSkeleton,
  dataRowCount,
  decodeEntities,
  extractLectioVersion,
  findFirst,
  hashSkeleton,
  headerLabels,
  headerToken,
  isDataRowId,
  isStateClass,
  isStateId,
  normalizeClasses,
  normalizeToken,
  parseHtml,
  type SkeletonNode,
  textContent,
} from "./lectio-skeleton.ts"

// All HTML here is synthetic. Names/ids are invented.

function page(rows: string, extra = ""): string {
  return `<!DOCTYPE html><html><head><title>Opgaver - Anna Testesen</title>
<script>var x = "</div><table>";</script><style>.a{}</style></head>
<body><form id="aspnetForm" action="./OpgaverElev.aspx">
<input type="hidden" name="__VIEWSTATE" value="SECRETSTATE" />
<div id="s_m_Content_Content_ExerciseIsland_pa" class="island lf-island">
<table id="s_m_Content_Content_ExerciseGV" class="ls-table-layout1 lf-grid">
<tr><th><a href="javascript:__doPostBack('sort','')">Opgavetitel</a></th><th>Frist</th><th>Anna Testesen</th><th>12/12</th></tr>
${rows}
</table></div>${extra}
<span id="s_m_masterfooterversioninfoSpan"><a id="s_m_VersionInfoLink">Lectio version 24.092</a></span>
</form></body></html>`
}

const row = (title: string, cls = "") =>
  `<tr class="${cls}"><td><a href="ElevAflevering.aspx?elevid=7272123456&exerciseid=99881">${title}</a></td><td>1/2-2027 23:59</td><td>Afleveret</td><td>x</td></tr>`

function allText(node: SkeletonNode): string {
  return JSON.stringify(node)
}

Deno.test("parser tolerates unclosed cells, raw-text scripts and entities", () => {
  const root = parseHtml("<table><tr><td>a<td>b&nbsp;&aelig;&#248;<tr><td>c</table><p>x<p>y")
  const table = findFirst(root, (e) => e.tag === "table")!
  const rows = table.children.filter((c) => typeof c !== "string")
  assertEquals(rows.length, 2)
  assertEquals(textContent(table).replace(/\s/g, " "), "ab æøc")
  const scriptRoot = parseHtml(`<div id="a"><script>if (a < b) document.write("</div>")</script><span></span></div>`)
  const div = findFirst(scriptRoot, (e) => e.attrs.id === "a")!
  assert(div.children.some((c) => typeof c !== "string" && c.tag === "span"), "script content must not close the div")
  assertEquals(decodeEntities("Fra&shy;v&aelig;r &amp; &#x41;"), "Fra­vær & A")
})

Deno.test("stray end tags inside a cell do not escape the table", () => {
  const root = parseHtml(`<div id="outer"><table><tr><td></div>cell</td></tr></table><span id="after"></span></div>`)
  const after = findFirst(root, (e) => e.attrs.id === "after")!
  assertEquals(after.parent?.attrs.id, "outer")
})

Deno.test("skeleton keeps structure but never text, hrefs, hidden inputs or digits", async () => {
  const html = page(row("Biologi-rapport om Anna") + row("Matematik aflevering 3"))
  const skeleton = buildSkeleton(parseHtml(html))
  const dump = allText(skeleton.root) + JSON.stringify(skeleton.tables)
  for (const forbidden of ["Anna", "Testesen", "Biologi", "Matematik", "7272123456", "99881", "SECRETSTATE", "ElevAflevering", "__doPostBack", "24.092", "Afleveret", "23:59"]) {
    assert(!dump.includes(forbidden), `skeleton leaked ${forbidden}`)
  }
  assert(dump.includes("s_m_Content_Content_ExerciseGV"))
  assert(dump.includes("lf-grid"))
  // Header vocabulary kept, everything else is a shape token.
  const table = skeleton.tables.find((t) => t.key === "s_m_Content_Content_ExerciseGV")!
  assertEquals(table.headers, ["opgavetitel", "frist", "#text", "#num"])
  assertEquals(table.cols, 4)
  assert((await hashSkeleton(skeleton)).match(/^[0-9a-f]{32}$/))
})

Deno.test("identical rows collapse; row count does not change the hash", async () => {
  const two = buildSkeleton(parseHtml(page(row("a") + row("b"))))
  const ten = buildSkeleton(parseHtml(page(Array.from({ length: 10 }, (_, i) => row(`t${i}`)).join(""))))
  assertEquals(await hashSkeleton(two), await hashSkeleton(ten))
  const tbodyRows = JSON.stringify(ten.root).match(/"t":"tr"/g)?.length ?? 0
  assertEquals(tbodyRows, 2, "header row + one collapsed data row")
  assert(JSON.stringify(ten.root).includes(`"n":"6-20"`))
})

Deno.test("a renamed id or header changes the hash", async () => {
  const base = await hashSkeleton(buildSkeleton(parseHtml(page(row("a")))))
  const renamedId = await hashSkeleton(buildSkeleton(parseHtml(page(row("a")).replace("ExerciseGV", "ExerciseGrid"))))
  const renamedHeader = await hashSkeleton(buildSkeleton(parseHtml(page(row("a")).replace(">Frist<", ">Afleveringsfrist<"))))
  const newClass = await hashSkeleton(buildSkeleton(parseHtml(page(row("a", "row-late")))))
  assertNotEquals(base, renamedId)
  assertNotEquals(base, renamedHeader)
  assertNotEquals(base, newClass)
})

Deno.test("canonical form excludes multiplicity buckets and data-only text changes", () => {
  const a = canonicalSkeleton(buildSkeleton(parseHtml(page(row("x")))))
  const b = canonicalSkeleton(buildSkeleton(parseHtml(page(row("completely different title")))))
  assertEquals(a, b)
})

Deno.test("normalization of tokens and header labels", () => {
  assertEquals(normalizeToken("s_m_Content_Content_threadGV_ctl00_ctl12"), "s_m_Content_Content_threadGV_ctl#_ctl#")
  assertEquals(normalizeToken("weird id with spaces"), "~")
  assertEquals(normalizeToken("navn<script>"), "~")
  assertEquals(headerToken("årskarakter"), "årskarakter")
  assertEquals(headerToken("anna testesen"), "#text")
  assertEquals(headerToken("12/12"), "#num")
  assertEquals(headerToken(""), "#empty")
  const root = parseHtml(`<table><tr><th>Fra&shy;værs&shy;årsag:</th><th> Almindeligt&nbsp;fravær </th></tr></table>`)
  assertEquals(headerLabels(findFirst(root, (e) => e.tag === "table")!), ["fraværsårsag", "almindeligt fravær"])
})

Deno.test("dataRowCount matches page-health semantics (nested tables excluded)", () => {
  const root = parseHtml(`<table id="t"><tr><th>A</th><th>B</th></tr>
    <tr><td>1</td><td>2</td></tr><tr><td>only one</td><td> </td></tr>
    <tr><td><table><tr><td>n</td><td>n</td></tr></table></td><td>x</td></tr></table>`)
  assertEquals(dataRowCount(findFirst(root, (e) => e.attrs.id === "t")!), 2)
})

Deno.test("footer version extraction", () => {
  assertEquals(extractLectioVersion(page("")), "24.092")
  assertEquals(extractLectioVersion("<html>no footer</html>"), null)
})

Deno.test("dropped attributes never reach the skeleton", () => {
  const skeleton = buildSkeleton(parseHtml(
    `<body><div id="x" style="background:url(/pic?id=123)" title="Anna" aria-label="Anna T" data-x='{"a":1}' lec-role="treeviewnodecontainer" data-lectiocontextcard="S7272"></div><td colspan="3"></td></body>`,
  ))
  const dump = JSON.stringify(skeleton.root)
  assert(!dump.includes("Anna") && !dump.includes("123") && !dump.includes("S7272") && !dump.includes("style"))
  assert(dump.includes(`"lec-role":"treeviewnodecontainer"`))
  assert(dump.includes(`"data-lectiocontextcard":"1"`))
})

Deno.test("state classes are dropped (noise and donor privacy)", () => {
  assertEquals(
    normalizeClasses("s2skemabrik s2changed s2cancelled s2brik notification-dot unread exercisemissing noRecord norecord ls-icon"),
    ["ls-icon", "s#brik", "s#skemabrik"],
  )
  for (const t of ["notification-dot", "unread", "s#changed", "s#cancelled", "exercisemissing", "norecord", "noRecord"]) {
    assert(isStateClass(t), t)
  }
  assert(!isStateClass("s#skemabrik") && !isStateClass("lf-grid"))
})

Deno.test("state-only controls are dropped with their subtree; row-control ids are recognized", () => {
  assert(isStateId("s_m_HeaderContent_MarkReadButtonMobile"))
  assert(!isStateId("s_m_HeaderContent_MainTitle"))
  const html = `<html><body><div id="s_m_HeaderContent_x"><a id="s_m_HeaderContent_MarkReadButtonMobile"><span class="x"></span></a></div></body></html>`
  const json = JSON.stringify(buildSkeleton(parseHtml(html)))
  assert(!json.includes("MarkRead") && !json.includes('"span"'), json)
  assert(isDataRowId(normalizeToken("s_m_Content_Content_threadGV_ctl00_ctl04_link")))
  assert(!isDataRowId(normalizeToken("s_m_Content_Content_threadGV_ctl00")), "the anchor grid itself is structure")
})

Deno.test("an emptied grid hides only its data: no noRecord token, no header row", () => {
  const grid = (body: string) => `<html><body><table id="s_m_Content_Content_G"><tr><th>Uge</th></tr>${body}</table></body></html>`
  const empty = buildSkeleton(parseHtml(`<html><body><table id="s_m_Content_Content_G"><tr><td colspan="6"><div class="noRecord">Ingen</div></td></tr></table></body></html>`))
  assertEquals(empty.tables, [{ key: "s_m_Content_Content_G", headers: [], cols: 6 }])
  assert(!JSON.stringify(empty).toLowerCase().includes("norecord"))
  assertEquals(buildSkeleton(parseHtml(grid("<tr><td>1</td></tr>"))).tables[0].headers, ["uge"])
})

Deno.test("hash format is unchanged for skeletons without state tokens", () => {
  const sk = buildSkeleton(parseHtml(`<html><body><table id="t"><tr><th>Hold</th></tr></table></body></html>`))
  // The stored/hashed table shape stays exactly {key, headers, cols} (the radar-fixer leak check pins it).
  assertEquals(JSON.parse(canonicalSkeleton(sk))[2], [{ key: "t", headers: ["hold"], cols: 1 }])
})
