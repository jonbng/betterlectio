// The canary against the shared anonymized test corpus (test-corpus/, vendored
// from lectio-corpus). Needs read access to the repo (deno test --allow-read).
//
// T8: every corpus page is healthy for the canary, except the adversarial
//     fixtures that break both routes to an anchor: those must be caught.
//     Renamed-id variants are caught too (rescued by headers, or anchor_missing).
// Contract: what the canary stores passes the radar-fixer leak check.
// T10: the canary's exact header matching resolves the same tables as the
//     extension's lib/header-match.ts on every corpus page, and the canary's
//     anchor header lists are the ones lib/page-health.ts uses.

import { assert, assertEquals } from "jsr:@std/assert@1"
import { headerMatches as extensionHeaderMatches, normalizeHeaderLabel } from "../../../lib/header-match.ts"
import { checkDiff, checkSkeleton } from "../../../tools/radar-fixer/src/leak-check.ts"
import {
  analyzePage,
  diffSkeletons,
  type HeaderSpec,
  headerMatches,
  labelsMatchHeaders,
  PAGE_SPECS,
} from "./lectio-canary-analyze.ts"
import { headerLabels, type HtmlElement, normalizeLabel, ownRows, parseHtml, textContent, walk } from "./lectio-skeleton.ts"

const CORPUS = new URL("../../../test-corpus/", import.meta.url)

/** Corpus page directory → canary page key. */
const CORPUS_TO_CANARY: Record<string, string> = {
  "beskeder-list": "beskeder",
  "forside": "forside",
  "fravaer-aarsager": "fravaer_aarsager",
  "fravaer-overview": "fravaer",
  "grades-report": "karakterer",
  "lektier": "lektier",
  "opgaver-list": "opgaver",
  "schedule-week": "skema",
}

/** Adversarial fixtures with no id or header left to find these anchors by. */
const BROKEN_ANCHORS: Record<string, string[]> = {
  "fixtures/forside/24.092-synthetic-adversarial-islands.html": [
    "aktuel_island",
    "beskeder_island",
    "lektier_island",
    "opgaver_island",
  ],
  "fixtures/fravaer-overview/24.092-synthetic-adversarial-id-header.html": ["fravaer_table"],
}

interface ManifestEntry {
  page: string
  fixture: string
  kind: string
}

async function corpusPages(): Promise<Array<{ fixture: string; key: string; html: string }>> {
  const manifest = JSON.parse(await Deno.readTextFile(new URL("manifest.json", CORPUS))) as { entries: ManifestEntry[] }
  const out: Array<{ fixture: string; key: string; html: string }> = []
  for (const entry of manifest.entries) {
    const key = CORPUS_TO_CANARY[entry.page]
    if (!key) continue
    out.push({ fixture: entry.fixture, key, html: await Deno.readTextFile(new URL(entry.fixture, CORPUS)) })
  }
  return out
}

/** Every header set either side uses: the canary anchors plus a few known traps. */
function allHeaderSpecs(): Array<readonly HeaderSpec[]> {
  const specs: Array<readonly HeaderSpec[]> = []
  for (const spec of Object.values(PAGE_SPECS)) {
    for (const anchor of spec.anchors) if (anchor.headers?.length) specs.push(anchor.headers)
  }
  // Substring traps: "karakter" vs "karaktertype"/"årskarakter", "hold" vs "hold/fag".
  specs.push(["karakter"], ["hold"], ["fag"], ["lektier"], ["note"], ["fravær"], ["aktivitet"])
  return specs
}

Deno.test("T8: the canary finds every anchor on every healthy corpus page and reports the broken ones", async () => {
  const pages = await corpusPages()
  assert(pages.length >= 15, `expected the corpus, found ${pages.length} pages`)
  const seen = new Set<string>()
  for (const { fixture, key, html } of pages) {
    const a = await analyzePage(key, html)
    seen.add(key)
    const broken = BROKEN_ANCHORS[fixture] ?? []
    const missing = Object.entries(a.anchors).filter(([, via]) => via === "missing").map(([name]) => name)
    assertEquals(missing.sort(), broken, fixture)
    assertEquals(a.failures.map((f) => f.code).sort(), broken.map((name) => `anchor_missing:${name}`), fixture)
    assert(a.lectioVersion === null || /^\d{1,3}\.\d{1,4}$/.test(a.lectioVersion), fixture)
  }
  assertEquals(seen.size, Object.keys(CORPUS_TO_CANARY).length)
  const fixtures = new Set(pages.map((page) => page.fixture))
  for (const fixture of Object.keys(BROKEN_ANCHORS)) assert(fixtures.has(fixture), `${fixture} left the corpus`)
})

Deno.test("C9: no corpus skeleton stores a data-state token, and a page never differs from itself", async () => {
  for (const { fixture, key, html } of await corpusPages()) {
    const a = await analyzePage(key, html)
    const json = JSON.stringify(a.skeleton).toLowerCase()
    for (const token of ["notification-dot", "\"unread\"", "s#changed", "s#cancelled", "exercisemissing", "norecord", "markreadbuttonmobile"]) {
      assert(!json.includes(token), `${fixture}: ${token}`)
    }
    assertEquals(diffSkeletons(a.skeleton, a.skeleton, key).significance, "none", fixture)
  }
})

/** Rename every anchor id (exact attribute value) so only the header route can find the anchor. */
function renameAnchorIds(html: string, key: string): string {
  let out = html
  for (const anchor of PAGE_SPECS[key].anchors) {
    for (const m of anchor.anyOf) {
      if (m.id) out = out.split(`id="${m.id}"`).join(`id="${m.id}Renamed"`)
    }
  }
  return out
}

/** Also defeat the header route and class alternatives: header cells become data cells. */
function breakAnchors(html: string, key: string): string {
  return renameAnchorIds(html, key)
    .replace(/<th\b/gi, "<td")
    .replace(/<\/th>/gi, "</td>")
    .replace(/(class="[^"]*)\bs2skema\b(?![a-z])/g, "$1s2skemaRenamed")
}

Deno.test("T8: renamed anchor ids are rescued by exact headers where a header route exists", async () => {
  let rescued = 0
  for (const { fixture, key, html } of await corpusPages()) {
    const a = await analyzePage(key, renameAnchorIds(html, key))
    const tables = [...walk(parseHtml(html))].filter((n) => n.tag === "table")
    for (const anchor of PAGE_SPECS[key].anchors) {
      const hasOtherRoute = anchor.anyOf.some((m) => !m.id)
      // An empty grid (noRecord) has no header row, so only its id can find it.
      const headerRoute = !!anchor.headers?.length && tables.some((t) => labelsMatchHeaders(headerLabels(t), anchor.headers!))
      if (headerRoute) {
        assertEquals(a.anchors[anchor.name], "headers", `${fixture}: ${anchor.name}`)
        rescued++
      } else if (!hasOtherRoute) {
        assertEquals(a.anchors[anchor.name], "missing", `${fixture}: ${anchor.name}`)
        assert(a.failures.some((f) => f.code === `anchor_missing:${anchor.name}` && f.severity === anchor.severity), fixture)
      }
    }
  }
  assert(rescued >= 10, `header route exercised only ${rescued} times`)
})

Deno.test("T8: with ids, headers and class routes all gone, every anchor is anchor_missing", async () => {
  for (const { fixture, key, html } of await corpusPages()) {
    const a = await analyzePage(key, breakAnchors(html, key))
    const codes = a.failures.map((f) => f.code).sort()
    const expected = PAGE_SPECS[key].anchors.map((x) => `anchor_missing:${x.name}`).sort()
    assertEquals(codes, expected, fixture)
  }
})

Deno.test("T10: canary and extension normalize every corpus header label identically", async () => {
  let labels = 0
  for (const { fixture, html } of await corpusPages()) {
    for (const node of walk(parseHtml(html))) {
      if (node.tag !== "th") continue
      const raw = textContent(node)
      assertEquals(normalizeLabel(raw), normalizeHeaderLabel(raw), `${fixture}: ${JSON.stringify(raw)}`)
      labels++
    }
  }
  assert(labels > 50, `only ${labels} header cells in the corpus`)
  for (const raw of ["Fra­vær", "Note & Lektier", "  Hold:  ", "ÅRSKARAKTER", "", "1.\tStandpunkt"]) {
    assertEquals(normalizeLabel(raw), normalizeHeaderLabel(raw), JSON.stringify(raw))
  }
})

Deno.test("T10: canary and extension resolve the same tables for every header set on every corpus page", async () => {
  let matches = 0
  for (const { fixture, html } of await corpusPages()) {
    const tables = [...walk(parseHtml(html))].filter((n) => n.tag === "table")
    for (const table of tables) {
      // The extension reads raw th text (findTablesByHeaders); the canary its normalized labels.
      const headerCells = (row: HtmlElement) => row.children.filter((c): c is HtmlElement => typeof c !== "string" && c.tag === "th")
      const headerRow = ownRows(table).find((row) => headerCells(row).length > 0)
      const raw = headerRow ? headerCells(headerRow).map(textContent) : []
      const canaryLabels = headerLabels(table)
      for (const wanted of allHeaderSpecs()) {
        const canary = labelsMatchHeaders(canaryLabels, wanted)
        const extension = raw.length > 0 && wanted.every((w) => raw.some((label) => extensionHeaderMatches(label, w)))
        assertEquals(canary, extension, `${fixture}: ${JSON.stringify(wanted)} on ${JSON.stringify(raw)}`)
        if (canary) matches++
      }
      for (const label of raw) {
        for (const wanted of ["karakter", "hold", ["note & lektier", "lektier"]] as HeaderSpec[]) {
          assertEquals(headerMatches(label, wanted), extensionHeaderMatches(label, wanted), `${fixture}: ${label}`)
        }
      }
    }
  }
  assert(matches >= 10, `the parity check must not be vacuous (${matches} matches)`)
})

function tsLiteral(headers: readonly HeaderSpec[]): string {
  const one = (h: string) => `'${h}'`
  return `[${headers.map((h) => (typeof h === "string" ? one(h) : `[${h.map(one).join(", ")}]`)).join(", ")}]`
}

Deno.test("T10: every canary anchor header list is one lib/page-health.ts uses", async () => {
  const source = await Deno.readTextFile(new URL("../../../lib/page-health.ts", import.meta.url))
  for (const [page, spec] of Object.entries(PAGE_SPECS)) {
    for (const anchor of spec.anchors) {
      if (!anchor.headers?.length) continue
      const literal = `headers: ${tsLiteral(anchor.headers)}`
      assert(source.includes(literal), `${page}/${anchor.name}: page-health has no ${literal}`)
    }
  }
})

Deno.test("contract: stored skeletons and diffs pass the radar-fixer's closed-world leak check", async () => {
  const pages = await corpusPages()
  const byKey = new Map<string, Awaited<ReturnType<typeof analyzePage>>[]>()
  for (const { key, html } of pages) {
    const a = await analyzePage(key, html)
    checkSkeleton(a.skeleton)
    byKey.set(key, [...(byKey.get(key) ?? []), a])
  }
  // Every cross-capture diff (different Lectio versions and data states) is a shape the fixer accepts.
  let diffs = 0
  for (const [key, analyses] of byKey) {
    for (const today of analyses) {
      const history = analyses.filter((a) => a !== today).map((a) => a.skeleton)
      if (!history.length) continue
      checkDiff(diffSkeletons(history, today.skeleton, key))
      checkDiff(diffSkeletons(history[0], today.skeleton, key))
      diffs++
    }
  }
  assert(diffs >= 10, `only ${diffs} diffs checked`)
})
