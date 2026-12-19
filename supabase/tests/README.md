# supabase/tests

pgTAP tests for the database. They run against a local Postgres with every
migration applied (`bunx supabase start && bunx supabase test db`); CI does not
run them (see `.github/workflows/build.yml`). The edge-function tests are Deno
tests under `supabase/functions/**` and do run in CI (`deno-tests` job).

## Client contracts: old clients are a tested surface

Releases are held and phones update slowly, so the extension (0.0.41 inside the
iOS Safari bundle, 0.0.49, 0.0.50), iOS 1.10 and Android 1.0.7/1.0.8 keep
calling the backend for months. Every RPC, table and edge function they call is
listed in `client-contracts.json`, generated from fixed git refs of the three
client repos. Two tests guard it:

| file | checks | runs |
| --- | --- | --- |
| `client_contracts.test.sql` (pgTAP, generated) | every RPC has **exactly one** overload that accepts each argument set an old client sends (all new arguments need defaults; a second matching overload breaks PostgREST with PGRST203) and that `anon` or `authenticated` may execute; every table/view and column a client reads, filters on or writes exists; `anon`/`authenticated` keep the SELECT/INSERT/UPDATE/DELETE privilege for what clients do | with the other pgTAP tests |
| `../functions/_shared/client-contracts.test.ts` (Deno) | every called function still has `functions/<name>/index.ts`; every request field an old client sends is still read by the function (static); the JSON is valid and the SQL file is exactly what the JSON generates; the extractor on TS/Swift/Kotlin fixtures | CI `deno-tests` |

### The rule

**A change that breaks a contract must update `client-contracts.json` on
purpose, in the same PR, with the reason in the PR description.** Never edit
the JSON or the SQL by hand to make a test pass; never delete an entry because
it is inconvenient. If an old client really must break (security, a retired
feature), say which client and version breaks and what the user sees, and add
a `knownBroken` entry (below) instead of removing the contract.

Ways to stay compatible: add new RPC arguments with defaults; keep a column
(nullable, ignored) until the clients that read it are gone; keep reading a
request field the old clients send, even if you only ignore it; prefer a new
`_v2` function over changing an old signature, and never leave two overloads
that both accept the same argument names.

### Regenerating

The extractor is read-only: it runs `git grep` / `git show` on fixed refs and
never checks anything out or touches the network. It expects the iOS and
Android repos next to the extension repo (`../ios`, `../android`; override with
`--ios-repo`, `--android-repo` or `BL_IOS_REPO` / `BL_ANDROID_REPO`).

```bash
git -C ../ios fetch && git -C ../android fetch && git fetch   # refs like origin/main move
bun run supabase/tools/client-contracts/extract.ts --sql      # writes the JSON and the SQL
bun run supabase/tools/client-contracts/extract.ts --check    # exit 1 if either would change
```

Rerunning without new commits on the refs gives no diff. A ref that is missing
locally is reported and its entries are kept from the committed JSON, so a
forgotten fetch never drops contracts silently. Review the JSON diff like code:
a contract that disappears means a client stopped calling something; one that
appears means the backend must keep serving it from now on.

The refs live in `REFS` in `supabase/tools/client-contracts/contracts.ts`.
When a build ships (for example `release/0.0.51` becomes tag `v0.0.51`, or
Android 1.0.9 is cut), pin its tag or commit there. Drop a ref only when that
version is no longer in use (check PostHog `app_active` by version).

### When the extractor cannot read the names

Calls are found for literal names only. Argument and field names are read from
object/dictionary/map literals, Swift `Encodable` structs (`CodingKeys` first),
Kotlin `@Serializable` classes (`@SerialName` first), local variables, helper
functions, `FormData`/multipart builders and query strings. Anything else is
marked `unresolved` and the extractor prints it; the Deno test fails until the
names are added by hand to `supabase/tools/client-contracts/curated.json`
(`entries`, with a `why` that says where you read them).

### Known broken contracts

`curated.json` → `knownBroken` lists contracts that are already broken by an
accepted decision. Each `assert` is a prefix of a pgTAP description (for
example `rpc get_app_remote_config(` or `anon or authenticated may INSERT lessons `);
the matching assertions are rendered as pgTAP TODO tests, so they are reported
but do not fail. Remove an entry as soon as the contract works again or the
client is gone; the Deno test fails on entries that match nothing.

### Checking the live schema without a local Postgres

`supabase/tools/client-contracts/check-openapi.ts <file>` compares the JSON
with a saved PostgREST OpenAPI document (the JSON that `GET /rest/v1/` returns
with the service-role key; save it yourself, the tool never fetches). It finds
missing RPCs, tables and columns. It cannot see overloads or privileges, so it
only flags argument mismatches (`CHECK`) for the pgTAP test to decide.
