// Read-only PostHog HogQL client and the radar-watch queries.
//
// The client only ever sends one SELECT/WITH statement to the PostHog query
// API (POST /api/projects/:id/query/ with a HogQLQuery) using a read-only
// personal API key (Edge secret POSTHOG_RADAR_READ_KEY, scope query:read). It
// never logs the key, the URL or result values: errors carry a static code
// and the HTTP status only.
//
// Every query is anchored at an explicit instant (`at`) instead of now(), so
// all queries of one run see the same windows and a run can be replayed for
// any past hour (the rule fixtures were recorded that way). Queries return
// aggregates only: counts, unique-user counts, page keys, static reason codes
// and numeric school ids. Never distinct ids, paths or free text.
//
// Both parser_run schemas are read:
// - schema 1 (extension 0.0.50): platform 'extension', outcome ok|fallback,
//   source, reason, school_id, sample_rate.
// - schema 2 (all platforms): adds check, kind, layout and the outcomes
//   contract_ignored / suspect_empty / error; reason stays `${check}_${kind}`.
// A missing platform means the extension, a missing sample_rate means 1, and a
// missing reason is rebuilt from check + kind.

export const DEFAULT_POSTHOG_HOST = "https://eu.posthog.com"
export const DEFAULT_POSTHOG_PROJECT_ID = "145688"

export type HogqlRow = Record<string, unknown>

export type HogqlErrorCode = "not_read_only" | "config_missing" | "bad_instant" | "http" | "timeout" | "network" | "bad_response"

export class HogqlError extends Error {
  constructor(readonly code: HogqlErrorCode, readonly http: number | null = null) {
    super(`hogql ${code}${http ? ` ${http}` : ""}`)
    this.name = "HogqlError"
  }
}

const WRITE_WORDS = /\b(insert|alter|drop|truncate|delete|update|create|grant|revoke|attach|detach|optimize|rename|exchange|kill|system)\b/i

/**
 * Only a single SELECT/WITH statement: no statement separator, no comments,
 * no write keyword outside string literals. The key is read-only anyway; this
 * keeps a bad query from ever being sent.
 */
export function assertReadOnlyHogql(query: string): void {
  const q = query.trim()
  if (!/^(select|with)\b/i.test(q)) throw new HogqlError("not_read_only")
  if (q.includes(";") || q.includes("--") || q.includes("/*") || q.includes("#")) throw new HogqlError("not_read_only")
  if (WRITE_WORDS.test(q.replace(/'(?:[^'\\]|\\.)*'/g, "''"))) throw new HogqlError("not_read_only")
}

export interface HogqlConfig {
  apiKey: string | null | undefined
  host?: string | null
  projectId?: string | null
  timeoutMs?: number
}

export type HogqlRunner = (query: string) => Promise<HogqlRow[]>

function normalizeHost(host: string | null | undefined): string {
  if (host && /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(host)) return host.replace(/\/+$/, "")
  return DEFAULT_POSTHOG_HOST
}

/** Map the API's positional `results` onto `columns`. */
export function rowsFromResponse(body: unknown): HogqlRow[] {
  if (!body || typeof body !== "object") throw new HogqlError("bad_response")
  const { columns, results } = body as { columns?: unknown; results?: unknown }
  if (!Array.isArray(columns) || !Array.isArray(results)) throw new HogqlError("bad_response")
  const names = columns.map((c) => String(c))
  return results.map((r) => {
    if (!Array.isArray(r)) throw new HogqlError("bad_response")
    const row: HogqlRow = {}
    names.forEach((name, i) => {
      row[name] = r[i]
    })
    return row
  })
}

/** A runner bound to one key and project. Throws HogqlError; errors never contain secrets. */
export function createHogqlRunner(config: HogqlConfig, fetchImpl: typeof fetch = fetch): HogqlRunner {
  const host = normalizeHost(config.host)
  const project = config.projectId && /^\d{1,12}$/.test(config.projectId) ? config.projectId : DEFAULT_POSTHOG_PROJECT_ID
  const timeoutMs = config.timeoutMs ?? 25_000
  return async (query: string) => {
    assertReadOnlyHogql(query)
    if (!config.apiKey) throw new HogqlError("config_missing")
    let res: Response
    try {
      res = await fetchImpl(`${host}/api/projects/${project}/query/`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "Authorization": `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: { kind: "HogQLQuery", query }, refresh: "blocking" }),
      })
    } catch (error) {
      const timeout = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
      throw new HogqlError(timeout ? "timeout" : "network")
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new HogqlError("http", res.status)
    }
    let body: unknown
    try {
      body = await res.json()
    } catch {
      throw new HogqlError("bad_response")
    }
    return rowsFromResponse(body)
  }
}

// ── Queries ──────────────────────────────────────────────────────────────

/** `toDateTime('YYYY-MM-DD HH:MM:SS', 'UTC')` for an instant, second precision. */
export function hogqlInstant(at: Date): string {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new HogqlError("bad_instant")
  const iso = at.toISOString().slice(0, 19).replace("T", " ")
  return `toDateTime('${iso}', 'UTC')`
}

/** Platform of a parser_run: schema 1 had none (the extension). */
const PLATFORM = "coalesce(nullIf(properties.platform, ''), 'extension')"
/** A parser run that did not render our page for a reason the radar cares about (remote kills are intended). */
const FAIL = "(properties.outcome IN ('fallback', 'suspect_empty', 'error') AND coalesce(properties.source, '') != 'remote')"
/** Runs that rendered our page (ok runs are sampled, contract_ignored is not). */
const RENDERED = "(properties.outcome IN ('ok', 'contract_ignored'))"
/** Inverse sampling weight: ok runs are sampled at 0.25 per user-page-day. */
const WEIGHT = "(1 / greatest(coalesce(toFloat(properties.sample_rate), 1), 0.01))"
/** Stable reason key for both schemas: reason, else `${check}_${kind}`, else the outcome. */
const REASON =
  "coalesce(nullIf(properties.reason, ''), nullIf(concat(coalesce(properties.check, ''), '_', coalesce(properties.kind, '')), '_'), properties.outcome)"
const SCHOOL = "coalesce(toString(properties.school_id), '')"

export type WatchQueryName = "a1_spike" | "a2_school" | "a3_new_reason" | "a4_silent" | "a6_kill_reach" | "a7_native" | "f2_daily"

/** A1: per platform × page, failures of the last hour against the 7 days before it. */
export function spikeQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT platform, page,
  countIf(cur AND fail) AS f, uniqIf(distinct_id, cur AND fail) AS u, sumIf(w, cur AND rendered) AS okw,
  countIf(NOT cur AND fail) AS base_f, sumIf(w, NOT cur AND rendered) AS base_okw
FROM (
  SELECT ${PLATFORM} AS platform, properties.page AS page, distinct_id,
    timestamp >= ${t} - INTERVAL 1 HOUR AS cur, ${FAIL} AS fail, ${RENDERED} AS rendered, ${WEIGHT} AS w
  FROM events
  WHERE event = 'parser_run' AND timestamp >= ${t} - INTERVAL 7 DAY AND timestamp < ${t}
)
GROUP BY platform, page
HAVING f > 0
ORDER BY f DESC
LIMIT 500`
}

/**
 * A2: failures of the last 6 hours per platform × page × school × reason,
 * with that school's rendered volume for the page in the same window, and at
 * how many schools the same page × reason failed in the 7 days before (a
 * reason that is spread over many schools is not a per-school break; A1/A3
 * and the daily rule own it).
 */
export function schoolBreakQuery(at: Date): string {
  const t = hogqlInstant(at)
  const inner = `SELECT ${PLATFORM} AS platform, properties.page AS page, ${SCHOOL} AS school,
      ${REASON} AS reason, distinct_id, timestamp >= ${t} - INTERVAL 6 HOUR AS cur,
      ${FAIL} AS fail, ${RENDERED} AS rendered, ${WEIGHT} AS w
    FROM events
    WHERE event = 'parser_run' AND timestamp >= ${t} - INTERVAL 7 DAY AND timestamp < ${t}`
  return `SELECT c.platform AS platform, c.page AS page, c.school AS school, c.reason AS reason, c.f AS f, c.u AS u,
  coalesce(s.okw, 0) AS okw, coalesce(g.prior_schools, 0) AS prior_schools
FROM (
  SELECT platform, page, school, reason, count() AS f, uniq(distinct_id) AS u
  FROM (${inner}) WHERE cur AND fail AND school != '' GROUP BY platform, page, school, reason
) AS c
LEFT JOIN (
  SELECT platform, page, school, sum(w) AS okw
  FROM (${inner}) WHERE cur AND rendered GROUP BY platform, page, school
) AS s ON c.platform = s.platform AND c.page = s.page AND c.school = s.school
LEFT JOIN (
  SELECT platform, page, reason, uniq(school) AS prior_schools
  FROM (${inner}) WHERE NOT cur AND fail AND school != '' GROUP BY platform, page, reason
) AS g ON c.platform = g.platform AND c.page = g.page AND c.reason = g.reason
ORDER BY f DESC
LIMIT 1000`
}

/** A3: failure keys (platform × page × reason) of the last 24 hours, with how often each was seen in the 14 days before. */
export function newReasonQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT platform, page, reason,
  uniqIf(distinct_id, cur) AS u, uniqIf(school, cur AND school != '') AS schools, countIf(cur) AS f, countIf(NOT cur) AS prior
FROM (
  SELECT ${PLATFORM} AS platform, properties.page AS page, ${REASON} AS reason, ${SCHOOL} AS school, distinct_id,
    timestamp >= ${t} - INTERVAL 24 HOUR AS cur
  FROM events
  WHERE event = 'parser_run' AND ${FAIL} AND timestamp >= ${t} - INTERVAL 15 DAY AND timestamp < ${t}
)
GROUP BY platform, page, reason
HAVING u > 0
ORDER BY u DESC
LIMIT 500`
}

/** A4: parser_run volume, active extension users and active native users in the last 2 hours. */
export function silentQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT
  countIf(event = 'parser_run') AS parser_runs,
  uniqIf(distinct_id, event = 'app_active' AND properties.platform = 'extension') AS extension_users,
  uniqIf(distinct_id, properties.$lib IN ('posthog-ios', 'posthog-android')) AS native_users
FROM events
WHERE timestamp >= ${t} - INTERVAL 2 HOUR AND timestamp < ${t}
  AND (event IN ('parser_run', 'app_active') OR properties.$lib IN ('posthog-ios', 'posthog-android'))
LIMIT 1`
}

/**
 * A6: remote (kill switch) fallbacks of the last 7 days per rule id and
 * reason. Extension 0.0.50 sends no rule id; its reason is `remote:<key>`.
 */
export function killReachQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT coalesce(toString(properties.rule_id), '') AS rule_id, coalesce(properties.reason, '') AS reason,
  toString(max(timestamp)) AS last_at, count() AS n, uniq(distinct_id) AS u
FROM events
WHERE event = 'page_fallback' AND properties.source = 'remote'
  AND timestamp >= ${t} - INTERVAL 7 DAY AND timestamp < ${t}
GROUP BY rule_id, reason
ORDER BY n DESC
LIMIT 500`
}

/** A7: iOS/Android parse failures of the last hour (parser_run schema 2, or load_completed parsing codes). */
export function nativeParseQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT platform, uniq(distinct_id) AS u, count() AS n, arrayStringConcat(groupUniqArray(10)(page), ',') AS pages
FROM (
  SELECT multiIf(properties.platform IN ('ios', 'android'), properties.platform,
      properties.$lib = 'posthog-ios', 'ios', properties.$lib = 'posthog-android', 'android', 'other') AS platform,
    coalesce(nullIf(properties.page, ''), nullIf(properties.operation, ''), 'unknown') AS page, distinct_id
  FROM events
  WHERE timestamp >= ${t} - INTERVAL 1 HOUR AND timestamp < ${t}
    AND ((event = 'parser_run' AND properties.platform IN ('ios', 'android') AND ${FAIL})
      OR (event = 'load_completed' AND properties.failure_code IN ('parsing', 'parsing_error')))
)
GROUP BY platform
ORDER BY u DESC
LIMIT 10`
}

/**
 * F2 daily: per platform × page × reason over 24 hours. Failure rows carry
 * user-days and counts; the rendered row of each page (reason_key '')
 * carries the weighted rendered volume, so the rule can build the page's
 * denominator.
 */
export function dailyQuery(at: Date): string {
  const t = hogqlInstant(at)
  return `SELECT platform, page, if(fail, reason, '') AS reason_key,
  uniqIf(concat(distinct_id, '|', day), fail) AS user_days, countIf(fail) AS f, sumIf(w, NOT fail) AS okw
FROM (
  SELECT ${PLATFORM} AS platform, properties.page AS page, ${REASON} AS reason, distinct_id,
    toString(toDate(toTimeZone(timestamp, 'Europe/Copenhagen'))) AS day, ${FAIL} AS fail, ${RENDERED} AS rendered, ${WEIGHT} AS w
  FROM events
  WHERE event = 'parser_run' AND timestamp >= ${t} - INTERVAL 24 HOUR AND timestamp < ${t}
)
WHERE fail OR rendered
GROUP BY platform, page, reason_key
ORDER BY user_days DESC
LIMIT 1000`
}

export const WATCH_QUERIES: Record<WatchQueryName, (at: Date) => string> = {
  a1_spike: spikeQuery,
  a2_school: schoolBreakQuery,
  a3_new_reason: newReasonQuery,
  a4_silent: silentQuery,
  a6_kill_reach: killReachQuery,
  a7_native: nativeParseQuery,
  f2_daily: dailyQuery,
}
