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
