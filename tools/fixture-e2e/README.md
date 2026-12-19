# Fixture e2e: the whole extension on corpus pages

Loads the built Chrome extension into Chromium and opens every page kind in
`test-corpus/` as if it were www.lectio.dk. Nothing goes on the network:

- `https://www.lectio.dk/**` GETs are answered from `test-corpus/` via
  `routes.json` (route keys: lowercase path, query sorted by key; a URL with
  no exact key falls back to its path without the query). Lectio pages the
  corpus does not have get a 404 and are listed as "uden fixture"; Lectio's
  JS/CSS bundles and images get an empty 200.
- every write to Lectio (POST, PUT, DELETE, …) is answered 403 and **counted**;
- every other host (PostHog, Supabase, Google Fonts) is aborted and counted
  per host;
- on top of that, Chromium's host resolver maps every name to NOTFOUND, so a
  request the route never saw cannot leave the machine either (it is reported
  as "gik uden om routen").

The anonymizer empties `__VIEWSTATE`, so each served page gets a sentinel
value there; the run checks it is unchanged.

## Run

Builds and Chromium are heavy on this box: always wrap the whole command.

```
plan/tools/heavy bun run test:fixtures                                # build + every page
plan/tools/heavy node tools/fixture-e2e/run.mjs --no-build --page forside
plan/tools/heavy node tools/fixture-e2e/run.mjs --no-build --page lektier,opgaver-list
plan/tools/heavy node tools/fixture-e2e/run.mjs --no-build --all      # every real fixture
```

Options: `--no-build` (reuse `.output/chrome-mv3`), `--page <kind>[,<kind>]`
(repeatable), `--all` (every real whole-page fixture of each kind, not just
the routed one), `--out <dir>`, `--routes <file>` (another routes file, e.g.
to try a candidate fixture or to prove the run catches a fallback), `--headed`,
`--verbose`.

Screenshots (`<page>.png` with the redesign, `<page>--native.png` with it
turned off) and `summary.json` go to `../plan/reports/dec18/fixture-e2e/`
next to the checkout, else `$FIXTURE_E2E_OUT`, else the OS temp dir. The run
refuses an output directory inside the repo.

The run takes well under a minute for all eight pages (one fresh browser
profile per page). It is not in CI: it is heavy, and the pages under test are
still changing.

Limits of the screenshots: the corpus carries no Lectio CSS, JS or icon font,
so native-page shots are unstyled and Lectio's font icons show as words
("bookmark", "sms"); Supabase is unreachable, so the shell shows its offline
state and nothing from Supabase (names, avatars, synced settings).

## What each page must do

1. `#il-root` is mounted and the page's own redesign is drawn (`rendered`
   selector in `routes.json`).
2. No native fallback: no `#il-native-fallback-pill`, no `html.il-failsafe`,
   no `PageErrorBoundary` card. The `[BetterLectio] … showing native page`
   warning is printed as the cause.
3. No console errors (page and service worker), except entries in
   `allowlist.json`, each with its reason.
4. `__VIEWSTATE` is unchanged, with the redesign on and off.
5. Turning the redesign off (the sidebar's "vis Lectio" bypass,
   `bl-bypass-redesigns`) brings Lectio's own page back: no `#il-root`, every
   `s_m_Content_Content_*` element of the fixture present, the master header
   visible, `#aspnetForm` present.
6. Zero Lectio writes, and no request to a host missing from `allowlist.json`.

The exit code is 1 on any failure (2 when the run itself could not start).
The summary table shows page, render, fallback, errors, POSTs and foreign
requests per page; failures, causes, console lines and unmapped GETs follow.

## Storage seeded before each page

So first-run UI does not cover the page. Keys are the real ones from the code:

| Where | Key | From |
| --- | --- | --- |
| lectio.dk localStorage | `bl-welcome-popup-seen-v1` | `components/AppOverlays.tsx` (onboarding wizard) |
| lectio.dk localStorage | `bl-whats-new-v1` | `lib/whats-new.ts` ("Hvad er nyt") |
| lectio.dk localStorage | `bl-tour-v1` (skipped) | `lib/onboarding-tour.ts` |
| lectio.dk localStorage | `betterlectio_version_info` | `lib/version-info.ts` |
| chrome.storage.local (service worker) | `bl-notify:prompt` | `lib/notifications/types.ts` (opt-in toast) |

Settings stay at their defaults, as a new student would have them.

## Adding a page

1. Make sure the page kind has a whole-page fixture in `test-corpus/` (synced
   from the shared corpus; never hand-edit it). Parser fragments without a
   master header are skipped.
2. Add a route in `routes.json`: `"/lectio/999/<path>.aspx": "fixtures/<kind>/<file>.html"`
   (lowercase path).
3. Add an entry to `pages`: `page` (the corpus kind), `route` (the key above),
   `url` (what the address bar shows; `{elevid}` and `{week}` are read from the
   fixture) and `rendered` (a selector only the redesign draws).
4. Run `bun test ./tools/fixture-e2e` (checks routes.json against the corpus),
   then the page itself with `--page <kind>`.

An `allowlist.json` entry needs a reason that explains why the line is
harmless. Prefer fixing the cause.
