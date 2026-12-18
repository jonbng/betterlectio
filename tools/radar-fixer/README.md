# Radar D: AI-drafted parser fixes

When the Lectio radar sees a markup change, this GitHub Actions workflow
(`.github/workflows/radar-fixer.yml`) asks Claude to draft a parser fix for
each affected platform and opens **draft pull requests labelled `radar-draft`**
for human review.

It **never** merges, signs, releases, tags, force-pushes or pushes to `main`.
Turning it off loses nothing: it only ever opens draft PRs.

```
plan     inputs + per-platform repo/base (iOS never main) + allowlist paths exist (T21)
draft    permissions: {}, no write token
         anonymized input ──► leak check ──► Claude (≤ 2 attempts, cost cap)
         ──► git apply ──► platform tests ──► re-diff vs allowlist (C4) ──► bundle artifact
publish  runs no target code, holds the write token
         re-validate bundle ──► apply to a fresh checkout ──► re-diff (C4)
         ──► commit allowlisted paths only ──► push radar/draft-* ──► draft PR
```

Why three jobs (C5): the draft job executes model-written code (the target's
test suite). A child process can read `/proc/<parent>/environ` and anything on
disk, so scrubbing its environment is not isolation. The draft job therefore
has no token scopes, the Supabase read credential lives only in the input step
(which runs before any target code), and the model key and denylist reach the
draft step as files that the CLI reads and deletes before the baseline tests
start. Only the publish job, which runs no target code, can push.

## Steps

1. **Input (anonymized only).**
   - `canary` (default): the newest non-ok `lectio_canary_pages` row for the
     page (or the one belonging to `alert_id`), plus the previous and current
     skeletons from `lectio_canary_skeletons`. Skeletons hold tags, digit-free
     ids/classes, Lectio header vocabulary and count buckets. They contain no
     cell text. Read in the draft job's `input` step, before any target code
     runs, through one of two GET-only paths (see "Supabase read path").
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
4. **Verify and hand over (C4).** After the tests the checkout is untrusted.
   The working tree is re-diffed against the base commit (`git diff
   --name-only -z <base>` plus untracked, non-ignored files) and the draft is
   refused unless every changed path is one of the page's allowlisted files
   and HEAD is still the base commit. A test run that writes
   `.github/workflows/x.yml`, edits `package.json` or `.gitignore`, stages or
   commits anything is refused. Only the allowlisted diff goes into the
   bundle (`src/bundle.ts`), together with the leak-checked PR text.
5. **PR (publish job).** The bundle is re-validated (platform, page and base
   must match the plan; every patch section must be an allowlisted path with
   no create/delete/rename/mode change), applied to a fresh checkout, checked
   again with the same C4 gate, and committed with `git add -- <paths>`
   (never `--all`; hooks disabled). Branch
   `radar/draft-<platform>-<page>-<date>-<run>`, title
   `radar: draft fix for <page> (<date>)`, draft, labelled `radar-draft`,
   against the platform's base (extension and Android `main`, iOS
   `release/ios-next`). The body has the summary, rationale, confidence,
   risks, diff stat, test results before and after, attempts, cost and a
   reviewer checklist. If an open `radar-draft` PR already exists for the
   same page and platform, publishing is skipped.

Page keys and editable files: `src/pages.ts` (canary keys `fravaer`,
`fravaer_aarsager`, `karakterer`, `skema`, `opgaver`, `lektier`, `beskeder`,
`forside`, `dokumenter`).

## Setup (repository owner)

Create a GitHub **environment** called `radar` (Settings → Environments)
**before** adding any secret, and add yourself as a **required reviewer**:
both the draft and the publish job wait for that click. (If the environment
does not exist, the first run creates it without reviewers.) Then add these
environment secrets:

| Secret | What | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API key from a **Console org (Commercial Terms)** | Never a Claude.ai/Pro/Max login: consumer terms allow training. Set a monthly spend limit on the key's workspace. Reaches the draft step as a file only. |
| `RADAR_SUPABASE_URL` | `https://<project>.supabase.co` | Canary mode only. |
| `RADAR_SUPABASE_READ_TOKEN` | JWT for the `radar_fixer` role (see "Supabase read path") | Canary mode, default `rpc` read mode. Can read anonymized radar structure and nothing else. |
| `RADAR_SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key | Only if `vars.RADAR_SUPABASE_READ_MODE` is `service_role` (until the read RPC is applied). Not needed otherwise; do not add it. |
| `RADAR_GH_TOKEN` | Fine-grained PAT: **Contents: read & write**, **Pull requests: read & write**, **Issues: read & write** (for the label) on `betterlectio`, `betterlectio-android`, `bettermobile-mobile` only | Publish job only. Required for Android/iOS PRs. Also recommended for the extension: PRs opened with the default `GITHUB_TOKEN` do not trigger `build.yml`. |
| `RADAR_LEAK_DENYLIST` | Newline-separated names that must never leave the runner: donor name(s), school name, teacher names you know of | Optional but recommended. Never commit these; this repo is public. |

Repository-level secret (not in the environment, so the plan job can see it):
`RADAR_GH_READ_TOKEN`, a fine-grained PAT with **Contents: read** on
`bettermobile-mobile` only. The iOS repository is private; the plan and draft
jobs check it out with this read-only token. Without it, iOS runs fail at
checkout.

Repository variables (all optional):

| Variable | Default | |
|---|---|---|
| `RADAR_EXTENSION_BASE` | `main` | Base branch for extension drafts. |
| `RADAR_ANDROID_REPO` / `RADAR_ANDROID_BASE` | `jonbng/betterlectio-android` / `main` | |
| `RADAR_IOS_REPO` / `RADAR_IOS_BASE` | `Ell1ott/bettermobile-mobile` / `release/ios-next` | `main` and `master` are refused: merging to iOS `main` uploads to App Store Connect. The branch must exist in the iOS repo. |
| `RADAR_SUPABASE_READ_MODE` | `rpc` | `rpc` (narrow read RPC) or `service_role`. |
| `RADAR_SUPABASE_ANON_KEY` | | The project's publishable key, sent as `apikey` in `rpc` mode (not a secret). |
| `RADAR_MAX_COST_USD` | `2.50` | Default cap for dispatched runs. |

### Supabase read path

The default (`rpc`) needs one owner-applied migration (proposed with the
remote-config protocol work in `plan/proposed-migrations/`, never applied by
an agent). The contract `src/canary-rpc.ts` expects:

```
public.radar_fixer_read(p_page text, p_alert_id bigint default null) returns jsonb
  STABLE, SECURITY DEFINER, set search_path = public
  execute: revoked from public, anon, authenticated; granted to role radar_fixer (NOLOGIN)
  {
    "alert": {"id", "run_id", "pages"} | null,          -- only when p_alert_id is set
    "page_row": {id, run_id, page, status, skeleton_hash, baseline_hash, counts,
                 anchors, failures, diff, lectio_version, truncated, created_at} | null,
                -- with p_alert_id: that alert's run row for p_page;
                -- else: newest status in (changed, degraded, broken) with both hashes set
    "baseline_lectio_version": text | null,              -- newest row with skeleton_hash = page_row.baseline_hash
    "skeletons": [{"hash", "skeleton"}]                  -- only the baseline and current hash
  }
```

The workflow calls it with a GET (`/rest/v1/rpc/radar_fixer_read?p_page=…`),
`apikey: <publishable key>` and `Authorization: Bearer <RADAR_SUPABASE_READ_TOKEN>`,
a JWT with `"role": "radar_fixer"` signed with the project's JWT secret. A test
(`test/canary-rpc.test.ts`) asserts that both read paths build the identical
input. Until the migration is applied, use fixture mode or set
`RADAR_SUPABASE_READ_MODE=service_role`.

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

**Locally (dry run, no secrets).** `draft` without `--input-file` reads the
input in-process (local convenience only; the workflow always stages it):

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

- Never run against the real API or real canary rows. Tests mock the model,
  Supabase and GitHub. The first real run should be `dry_run`, then one platform.
- The `rpc` read path needs the `radar_fixer_read` migration and the
  `radar_fixer` role (owner action). Until then canary mode needs
  `RADAR_SUPABASE_READ_MODE=service_role`.
- The draft job still has network access, so drafted code could send what it
  can read out of the runner: the anonymized input and the repository. It no
  longer finds a write token, the Supabase credential, the model key or the
  denylist in any process environment. A hostile process left running after
  the tests could tamper with the bundle before upload; the publish job
  re-validates everything, so the worst case is a wrong change to the page's
  own parser files in a draft PR that a human reviews.
- The canary never stores a full anonymized fixture, so in canary mode the
  tests only prove the old layouts still parse. The PR body says so.
- iOS drafts are never compiled before the PR opens.
- `release/ios-next` must exist in the iOS repository before iOS drafts can
  run (the plan job fails loudly otherwise).
- `HEADER_VOCABULARY` in `src/leak-check.ts` mirrors the canary's copy. If the
  canary adds a header, this check fails closed until both are updated.

## Tests

Edge-function Deno tests run in build.yml's `deno-tests` job. The pgTAP tests
in `supabase/tests/*.sql` are manual (they need Docker and every migration
applied): `bunx supabase start && bunx supabase test db`.

```bash
bun test ./tools/radar-fixer        # also part of `bun run test` / build.yml
cd tools/radar-fixer && bunx tsc --noEmit
RADAR_CORPUS_DIR=../lectio-corpus bun test ./tools/radar-fixer   # also scan the real anonymized corpus
```
