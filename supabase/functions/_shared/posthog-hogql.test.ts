import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1"
import {
  assertReadOnlyHogql,
  createHogqlRunner,
  HogqlError,
  hogqlInstant,
  rowsFromResponse,
  WATCH_QUERIES,
  type WatchQueryName,
} from "./posthog-hogql.ts"

const AT = new Date("2026-12-18T10:05:00Z")
const NAMES = Object.keys(WATCH_QUERIES) as WatchQueryName[]

Deno.test("every watch query passes the read-only guard", () => {
  for (const name of NAMES) assertReadOnlyHogql(WATCH_QUERIES[name](AT))
})

Deno.test("watch queries are anchored at the given instant, never now()", () => {
  for (const name of NAMES) {
    const q = WATCH_QUERIES[name](AT)
    assert(q.includes("toDateTime('2026-12-18 10:05:00', 'UTC')"), name)
    assert(!/\bnow\(\)/i.test(q), `${name} uses now()`)
    assert(/\bLIMIT \d+$/.test(q), `${name} has no LIMIT`)
  }
})

Deno.test("parser_run queries read both schemas", () => {
  for (const name of ["a1_spike", "a2_school", "a3_new_reason", "f2_daily"] as const) {
    const q = WATCH_QUERIES[name](AT)
    // Schema 1 had no platform: default to the extension.
    assert(q.includes("coalesce(nullIf(properties.platform, ''), 'extension')"), name)
    // Remote kills are intended fallbacks, not failures.
    assert(q.includes("coalesce(properties.source, '') != 'remote'"), name)
  }
  // Reason falls back to check_kind (schema 2 without reason) and then the outcome.
  assert(WATCH_QUERIES.a3_new_reason(AT).includes("concat(coalesce(properties.check, ''), '_', coalesce(properties.kind, ''))"))
  // Sampling: ok runs are weighted by 1 / sample_rate, missing = 1.
  assert(WATCH_QUERIES.a1_spike(AT).includes("coalesce(toFloat(properties.sample_rate), 1)"))
})

Deno.test("queries select aggregates only, never distinct ids or paths", () => {
  for (const name of NAMES) {
    const q = WATCH_QUERIES[name](AT)
    // The outer SELECT list (up to its first FROM) may only use distinct_id inside uniq().
    const select = q.slice(0, q.indexOf("FROM")).replace(/uniq(If)?\([^)]*\)/g, "")
    assert(!select.includes("distinct_id"), `${name} selects distinct_id`)
    assert(!q.includes("page_path") && !q.includes("$current_url"), `${name} reads a path`)
  }
})

Deno.test("assertReadOnlyHogql rejects writes, statement separators and comments", () => {
  const bad = [
    "DELETE FROM events",
    "INSERT INTO events VALUES (1)",
    "SELECT 1; DROP TABLE events",
    "SELECT 1 -- comment",
    "SELECT 1 /* x */",
    "SELECT 1 # x",
    "ALTER TABLE events DELETE WHERE 1",
    "SELECT * FROM events WHERE 1 UNION ALL SELECT * FROM system.tables",
    "  with x AS (SELECT 1) SELECT * FROM x; TRUNCATE TABLE events",
    "OPTIMIZE TABLE events",
    "",
  ]
  for (const q of bad) assertThrows(() => assertReadOnlyHogql(q), HogqlError, undefined, q)
  // Write words inside string literals and identifiers are fine.
  assertReadOnlyHogql("SELECT count() FROM events WHERE event = 'absence_cause_updated' AND properties.reason = 'drop'")
  assertReadOnlyHogql("WITH a AS (SELECT 1 AS x) SELECT x FROM a")
})

Deno.test("hogqlInstant formats UTC seconds and rejects invalid dates", () => {
  assertEquals(hogqlInstant(new Date("2026-12-18T09:05:07.900Z")), "toDateTime('2026-12-18 09:05:07', 'UTC')")
  assertThrows(() => hogqlInstant(new Date("nope")), HogqlError)
})

Deno.test("rowsFromResponse maps positional results onto columns", () => {
  assertEquals(rowsFromResponse({ columns: ["a", "b"], results: [[1, "x"], [2, null]] }), [{ a: 1, b: "x" }, { a: 2, b: null }])
  assertEquals(rowsFromResponse({ columns: [], results: [] }), [])
  for (const bad of [null, "x", {}, { columns: ["a"] }, { columns: ["a"], results: [1] }]) {
    assertThrows(() => rowsFromResponse(bad), HogqlError)
  }
})

interface Call {
  url: string
  init: RequestInit
}

function fakeFetch(respond: (call: Call) => Response | Promise<Response>, calls: Call[] = []): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} }
    calls.push(call)
    return Promise.resolve(respond(call))
  }) as typeof fetch
}

Deno.test("runner posts a HogQLQuery with the bearer key to the project query endpoint", async () => {
  const calls: Call[] = []
  const run = createHogqlRunner(
    { apiKey: "phx_test", projectId: "42" },
    fakeFetch(() => Response.json({ columns: ["n"], results: [[3]] }), calls),
  )
  assertEquals(await run("SELECT 3 AS n"), [{ n: 3 }])
  assertEquals(calls.length, 1)
  assertEquals(calls[0].url, "https://eu.posthog.com/api/projects/42/query/")
  assertEquals(calls[0].init.method, "POST")
  assertEquals(calls[0].init.redirect, "error")
  assertEquals((calls[0].init.headers as Record<string, string>).Authorization, "Bearer phx_test")
  assertEquals(JSON.parse(String(calls[0].init.body)), { query: { kind: "HogQLQuery", query: "SELECT 3 AS n" }, refresh: "blocking" })
})

Deno.test("runner falls back to the default host/project for malformed config", async () => {
  const calls: Call[] = []
  const run = createHogqlRunner(
    { apiKey: "k", host: "http://evil.example", projectId: "../1" },
    fakeFetch(() => Response.json({ columns: [], results: [] }), calls),
  )
  await run("SELECT 1")
  assertEquals(calls[0].url, "https://eu.posthog.com/api/projects/145688/query/")
})

Deno.test("runner refuses a write query and a missing key before any request", async () => {
  const calls: Call[] = []
  const ok = fakeFetch(() => Response.json({ columns: [], results: [] }), calls)
  await assertRejects(() => createHogqlRunner({ apiKey: "k" }, ok)("DELETE FROM events"), HogqlError, "not_read_only")
  await assertRejects(() => createHogqlRunner({ apiKey: "" }, ok)("SELECT 1"), HogqlError, "config_missing")
  assertEquals(calls.length, 0)
})

Deno.test("runner errors carry a static code and status, never the key", async () => {
  const key = "phx_secret_value"
  const cases: Array<[typeof fetch, string, number | null]> = [
    [fakeFetch(() => new Response(`bad key ${key}`, { status: 401 })), "http", 401],
    [fakeFetch(() => new Response("not json", { status: 200 })), "bad_response", null],
    [fakeFetch(() => Response.json({ error: key })), "bad_response", null],
    [(() => Promise.reject(new TypeError(`connect ${key}`))) as typeof fetch, "network", null],
    [(() => Promise.reject(new DOMException("t", "TimeoutError"))) as typeof fetch, "timeout", null],
  ]
  for (const [impl, code, http] of cases) {
    const error = await assertRejects(() => createHogqlRunner({ apiKey: key }, impl)("SELECT 1"), HogqlError)
    assertEquals(error.code, code)
    assertEquals(error.http, http)
    assert(!error.message.includes(key))
  }
})
