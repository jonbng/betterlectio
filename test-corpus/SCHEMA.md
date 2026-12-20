# Canonical model (goldens)

Every `goldens/<page>/<name>.json` is `{ page, fixture, lectioVersion, corrections, model }`.
`corrections` lists reviewed fixes applied on top of the extension's output (see README).

Conventions: empty strings are `null`; dates are local wall-clock ISO (`2026-12-12`,
`2026-12-12T08:15`); raw Lectio strings are kept as-is (`"14,0%"`, `"7/50"`, `"16,5/144"`);
lists keep page order.

## Shared subset (all three platforms compare these)

### `fravaer-overview` (subnav/fravaerelev.aspx)
```
holds[]: { hold, holdElementId, regular: Group, written: Group }
totals:  { regular: Group, written: Group } | null      // the "Samlet" row
Group:   { period: Metric, assessed: Metric, year: Metric }   // Periode / Opgjort / For året
Metric:  { pct: "12,5%" | null, fraction: "5/40" | null }     // fraction without spaces
```
`totals.*.assessed.pct` is the summary island value when present. "Ej hold" rows are skipped.
Numeric comparison (Android): pct → number (`"12,5%"` → 12.5), fraction → `{num, den}`; a
null metric compares equal to 0 / 0-of-0.

### `grades-report` (grades/grade_report.aspx)
```
columns[]: { key, label }          // key from canonicalColumnKey ("1.standpunkt", "årskarakter", …)
rows[]:    { hold, subject, grades: { <column key>: "7" } }   // only non-empty cells
```

### `schedule-week` (SkemaNy.aspx, student week)
```
days[]: "YYYY-MM-DD"               // td[data-date] columns
lessons[]: { key, date, start, end, allDay, title, teacher, room, status, note, homework }
```
- One entry per brick per day column, sorted by (date, start), page order otherwise.
- `key`: data-brikid, else `ABS<absid>` / `AFT<aftaleid>` from the href, else `AD` + first
  16 bytes (hex) of SHA-256(`"<date>|<tooltip>"`).
- `start`/`end`: `"HH:mm"`, null for all-day entries. Multi-day bricks
  (`17/12-2026 07:00 til 19/12-2026 18:00`) are clipped per column: first day
  start→`23:59`, middle days all-day, last day `00:00`→end.
- All-day entries: `Hele dagen` bricks in the info row (day remarks, chips) and middle days.
- `status`: `normal` | `changed` (s2changed) | `cancelled` (s2cancelled).
- `title`: the `Hold:` value when it starts with a digit, else the tooltip's free title line,
  else the `Hold:` value, else `"Ukendt"`.
- `teacher` / `room`: raw `Lærer(e):` / `Lokale(r):` line values.

## Extension-only pages (golden = extension output)
`fravaer-aarsager`, `opgaver-list`, `lektier`, `beskeder-list`, `forside`, plus the
non-subset fields above (`period`, `warnings`, grade `notes`/`remarks`/`diplomaTypes`/
`protocolLines`/`alerts`). Field names are listed in the goldens themselves; mobile
platforms may add comparisons for these later.

# Manifest (`manifest.json`)

`{ version: 1, entries: Entry[] }`, sorted by fixture path. `build-corpus` writes it; never edit by hand.
```
Entry: {
  page, fixture, golden, lectioVersion, variant,
  kind: 'real' | 'synthetic',
  capturedAt: "YYYY-MM-DDTHH:mm",      // local wall clock; parsers use it as "now"
  description?,                        // synthetic only: what the fixture covers
  derivedFrom?,                        // synthetic only: the real fixture it was rewritten from
  expectHealth?: { result: 'ok' | 'fail', reason?: string }
}
```

## `expectHealth`

What the page contract (the `check*` health check that decides between BetterLectio and plain
Lectio) must return for the fixture.
- **Absent means `{ result: 'ok' }`.** Real fixtures never carry it: a real page always has to
  pass. Every synthetic fixture carries it.
- `result: 'ok'`: the contract returns healthy.
- `result: 'fail'`: the contract returns unhealthy. With `reason`, the failure reason must equal
  it exactly (a static `check_kind` code, `^[a-z0-9_]{1,60}$`, e.g. `opgaver_empty`). Platforms
  whose contracts use other reason codes compare `result` only.
- `fail` fixtures are **adversarial**: a real page with a simulated Lectio markup change (a table
  id renamed, headers relabelled, both, forside islands renamed). The parser no longer reads the
  page, so the contract must catch it on a first visit, without the was-non-empty guard.
- Their golden is the extension's output on the broken page (mostly empty lists). It documents the
  degraded parse and is not truth: consumers skip the model comparison for `fail` entries (or
  compare it only to detect a parser that started reading the renamed markup), and skip checks
  that assume a healthy page (e.g. "an empty parse must fail").
- Consumers that apply their own in-test mutations to real pages pick only entries with
  `kind: 'real'` (adversarial fixtures are already mutated).

## Synthetic fixtures (`tools/synthesize.ts`)

Generated, never hand-edited (`tools/synthesize.test.ts` checks each committed file against the
generator). Two kinds:
- hand-written: `synthetic-4cell`, `synthetic-edge` (invented values, real markup);
- derived from a committed real fixture (`derivedFrom`), so they contain only already anonymized
  text plus invented values: dates moved by whole weeks (week 53 / week 1 2027, holiday and empty
  weeks, lektier / beskeder / årsager across New Year), rows moved (årsager majority-missing,
  noRecord), columns or blocks added (grades exam columns, multi-diploma), entity-encoded text and
  invented Danish names, and the adversarial `synthetic-adversarial-*` pages.

Year-less dates (`ma 4/1`, `on 30/12`) belong to the occurrence closest to `capturedAt`. The
synthetic test pins the hand-verified golden values for these edge cases.
