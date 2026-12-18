import { assert, assertEquals } from "jsr:@std/assert@1"
import { type HogqlRow, type HogqlRunner, HogqlError } from "../_shared/posthog-hogql.ts"
import type { RadarDelivery, RadarPush, RadarPushEnv } from "../_shared/radar-webhook.ts"
import type { PriorWatchRow, RemoteRule } from "../_shared/radar-watch-rules.ts"
import { type AlertInsert, authorize, handleRadarWatch, isTransient, safeEqual, type WatchDeps, type WatchStore } from "./handler.ts"

const SERVICE = "service-role-key"
const CRON = "cron-secret"
/** Friday 12:05 Copenhagen: inside the watch window. */
const IN_WINDOW = new Date("2026-12-18T11:05:00Z")
/** Saturday. */
const OUT_OF_WINDOW = new Date("2026-12-19T11:05:00Z")

interface Harness {
  deps: WatchDeps
  pushes: Array<{ push: RadarPush | null; runStatus: string; env: RadarPushEnv }>
  inserted: AlertInsert[]
  queries: string[]
  priorSince: string[]
}

function sentDelivery(type: RadarPush["type"] | null): RadarDelivery {
  return {
    type,
    status: type ? "sent" : "skipped",
    channels: { discord: { status: "skipped", http: null }, ntfy: type ? { status: "sent", http: 200 } : { status: "skipped", http: null } },
  }
}

function harness(options: {
  env?: Record<string, string>
  now?: Date
  rows?: (query: string) => HogqlRow[]
  runner?: HogqlRunner | null
  prior?: PriorWatchRow[]
  rules?: RemoteRule[]
  store?: Partial<WatchStore>
  delivery?: (push: RadarPush | null) => RadarDelivery
} = {}): Harness {
  const env: Record<string, string> = {
    SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    RADAR_WATCH_CRON_SECRET: CRON,
    RADAR_WATCH_ENABLED: "true",
    POSTHOG_RADAR_READ_KEY: "phx_read",
    RADAR_NTFY_URL: "https://ntfy.example/topic",
    ...options.env,
  }
  const h: Harness = { pushes: [], inserted: [], queries: [], priorSince: [], deps: undefined as unknown as WatchDeps }
  const runner: HogqlRunner = (query) => {
    h.queries.push(query)
    return Promise.resolve(options.rows ? options.rows(query) : [])
  }
  h.deps = {
    retryDelayMs: 0,
    env: (name) => env[name],
    now: () => options.now ?? IN_WINDOW,
    hogql: (e) => (options.runner !== undefined ? options.runner : e("POSTHOG_RADAR_READ_KEY") ? runner : null),
    store: {
      loadPrior: (since) => {
        h.priorSince.push(since)
        return Promise.resolve(options.prior ?? [])
      },
      loadRules: () => Promise.resolve(options.rules ?? []),
      insertAlerts: (rows) => {
        h.inserted.push(...rows)
        return Promise.resolve()
      },
      ...options.store,
    },
    deliver: (push, runStatus, pushEnv) => {
      h.pushes.push({ push, runStatus, env: pushEnv })
      return Promise.resolve(options.delivery ? options.delivery(push) : sentDelivery(push?.type ?? null))
    },
  }
  return h
}

function request(path = "/radar-watch", init: { token?: string | null; body?: unknown; method?: string } = {}): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (init.token !== null) headers.Authorization = `Bearer ${init.token ?? SERVICE}`
  return new Request(`https://project.supabase.co/functions/v1${path}`, {
    method: init.method ?? "POST",
    headers,
    body: init.method === "GET" ? undefined : init.body === undefined ? "" : JSON.stringify(init.body),
  })
}

const CRON_BODY = { source: "supabase-cron" }

/** Rows that make F2 fire on fravær (the recorded Dec 18 shape) and nothing else. */
function fraværRows(query: string): HogqlRow[] {
  if (query.includes("reason_key")) {
    return [
      { platform: "extension", page: "fravaer", reason_key: "fravaer_records_partial", user_days: 29, f: 30, okw: 0 },
      { platform: "extension", page: "fravaer", reason_key: "", user_days: 0, f: 0, okw: 400 },
    ]
  }
  if (query.includes("parser_runs")) return [{ parser_runs: 219, extension_users: 655, native_users: 385 }]
  return []
}

async function body(res: Response): Promise<Record<string, unknown>> {
  return await res.json() as Record<string, unknown>
}

// ── Auth ────────────────────────────────────────────────────────────────

Deno.test("auth: service role and cron secret are accepted, anything else is 401", async () => {
  const h = harness()
  assertEquals((await handleRadarWatch(request("/radar-watch", { token: null }), h.deps)).status, 401)
  assertEquals((await handleRadarWatch(request("/radar-watch", { token: "wrong" }), h.deps)).status, 401)
  assertEquals((await handleRadarWatch(request("/radar-watch", { token: "" }), h.deps)).status, 401)
  assertEquals((await handleRadarWatch(request("/radar-watch", { method: "GET" }), h.deps)).status, 405)
  assertEquals((await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)).status, 200)
  assertEquals((await handleRadarWatch(request("/radar-watch", { token: SERVICE }), h.deps)).status, 200)
})

Deno.test("auth: the cron secret falls back to the keepalive secret; unset secrets never match", () => {
  const env = (vars: Record<string, string>) => (name: string) => vars[name]
  const req = (token: string) => new Request("https://x/", { headers: { Authorization: `Bearer ${token}` } })
  assertEquals(authorize(req("k"), env({ LECTIO_KEEPALIVE_CRON_SECRET: "k" })), "cron")
  assertEquals(authorize(req("k"), env({ RADAR_WATCH_CRON_SECRET: "r", LECTIO_KEEPALIVE_CRON_SECRET: "k" })), null)
  assertEquals(authorize(req("undefined"), env({})), null)
  assertEquals(authorize(new Request("https://x/", { headers: { Authorization: "Basic abc" } }), env({ SUPABASE_SERVICE_ROLE_KEY: "abc" })), null)
  assert(safeEqual("abc", "abc"))
  assert(!safeEqual("abc", "abd"))
  assert(!safeEqual("abc", "abcd"))
})

// ── Test push ───────────────────────────────────────────────────────────

Deno.test("?test=1 is service-role only", async () => {
  const h = harness()
  const res = await handleRadarWatch(request("/radar-watch?test=1", { token: CRON }), h.deps)
  assertEquals(res.status, 403)
  assertEquals(h.pushes.length, 0)
})

Deno.test("?test=1 sends one test push and returns per-channel status", async () => {
  const h = harness({
    env: { RADAR_WATCH_ENABLED: "false", RADAR_WEBHOOK_URL: "https://discord.example/hook" },
    delivery: () => ({
      type: "problem",
      status: "failed",
      channels: { discord: { status: "failed", http: 404 }, ntfy: { status: "sent", http: 200 } },
    }),
  })
  const res = await handleRadarWatch(request("/radar-watch?test=1"), h.deps)
  assertEquals(res.status, 200)
  const b = await body(res)
  assertEquals(b.test, true)
  assertEquals(b.ok, false)
  assertEquals(b.status, "failed")
  assertEquals(b.configured, { discord: true, ntfy: true })
  assertEquals(b.channels, { discord: { status: "failed", http: 404 }, ntfy: { status: "sent", http: 200 } })
  assertEquals(b.recorded, true)
  // One push, a warn problem so both channels format it; no HogQL query.
  assertEquals(h.pushes.length, 1)
  assertEquals(h.pushes[0].push?.type, "problem")
  assertEquals(h.pushes[0].push?.type === "problem" && h.pushes[0].push.newAlerts.map((a) => a.kind), ["radar_test"])
  assertEquals(h.pushes[0].runStatus, "test")
  assertEquals(h.pushes[0].env.webhookUrl, "https://discord.example/hook")
  assertEquals(h.queries.length, 0)
  // Recorded as one info row carrying the push outcome (drives the admin banner).
  assertEquals(h.inserted.length, 1)
  assertEquals(h.inserted[0].kind, "radar_test")
  assertEquals(h.inserted[0].severity, "info")
  assertEquals(h.inserted[0].webhook_status, "failed")
  assertEquals((h.inserted[0].details.push as Record<string, unknown>).status, "failed")
  // The response never echoes a channel URL.
  assert(!JSON.stringify(b).includes("example"))
})

Deno.test("?test=1 still answers when the row cannot be recorded", async () => {
  const h = harness({ store: { insertAlerts: () => Promise.reject(new Error("db down")) } })
  const b = await body(await handleRadarWatch(request("/radar-watch?test=1"), h.deps))
  assertEquals(b.ok, true)
  assertEquals(b.recorded, false)
})

// ── Gating ──────────────────────────────────────────────────────────────

Deno.test("disabled: cron and manual runs do nothing until RADAR_WATCH_ENABLED=true", async () => {
  const h = harness({ env: { RADAR_WATCH_ENABLED: "" }, rows: fraværRows })
  assertEquals(await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)), { ok: true, disabled: true })
  assertEquals(h.queries.length + h.pushes.length + h.inserted.length, 0)
})

Deno.test("cron outside weekdays 07-22 Copenhagen skips before querying", async () => {
  const h = harness({ now: OUT_OF_WINDOW, rows: fraværRows })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(b, { ok: true, skipped: "outside_window" })
  assertEquals(h.queries.length, 0)
  // A manual run ignores the window.
  await handleRadarWatch(request("/radar-watch", { token: SERVICE }), h.deps)
  assertEquals(h.queries.length, 7)
})

Deno.test("?dry=1 evaluates read-only: no push, no row, works while disabled", async () => {
  const h = harness({ env: { RADAR_WATCH_ENABLED: "false" }, rows: fraværRows })
  const b = await body(await handleRadarWatch(request("/radar-watch?dry=1"), h.deps))
  assertEquals(b.dry, true)
  assertEquals((b.fresh as Array<{ key: string }>).map((a) => a.key), ["client_daily:extension:fravaer:fravaer_records_partial"])
  assertEquals(h.pushes.length, 0)
  assertEquals(h.inserted.length, 0)
  assertEquals((await handleRadarWatch(request("/radar-watch?dry=1", { token: CRON }), h.deps)).status, 403)
})

// ── Runs ────────────────────────────────────────────────────────────────

Deno.test("a run pushes fresh alerts once and records them with the push outcome", async () => {
  const h = harness({ rows: fraværRows })
  const res = await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)
  const b = await body(res)
  assertEquals(res.status, 200)
  assertEquals(b.ok, true)
  assertEquals(b.answered, 7)
  assertEquals(b.errors, {})
  assertEquals(h.queries.length, 7)
  for (const q of h.queries) assert(q.includes("toDateTime('2026-12-18 11:05:00', 'UTC')"))
  // Dedupe history covers the longest cooldown (14 days).
  assertEquals(h.priorSince, ["2026-12-04T11:05:00.000Z"])
  assertEquals(h.pushes.length, 1)
  assertEquals(h.pushes[0].runStatus, "client_watch")
  const push = h.pushes[0].push
  assert(push?.type === "problem")
  assertEquals(push.newAlerts.map((a) => a.kind), ["client_daily"])
  assertEquals(h.inserted.length, 1)
  const row = h.inserted[0]
  assertEquals(row.run_id, null)
  assertEquals(row.kind, "client_daily")
  assertEquals(row.webhook_status, "sent")
  assertEquals(row.details.watch_key, "client_daily:extension:fravaer:fravaer_records_partial")
  assertEquals(row.details.source, "radar-watch")
  assertEquals((row.details.push as Record<string, unknown>).status, "sent")
})

Deno.test("a second run within the cooldown neither pushes nor records", async () => {
  const first = harness({ rows: fraværRows })
  await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), first.deps)
  const prior: PriorWatchRow[] = first.inserted.map((r) => ({
    kind: r.kind,
    watch_key: String(r.details.watch_key),
    created_at: IN_WINDOW.toISOString(),
    webhook_status: r.webhook_status,
  }))
  const second = harness({ rows: fraværRows, prior, now: new Date(IN_WINDOW.getTime() + 3600_000) })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), second.deps))
  assertEquals(b.fresh, [])
  assertEquals(b.suppressed, ["client_daily:extension:fravaer:fravaer_records_partial"])
  // deliverRadarPush(null) is a no-op; nothing recorded.
  assertEquals(second.pushes.map((p) => p.push), [null])
  assertEquals(second.inserted, [])
})

Deno.test("a quiet run pushes nothing and records nothing", async () => {
  const h = harness({ rows: (q) => (q.includes("parser_runs") ? [{ parser_runs: 219, extension_users: 655, native_users: 385 }] : []) })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(b.fresh, [])
  assertEquals(b.push, null)
  assertEquals(h.inserted, [])
})

Deno.test("info alerts are recorded but never pushed", async () => {
  const h = harness({
    rows: (q) => (q.includes("page_fallback") ? [{ rule_id: "5", reason: "remote:fravaer", last_at: "2026-12-18 10:00:00", n: 3, u: 3 }] : []),
    rules: [{ id: 5, key: "fravaer", mode: "native", updated_at: "2026-12-18T09:30:00Z" }],
  })
  await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)
  assertEquals(h.pushes.map((p) => p.push), [null])
  assertEquals(h.inserted.map((r) => [r.kind, r.severity, r.webhook_status]), [["kill_reach", "info", "skipped"]])
  assertEquals(h.inserted[0].details.push, undefined)
})

Deno.test("a missing read key raises one config alert instead of querying", async () => {
  const h = harness({ env: { POSTHOG_RADAR_READ_KEY: "" } })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(b.answered, 0)
  assertEquals(h.queries.length, 0)
  assertEquals(h.inserted.map((r) => r.details.watch_key), ["radar_watch_error:config_missing"])
  assert(h.inserted[0].title.includes("POSTHOG_RADAR_READ_KEY"))
})

Deno.test("one failing query does not stop the others and raises its own partial-failure alert", async () => {
  let a1Calls = 0
  const runner: HogqlRunner = (q) => {
    if (q.includes("base_okw")) {
      a1Calls++
      return Promise.reject(new HogqlError("http", 400))
    }
    return Promise.resolve(fraværRows(q))
  }
  const h = harness({ runner })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(b.answered, 6)
  assertEquals(b.errors, { a1_spike: "http_400" })
  // A 400 is deterministic: no retry.
  assertEquals(a1Calls, 1)
  assertEquals(h.inserted.map((r) => r.details.watch_key).sort(), [
    "client_daily:extension:fravaer:fravaer_records_partial",
    "radar_watch_error:a1_spike:http_400",
  ])
  const error = h.inserted.find((r) => r.kind === "radar_watch_error")!
  assertEquals(error.severity, "warn")
  assertEquals(error.webhook_status, "sent")
  assert(error.title.includes("a1_spike") && error.title.includes("http_400"))
  // Pushed together with the real alert in one push.
  assertEquals(h.pushes.length, 1)
  assertEquals(h.pushes[0].push?.type === "problem" && h.pushes[0].push.newAlerts.map((a) => a.kind).sort(), ["client_daily", "radar_watch_error"])
})

Deno.test("a persistently failing query alerts once per 12 h, not every hour", async () => {
  const runner: HogqlRunner = (q) => (q.includes("parser_runs") ? Promise.reject(new HogqlError("timeout")) : Promise.resolve([]))
  const first = harness({ runner })
  await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), first.deps)
  assertEquals(first.inserted.map((r) => r.details.watch_key), ["radar_watch_error:a4_silent:timeout"])
  const prior: PriorWatchRow[] = first.inserted.map((r) => ({
    kind: r.kind,
    watch_key: String(r.details.watch_key),
    created_at: IN_WINDOW.toISOString(),
    webhook_status: r.webhook_status,
  }))
  // Manual runs (no window check): 11 h and 12 h later is past 22:59 Copenhagen.
  const later = harness({ runner, prior, now: new Date(IN_WINDOW.getTime() + 11 * 3600_000) })
  const b = await body(await handleRadarWatch(request("/radar-watch"), later.deps))
  assertEquals(b.suppressed, ["radar_watch_error:a4_silent:timeout"])
  assertEquals(later.inserted, [])
  const next = harness({ runner, prior, now: new Date(IN_WINDOW.getTime() + 12 * 3600_000 + 60_000) })
  await handleRadarWatch(request("/radar-watch"), next.deps)
  assertEquals(next.inserted.map((r) => r.details.watch_key), ["radar_watch_error:a4_silent:timeout"])
})

Deno.test("a transient query failure is retried once and does not alert when the retry answers", async () => {
  let calls = 0
  const runner: HogqlRunner = (q) => {
    if (q.includes("reason_key") && calls++ === 0) return Promise.reject(new HogqlError("http", 429))
    return Promise.resolve(fraværRows(q))
  }
  const h = harness({ runner })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(calls, 2)
  assertEquals(b.answered, 7)
  assertEquals(b.errors, {})
  assertEquals(h.inserted.map((r) => r.kind), ["client_daily"])
})

Deno.test("a transient failure that persists through the retry alerts", async () => {
  let calls = 0
  const runner: HogqlRunner = (q) => {
    if (q.includes("page_fallback")) {
      calls++
      return Promise.reject(new HogqlError("http", 503))
    }
    return Promise.resolve([])
  }
  const h = harness({ runner })
  await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)
  assertEquals(calls, 2)
  assertEquals(h.inserted.map((r) => r.details.watch_key), ["radar_watch_error:a6_kill_reach:http_503"])
})

Deno.test("transient errors: 429, 5xx, network and bad bodies retry; 4xx, timeouts and config errors do not", () => {
  assert(isTransient(new HogqlError("http", 429)))
  assert(isTransient(new HogqlError("http", 502)))
  assert(isTransient(new HogqlError("network")))
  assert(isTransient(new HogqlError("bad_response")))
  assert(!isTransient(new HogqlError("http", 400)))
  assert(!isTransient(new HogqlError("http", 401)))
  assert(!isTransient(new HogqlError("timeout")))
  assert(!isTransient(new HogqlError("config_missing")))
  assert(!isTransient(new HogqlError("not_read_only")))
  assert(!isTransient(new Error("x")))
})

Deno.test("a failed insert is retried once; a second failure answers recorded:false", async () => {
  let attempts = 0
  const flaky = harness({
    rows: fraværRows,
    store: {
      insertAlerts: () => (attempts++ === 0 ? Promise.reject(new Error("blip")) : Promise.resolve()),
    },
  })
  const ok = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), flaky.deps))
  assertEquals(attempts, 2)
  assertEquals(ok.recorded, true)
  assertEquals(ok.ok, true)
  const down = harness({ rows: fraværRows, store: { insertAlerts: () => Promise.reject(new Error("db down")) } })
  const res = await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), down.deps)
  const b = await body(res)
  assertEquals(b.ok, false)
  assertEquals(b.recorded, false)
  // The push already went out; the accepted cost is a repeat next hour.
  assertEquals(down.pushes.length, 1)
})

Deno.test("all queries failing raises one radar_watch_error with the static code, not one per query", async () => {
  const h = harness({ runner: () => Promise.reject(new HogqlError("http", 401)) })
  await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)
  assertEquals(h.inserted.map((r) => r.details.watch_key), ["radar_watch_error:http_401"])
  assertEquals(h.pushes.length, 1)
})

Deno.test("without dedupe history nothing is pushed", async () => {
  const h = harness({ rows: fraværRows, store: { loadPrior: () => Promise.reject(new Error("db down")) } })
  const res = await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps)
  assertEquals(res.status, 500)
  assertEquals((await body(res)).error, "history_unavailable")
  assertEquals(h.pushes.length, 0)
  assertEquals(h.inserted.length, 0)
})

Deno.test("a failed rule load skips A6, keeps the other rules and reports A6 as blind", async () => {
  const h = harness({ rows: fraværRows, store: { loadRules: () => Promise.reject(new Error("x")) } })
  const b = await body(await handleRadarWatch(request("/radar-watch", { token: CRON, body: CRON_BODY }), h.deps))
  assertEquals(b.errors, { rules: "load_failed" })
  assertEquals(h.inserted.map((r) => r.details.watch_key).sort(), [
    "client_daily:extension:fravaer:fravaer_records_partial",
    "radar_watch_error:rules:load_failed",
  ])
})

Deno.test("index.ts wires the handler with the documented secrets only", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url))
  assert(source.includes("handleRadarWatch("))
  assert(source.includes('"POSTHOG_RADAR_READ_KEY"'))
  assert(source.includes('.is("run_id", null)'))
  // radar-watch writes only lectio_radar_alerts and never talks to Lectio.
  assert(!/lectio\.dk/i.test(source))
  assertEquals([...source.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]).sort(), [
    "extension_remote_config_rules",
    "lectio_radar_alerts",
    "lectio_radar_alerts",
  ])
  assertEquals([...source.matchAll(/\.(update|upsert|delete|rpc)\(/g)].length, 0)
})

Deno.test("deploy wiring: config.toml keeps gateway JWT verification off for radar-watch", async () => {
  // The pg_cron bearer is not a JWT; with verify_jwt on, every tick is a 401
  // at the gateway and the watch never runs (and nothing could alert).
  const config = await Deno.readTextFile(new URL("../../config.toml", import.meta.url))
  assert(/\[functions\.radar-watch\]\s*\nverify_jwt\s*=\s*false\b/.test(config), "supabase/config.toml needs [functions.radar-watch] verify_jwt = false")
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url))
  // A6 targeting needs these columns (they exist since 20261212210000).
  assert(source.includes("school_ids, browsers, min_version, max_version"))
})
