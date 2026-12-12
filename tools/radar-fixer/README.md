# Radar D: AI-drafted parser fixes

When the Lectio radar sees a markup change, this GitHub Actions workflow
(`.github/workflows/radar-fixer.yml`) asks Claude to draft a parser fix for
each affected platform and opens **draft pull requests labelled `radar-draft`**
for human review.

It **never** merges, signs, releases, tags, force-pushes or pushes to `main`.
Turning it off loses nothing: it only ever opens draft PRs.

```
canary tables / corpus fixture ──► leak check ──► Claude (≤ 2 attempts, cost cap)
                                                    │ unified diffs (schema-constrained)
                                                    ▼
                         git apply on a new branch ──► platform tests ──► draft PR
```

## Steps

1. **Input (anonymized only).**
   - `canary` (default): the newest non-ok `lectio_canary_pages` row for the
     page (or the one belonging to `alert_id`), plus the previous and current
     skeletons from `lectio_canary_skeletons`. GET-only reads of exactly
     three tables (`lectio_radar_alerts`, `lectio_canary_pages`,
     `lectio_canary_skeletons`). Skeletons hold tags, digit-free ids/classes,
     Lectio header vocabulary and count buckets. They contain no cell text.
   - `fixture`: two anonymized `lectio-corpus` fixtures (old layout vs new
     layout) that must be listed in the corpus `manifest.json`. That means
     they passed `build-corpus`'s source-based leak check. They are minimized
     before use: head, scripts and styles are dropped, and repeated rows are
     collapsed to 3.
   - Goldens for the page come from the extension's vendored `test-corpus/`
     when present.
2. **Model call.** `claude-sonnet-5-5` with adaptive thinking (effort `high`),
   streaming, and a structured output whose JSON schema makes `files[].path`
   an enum of the page/platform's parser files. Reply shape:
   `outcome` (`patch` | `field_removed` | `needs_human` | `no_change_needed`),
   `summary`, `rationale`, `confidence`, `files[{path, diff}]`, `removed_fields`, `risks`.
   It uses server-side refusal fallback (`fallbacks: "default"`, beta
   `server-side-fallback-2026-07-01`). If the model declines on policy
   grounds, the server retries once on its default fallback model, under the
   same terms.
3. **Apply and test.** Diffs are validated (only allowlisted files; no
   create/delete/rename/binary; remove-only files may only lose lines) and
   applied with `git apply --recount`. Then the platform's tests run:
   - extension: `bun test ./lib ./components ./tools` (includes the golden corpus test);
   - android: `./gradlew :app:testDebugUnitTest`;
   - ios: not run here. The iOS repo's own CI runs on the PR.

   If the patch doesn't apply, or the tests fail, the error goes back to the
   model for **one** more attempt (max 2 model calls per platform). If tests
   still fail after attempt 2, the draft PR is opened anyway and is clearly
   marked as failing.
4. **PR.** Branch `radar/draft-<platform>-<page>-<date>-<run>`. Title
   `radar: draft fix for <page> (<date>)`. Draft, labelled `radar-draft`.
   The body has the summary, rationale, confidence, risks, diff stat, test
   results before and after, attempts, cost and a reviewer checklist. If an
   open `radar-draft` PR already exists for the same page and platform, the
   job is skipped (and no money is spent).

Page keys and editable files: `src/pages.ts` (canary keys `fravaer`,
`fravaer_aarsager`, `karakterer`, `skema`, `opgaver`, `lektier`, `beskeder`,
`forside`, `dokumenter`).

## Setup (repository owner)

Create a GitHub **environment** called `radar` (Settings → Environments). Add
required reviewers if every run should need a click. Then add these
environment secrets:

| Secret | What | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API key from a **Console org (Commercial Terms)** | Never a Claude.ai/Pro/Max login: consumer terms allow training. Set a monthly spend limit on the key's workspace. |
| `RADAR_SUPABASE_URL` | `https://<project>.supabase.co` | Canary mode only. |
| `RADAR_SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key | Canary mode only. The script only GETs the three radar tables, but the key itself can do anything. See "Known gaps". |
| `RADAR_GH_TOKEN` | Fine-grained PAT: **Contents: read & write**, **Pull requests: read & write**, **Issues: read & write** (for the label) on `betterlectio`, `betterlectio-android`, `bettermobile-mobile` only | Required for Android/iOS PRs. Also recommended for the extension: PRs opened with the default `GITHUB_TOKEN` do not trigger `build.yml`. |
| `RADAR_LEAK_DENYLIST` | Newline-separated names that must never leave the runner: donor name(s), school name, teacher names you know of | Optional but recommended. Never commit these; this repo is public. |

Optional repository variables: `RADAR_ANDROID_REPO` (default
`jonbng/betterlectio-android`), `RADAR_IOS_REPO` (default
`Ell1ott/bettermobile-mobile`), `RADAR_MAX_COST_USD` (default cap for
dispatched runs, `2.50`).

Recommended: branch protection on `main` in all three repos (require a review
and passing CI). That is the real "never merges" guarantee. The script's
branch guard is the second line.

## Triggering

**Manually:** Actions → *Radar D (AI parser fix drafts)* → Run workflow.
Inputs:

- `page`;
- optional `alert_id`;
- `platforms` (`all` or one);
- `source` (`canary` | `fixture`, plus `old_fixture` / `new_fixture` paths
  relative to the corpus, e.g. `fixtures/fravaer-overview/24.031-real.html`);
- `max_cost_usd` (for the whole run, split evenly across platforms);
- `dry_run` (builds and leak-checks the request, makes no API call and opens
  no PR).

**From the canary (later):** the canary (or an admin action) sends a
`repository_dispatch`:

```bash
curl -X POST https://api.github.com/repos/jonbng/betterlectio/dispatches \
  -H "Authorization: Bearer $RADAR_DISPATCH_TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"lectio-radar-alert","client_payload":{"page":"fravaer","alert_id":123}}'
```

`client_payload` is untrusted and gets the same validation as manual input.
The canary would need its own fine-grained token with `Contents: write` on
this repo only, which is what `dispatches` requires.

**Locally (dry run, no secrets):**

```bash
cd tools/radar-fixer && bun install && cd ../..
bun tools/radar-fixer/src/cli.ts draft --platform extension --page fravaer --source fixture \
  --old-fixture fixtures/fravaer-overview/24.031-real.html \
  --new-fixture fixtures/fravaer-overview/24.092-real.html \
  --target-dir . --corpus-dir ../lectio-corpus --dry-run
```

## Privacy guarantees

- **Only anonymized structure reaches the model.** The model sees canary
  skeletons (no text except Lectio's own header vocabulary) or lectio-corpus
  fixtures (fake names, words, ids and numbers; school id 999), goldens made
  from those fixtures, and our own parser source.
- **Closed-world leak check before every API call** (`src/leak-check.ts`):
  - Every key and value of a canary skeleton, diff and findings record must
    match a known structural shape: tag names, digit-free id/class tokens,
    header vocabulary, count buckets, failure codes. Anything else aborts the
    run.
  - Fixtures and goldens must be in the corpus manifest, and are scanned for
    CPR numbers, e-mails (except reserved test domains), phone numbers, real
    school ids, ASP.NET state, `data:` URIs, inline scripts, Lectio cookie
    names and the denylist.
  - The exact request (system prompt + messages + schema) is swept again for
    all of the above plus credentials (Anthropic and GitHub keys, JWTs,
    Supabase secret keys, private keys, and every secret value in the
    environment).
  - Test output is only forwarded to the model, or into the PR, if it passes
    the same scan. Otherwise it is withheld.
  - Leak errors name the rule and the location, never the matched value.
- **Prompt injection from Lectio content can't reach the model.** All free
  text is replaced by placeholders before capture. The system prompt also
  tells the model to treat page content as data.
- **No Lectio access.** A fetch egress guard allows only `api.anthropic.com`
  and the configured Supabase host, and refuses `*.lectio.dk` outright. The
  runner never holds Lectio cookies.
- **No secrets in logs or child processes.** All output is redacted against
  the secret values and the denylist. Tests, git and Gradle run with a
  rebuilt environment that contains none of the secrets. The target checkout
  has no persisted credentials, and the push token is passed per command.
- **Commercial API terms.** Anthropic doesn't train on API data and deletes
  it within 30 days. The first-party API has no EU-only inference option; if
  that matters, switch to Bedrock or Vertex EU (code change in `src/claude.ts`).
- The PR body runs through the same request leak gate before it is posted.

Residual risk, stated plainly: canary skeletons of a *known* donor are still
pseudonymous personal data in the strict GDPR sense (EDPB 01/2025). For
example, the count buckets reveal roughly how many assignments a student has.
Cover this in the donor consent text and the DPIA, as `PARSER_CORE_REDTEAM.md`
§8 recommends.

## Known gaps / not yet verified

- Never run against the real API or real canary rows. Tests mock the model
  and Supabase. The first real run should be `dry_run`, then one platform.
- `RADAR_SUPABASE_SERVICE_ROLE_KEY` is broader than needed. Narrowing it
  needs a migration (a read-only role, or a security-definer RPC returning
  only skeletons). That was not written here because it needs owner approval.
- The canary never stores a full anonymized fixture, so in canary mode the
  tests only prove the old layouts still parse. The PR body says so.
- iOS drafts are never compiled before the PR opens.
- Drafted code runs inside the test step of a job that holds the Anthropic
  key in its parent process. The child environment is scrubbed, but a hostile
  patch could still read `/proc/<ppid>/environ`. This is acceptable because
  the input is structure-only. The stricter alternative is to split the job
  into draft (key) → verify (no secrets) → open-pr (token).
- `HEADER_VOCABULARY` in `src/leak-check.ts` mirrors the canary's copy. If the
  canary adds a header, this check fails closed until both are updated.

## Tests

```bash
bun test ./tools/radar-fixer        # also part of `bun run test` / build.yml
cd tools/radar-fixer && bunx tsc --noEmit
RADAR_CORPUS_DIR=../lectio-corpus bun test ./tools/radar-fixer   # also scan the real anonymized corpus
```
