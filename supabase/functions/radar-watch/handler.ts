// radar-watch request handling, free of Deno.serve and supabase-js so it can
// be tested with fakes (handler.test.ts). index.ts wires the real store.
//
// Modes (POST only):
// - cron (body {"source":"supabase-cron"}, cron bearer or service role):
//   inert unless RADAR_WATCH_ENABLED=true; outside weekdays 07-22
//   Copenhagen it returns skipped/outside_window without querying anything.
// - manual (service role or cron bearer, no source): one evaluation now,
//   same as cron but without the window check.
// - ?dry=1 (service role only): evaluates and returns the alerts it would
//   raise; writes nothing, pushes nothing, works while disabled.
// - ?test=1 (service role only): sends one test push to every configured
//   channel and returns each channel's status (admin "Send testpush" button).
//   Works while disabled. Records one info row `radar_test`.
//
// Pushes go through deliverRadarPush (radar-webhook.ts), at most one per run
// with all fresh warn+ alerts.
//
// Self-monitoring: a query that fails with a transient error (429, 5xx,
// network, bad body) is retried once; if it still fails, the run raises
// radar_watch_error:<query>:<code> (watchErrorAlerts), so one broken query
// cannot switch its rule off silently. A failed insert is retried once; if
// it still fails the run answers ok:false/recorded:false and the next run,
// finding no prior row, pushes the same alerts again (at most hourly until
// the DB recovers). That repeat is accepted on purpose: dropping a push is
// worse than repeating one, and a DB outage long enough to matter shows up
// in the admin page and the other functions. Responses and logs carry counts, kinds, keys
// and HTTP statuses only: never a URL, key or secret.

import { type HogqlRow, type HogqlRunner, HogqlError, WATCH_QUERIES, type WatchQueryName } from "../_shared/posthog-hogql.ts"
import {
  type RadarDelivery,
  type RadarPush,
  type RadarPushEnv,
  deliverRadarPush,
  pushDetails,
  shouldNotify,
} from "../_shared/radar-webhook.ts"
import {
  dailyAlerts,
  dedupeWatchAlerts,
  inWatchWindow,
  killReachAlerts,
  MAX_COOLDOWN_HOURS,
  nativeParseAlerts,
  newReasonAlerts,
  type PriorWatchRow,
  type RemoteRule,
  schoolBreakAlerts,
  silentAlerts,
  spikeAlerts,
  type WatchAlert,
  watchErrorAlerts,
  type WatchSource,
} from "../_shared/radar-watch-rules.ts"

/** Run status passed to the push formatter (shown as "Run status: client_watch"). */
export const WATCH_RUN_STATUS = "client_watch"

export interface AlertInsert {
  run_id: null
  severity: WatchAlert["severity"]
  kind: string
  title: string
  pages: string[]
  details: Record<string, unknown>
  webhook_status: RadarDelivery["status"]
}

export interface WatchStore {
  /** radar-watch's own alert rows (WATCH_KINDS) created at or after `sinceIso`. */
  loadPrior(sinceIso: string): Promise<PriorWatchRow[]>
  /** Remote-config rules changed at or after `sinceIso`. */
  loadRules(sinceIso: string): Promise<RemoteRule[]>
  insertAlerts(rows: AlertInsert[]): Promise<void>
}

export interface WatchDeps {
  env: (name: string) => string | undefined
  now: () => Date
  store: WatchStore
  /** Builds the HogQL runner; null when the read key is missing. */
  hogql: (env: (name: string) => string | undefined) => HogqlRunner | null
  deliver?: (push: RadarPush | null, runStatus: string, env: RadarPushEnv) => Promise<RadarDelivery>
  /** Pause before retrying a transient query or insert failure (default 1500 ms; tests pass 0). */
  retryDelayMs?: number
}

const DEFAULT_RETRY_DELAY_MS = 1500

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

/**
 * Worth one retry: rate limits, server errors, network and unparsable
 * bodies. Not a 4xx (the query or key is wrong and stays wrong), not a
 * timeout (a retry would double a 25 s query past the cron's 60 s budget).
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof HogqlError)) return false
  if (error.code === "network" || error.code === "bad_response") return true
  return error.code === "http" && error.http !== null && (error.http === 429 || error.http >= 500)
}

async function withRetry<T>(run: () => Promise<T>, retry: (error: unknown) => boolean, delayMs: number): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!retry(error)) throw error
    await sleep(delayMs)
    return await run()
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

/** Constant-time string compare (length leaks, content does not). */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

export type Caller = "service" | "cron" | null

export function authorize(req: Request, env: (name: string) => string | undefined): Caller {
  const header = req.headers.get("authorization") ?? ""
  if (!header.startsWith("Bearer ")) return null
  const token = header.slice(7)
  if (!token) return null
  const service = env("SUPABASE_SERVICE_ROLE_KEY")
  if (service && safeEqual(token, service)) return "service"
  const cron = env("RADAR_WATCH_CRON_SECRET") || env("LECTIO_KEEPALIVE_CRON_SECRET")
  if (cron && safeEqual(token, cron)) return "cron"
  return null
}

function pushEnv(env: (name: string) => string | undefined): RadarPushEnv {
  return { webhookUrl: env("RADAR_WEBHOOK_URL"), ntfyUrl: env("RADAR_NTFY_URL"), adminUrl: env("RADAR_ADMIN_URL") }
}

function errorCode(error: unknown): string {
  if (error instanceof HogqlError) return error.http ? `${error.code}_${error.http}` : error.code
  return "error"
}

export interface Evaluation {
  alerts: WatchAlert[]
  errors: Partial<Record<WatchSource, string>>
  /** Queries that answered. */
  answered: number
}

/** Run every query (in parallel, each failure isolated) and every rule. */
export async function evaluate(
  at: Date,
  runner: HogqlRunner | null,
  store: WatchStore,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
): Promise<Evaluation> {
  const errors: Evaluation["errors"] = {}
  const names = Object.keys(WATCH_QUERIES) as WatchQueryName[]
  const rows: Partial<Record<WatchQueryName, HogqlRow[]>> = {}
  if (!runner) {
    for (const n of names) errors[n] = "config_missing"
  } else {
    const settled = await Promise.allSettled(names.map((n) => withRetry(() => runner(WATCH_QUERIES[n](at)), isTransient, retryDelayMs)))
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") rows[names[i]] = s.value
      else errors[names[i]] = errorCode(s.reason)
    })
  }
  let rules: RemoteRule[] = []
  if (rows.a6_kill_reach) {
    try {
      rules = await store.loadRules(new Date(at.getTime() - 25 * 3600_000).toISOString())
    } catch {
      errors.rules = "load_failed"
    }
  }
  const alerts = [
    ...spikeAlerts(rows.a1_spike ?? []),
    ...schoolBreakAlerts(rows.a2_school ?? []),
    ...newReasonAlerts(rows.a3_new_reason ?? []),
    ...silentAlerts(rows.a4_silent ?? [], at),
    ...(rows.a6_kill_reach ? killReachAlerts(rules, rows.a6_kill_reach, at) : []),
    ...nativeParseAlerts(rows.a7_native ?? []),
    ...dailyAlerts(rows.f2_daily ?? []),
  ]
  const answered = Object.keys(rows).length
  alerts.push(...watchErrorAlerts(errors, answered))
  return { alerts, errors, answered }
}

function summary(a: WatchAlert) {
  return { kind: a.kind, severity: a.severity, key: a.key, title: a.title, pages: a.pages }
}

async function runTestPush(deps: WatchDeps, at: Date): Promise<Response> {
  const env = pushEnv(deps.env)
  const alert: WatchAlert = {
    severity: "warn",
    kind: "radar_test",
    key: `radar_test:${at.toISOString()}`,
    cooldownHours: 0,
    title: "Testpush fra radar-watch (ingen fejl, kun en test af kanalerne)",
    pages: [],
    details: {},
  }
  const push: RadarPush = { type: "problem", alerts: [alert], newAlerts: [alert], context: [] }
  const delivery = await (deps.deliver ?? deliverRadarPush)(push, "test", env)
  const details = pushDetails(delivery)
  let recorded = true
  try {
    await deps.store.insertAlerts([{
      run_id: null,
      severity: "info",
      kind: "radar_test",
      title: alert.title,
      pages: [],
      details: { source: "radar-watch", watch_key: alert.key, push: details },
      webhook_status: delivery.status,
    }])
  } catch {
    recorded = false
  }
  console.log("radar-watch: test push", {
    status: delivery.status,
    discord: delivery.channels.discord.status,
    discord_http: delivery.channels.discord.http,
    ntfy: delivery.channels.ntfy.status,
    ntfy_http: delivery.channels.ntfy.http,
  })
  return json({
    ok: delivery.status === "sent",
    test: true,
    status: delivery.status,
    configured: { discord: !!env.webhookUrl, ntfy: !!env.ntfyUrl },
    channels: details.channels,
    recorded,
  })
}

export async function handleRadarWatch(req: Request, deps: WatchDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
  const caller = authorize(req, deps.env)
  if (!caller) return json({ error: "Unauthorized" }, 401)
  const url = new URL(req.url)
  const test = url.searchParams.get("test") === "1"
  const dry = url.searchParams.get("dry") === "1"
  if ((test || dry) && caller !== "service") return json({ error: "Forbidden" }, 403)

  const at = deps.now()
  if (test) return await runTestPush(deps, at)

  let source = "manual"
  try {
    const body = await req.json() as { source?: unknown }
    if (body?.source === "supabase-cron") source = "cron"
  } catch { /* empty body = manual */ }

  if (!dry && deps.env("RADAR_WATCH_ENABLED") !== "true") return json({ ok: true, disabled: true })
  if (source === "cron" && !inWatchWindow(at)) return json({ ok: true, skipped: "outside_window" })

  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  const evaluation = await evaluate(at, deps.hogql(deps.env), deps.store, retryDelayMs)

  let prior: PriorWatchRow[]
  try {
    prior = await deps.store.loadPrior(new Date(at.getTime() - MAX_COOLDOWN_HOURS * 3600_000).toISOString())
  } catch {
    // Without the history we cannot dedupe; pushing anyway would repeat every hour.
    return json({ ok: false, error: "history_unavailable", errors: evaluation.errors }, 500)
  }
  const decision = dedupeWatchAlerts(evaluation.alerts, prior, at)
  const result = {
    at: at.toISOString(),
    source,
    answered: evaluation.answered,
    errors: evaluation.errors,
    fresh: decision.fresh.map(summary),
    suppressed: decision.suppressed.map((a) => a.key),
  }
  if (dry) return json({ ok: true, dry: true, ...result })

  const notify = decision.fresh.filter(shouldNotify)
  const push: RadarPush | null = notify.length ? { type: "problem", alerts: notify, newAlerts: notify, context: [] } : null
  const delivery = await (deps.deliver ?? deliverRadarPush)(push, WATCH_RUN_STATUS, pushEnv(deps.env))
  const details = push ? pushDetails(delivery) : null
  const rows: AlertInsert[] = decision.fresh.map((a) => {
    const pushed = push !== null && shouldNotify(a)
    return {
      run_id: null,
      severity: a.severity,
      kind: a.kind,
      title: a.title.slice(0, 300),
      pages: a.pages,
      details: { ...a.details, source: "radar-watch", watch_key: a.key, at: result.at, ...(pushed ? { push: details } : {}) },
      webhook_status: pushed ? delivery.status : "skipped",
    }
  })
  let recorded = true
  if (rows.length) {
    try {
      await withRetry(() => deps.store.insertAlerts(rows), () => true, retryDelayMs)
    } catch {
      recorded = false
    }
  }
  console.log("radar-watch: run", {
    source,
    answered: evaluation.answered,
    errors: Object.keys(evaluation.errors).length,
    error_sources: Object.keys(evaluation.errors).sort().join(","),
    fresh: decision.fresh.length,
    suppressed: decision.suppressed.length,
    push: push ? delivery.status : null,
    recorded,
  })
  return json({ ok: recorded, ...result, push: details, recorded })
}
