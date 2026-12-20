# Lectio test corpus

Anonymized Lectio page skeletons plus expected parser output ("goldens"), shared by the
BetterLectio extension, iOS and Android test suites. Part A of the Lectio change radar
(`plan/PARSER_CORE_DECISION.md`).

```
fixtures/<page>/<lectio_version>-<variant>.html   anonymized (real) or hand-written (synthetic) pages
goldens/<page>/<same>.json                        canonical model, see SCHEMA.md
manifest.json                                     every fixture with page, version, kind, capture time
sources.json                                      provenance of real fixtures (private paths, seeds)
tools/                                            anonymizer, leak check, corpus build
```

**This repo must never contain un-anonymized data.** Private captures stay outside
(`plan/fixtures-private/`, `extension/lectio-html-*`), referenced by path only.

## Anonymizer (`tools/anonymize.ts`)
Keeps every tag/class/id, the Lectio UI vocabulary (`tools/vocab.ts`), dates, times and
week numbers. A `d/M` right after a weekday ("ti 1/9", "fr. 4/12") is a date even inside
absence tables, where other `d/M`-shaped tokens are faked as absence fractions.
Replaces names and free text with consistent fake words, numeric ids (≥ 5 digits, in
attributes, URLs and text) with consistent fake digits, the school id with `999`,
percentages / absence fractions / grades with synthetic values in the same format,
and whole prose lines (notes, homework, messages) including their common words. Strips
inline scripts, comments, `__VIEWSTATE` & co, e-mails, phone and CPR numbers; drops unknown
attributes. Consistency is per capture; fakes come from a seeded PRNG in order of first
appearance, so seeds reveal nothing.

## Leak check (`tools/leak-check.ts`)
Builds a denylist from the *source* page (non-vocabulary words of visible text and
tooltips, person names from context cards/title/`Lærer:` lines, ≥ 6-digit runs, e-mails,
phone numbers, CPR-like numbers, multi-word phrases) and hard-fails if any of it survives.
`build-corpus` refuses to write a fixture that fails. **If it fails, fix the anonymizer;
never hand-edit a fixture.**

## Commands
```
bun install
bun run verify          # everything below in one go; run before every commit
bun test ./tools        # unit tests (anonymizer, leak check, dates, hashes, manifest)
bun run leak-check      # every real fixture vs its private source: no leaks, and
                        # byte-identical to anonymize(source, seed)
bun run stamp           # VERSION stamp (commit, dirty, sha256) for a vendored copy
bun run check-vendored <copy>...                 # is a vendored copy current?
bun run vendor <dest> [--flat]                   # write + stamp a vendored copy
EXTENSION_DIR=../wt-radar-corpus bun run tools/build-corpus.ts   # anonymize, leak-check, shape-parity, manifest
bun run ../wt-radar-corpus/tools/corpus/generate-goldens.ts .    # goldens from the extension parsers
bun run tools/verify-fixtures.ts                   # static checks, no private data needed
bun run tools/anonymize-cli.ts <src.html> <out.html> --seed N    # one page
```
`verify` skips the private-source checks when `CI` is set or with `--no-sources`; locally a
missing source fails. Its date step requires every weekday date ("ti 1/9") to be a real
date in the capture's school year, and every fravær-årsager `dateText` to agree with its
`date`. CI: `.github/workflows/corpus.yml` (for when this repo has a remote).

Shape parity: the build parses source and anonymized output with the extension parsers and
requires identical output shape (same counts, same empty fields, same dates/times/status).

## Goldens and corrections
Goldens are generated from the extension's parsers and reviewed by hand. Known extension
bugs must not become truth: `extension/tools/corpus/corrections.ts` rewrites affected goldens
(listed in each golden's `corrections`) and the extension test marks those fixtures as
expected failures. Today: `multi-day-bricks` (the extension drops multi-day bricks).

## Consumers
Each app repo vendors a plain copy of this corpus (no submodule) and has a sync script. The
copy is stamped with the corpus HEAD, a dirty flag and the content hash (`bun run stamp`;
`bun run vendor <dest> [--flat]` copies and stamps in one step):
- extension: `test-corpus/`, `tools/corpus/sync-test-corpus.sh`, test `tools/corpus/corpus.test.ts`
- Android: `app/src/test/resources/test-corpus/`, `scripts/sync-test-corpus.sh`, `CorpusTest.kt`
- iOS: `BetterLectioTests/TestCorpus/` (flattened names), `scripts/sync-test-corpus.sh`, `CorpusTests.swift`

Each consumer keeps its own expected-failure list with a reason per entry; an expected failure
that starts passing fails the test so the list stays honest.

## Coverage
Real: Lectio 24.031 (2026-09-15) and 24.092 (2026-12-12) captures of one donor at one school.
Synthetic: 24.092 4-cell fravær rows; a 7-day week with multi-day, exam, day-remark,
cancelled/changed and weekend bricks. Missing: exam-season pages, årskarakter, other
schools' variants (e.g. "Opgjort > Procent").
