// Radar watch: pure alert rules over the HogQL rows of posthog-hogql.ts, plus
// the run window and the dedupe that decides which alerts get pushed.
//
// Every rule takes the rows of one query (recorded fixtures in the tests) and
// returns alerts; nothing here does I/O. Row values are coerced defensively:
// the query API returns numbers as numbers and toString() columns as strings,
// but a recorded or older row may differ, and a missing value counts as 0/''.
//
// Thresholds (radar plan §4, calibrated against Dec 14-18 2026 data, where
// the only failure is the known fravær contract noise, ~6 % of fravær runs):
// - A1 client_spike: last hour per platform × page, u >= 3 and
//   (rate >= 25 % or rate >= 3 × the 7-day baseline, floor 1 %). The 3×
//   branch also needs >= 5 users and rate >= 15 %: with the fravær noise
//   (baseline ~6 %) single hours reach 20 % with 3 users. Below 5 users
//   the rate must reach 50 %: ok runs are sampled (weight 4), so with 3-4
//   users one or two sampled ok runs swing the rate between 25 and 45 %.
//   A whole page breaking for those users is still ~100 % and fires.
// - A2 client_school_break: last 6 h per platform × page × school × reason,
//   u >= 2 and rate >= 50 %, and the reason failed at < 3 schools in the 7
//   days before (a widespread reason is A1/A3/daily's job, not a school's).
// - A3 client_new_reason: platform × page × reason in the last 24 h with
//   >= 3 users at >= 2 schools and no failure in the 14 days before.
// - A4 client_silent: last 2 h. parser_run silent while the extension is in
//   use (>= 40 active users and < max(3, 2 % of them) runs), or extension
//   telemetry silent while the apps are in use (>= 40 native users and
//   extension users < 10 % of them). Ratios, not the plan's absolute
//   "< 40 runs", so holidays and evenings do not fire. The parser_run check
//   starts at 08:00: before school the share is legitimately ~0. Both ratio
//   checks need users somewhere, so a total outage (PostHog ingestion or
//   every client down at once) gets its own absolute floor: weekdays
//   09:00-14:59 Copenhagen, extension + native users < 10 in 2 hours. The
//   lowest recorded school-day window is the Oct 12-16 autumn break at
//   ~70-90 users, a normal day is ~1000.
// - A6 kill_reach: a `native` rule changed 60 min - 24 h ago with no
//   page_fallback{source:'remote'} carrying its rule id (or, for 0.0.50,
//   reason `remote:<key>`) since the change. A targeted rule (school_ids,
//   a version bound or a browser subset) may legitimately reach nobody (for
//   example a 0.0.50-only rule once 0.0.51 ships), so for those the "not
//   reached" alert is info (recorded, not pushed) and says it is targeted.
//   The reached-users count is an upper bound: it sums users of the rule's
//   7-day fallback groups whose last hit is after the change.
// - A7 native_parse: iOS/Android parse failures, >= 3 users in the last hour.
//   KNOWN BLIND SPOT (Dec 18 2026): no native client sends parser_run yet,
//   and load_completed.failure_code never equals 'parsing'/'parsing_error'
//   in live data (Android sends R8-minified class names via
//   `res.error::class.simpleName`; iOS sends 'parsing_error' only for
//   LectioError.parsingError, not for ScheduleParser.DocumentError's
//   diagnostics.kind codes). A7 becomes real once native parser_run schema 2
//   ships; until then a quiet A7 says nothing about the apps.
// - radar_watch_error: the watch reports its own failures. All queries
//   failing raises one alert; any single query (or the rule load) failing
//   raises one per query × code (`radar_watch_error:<query>:<code>`), so a
//   rule that is switched off by a persistent HogQL 400, timeout or 429 is
//   never silent. 12 h cooldown.
// - F2 client_daily: 24 h per platform × page × reason, fallback user-days
//   >= 8 and rate >= 2 % of the page's runs. Fires on today's fravær noise
//   on purpose: it is a real (if mild) contract problem.

import type { RadarAlert } from "./radar-webhook.ts"
import type { HogqlRow, WatchQueryName } from "./posthog-hogql.ts"

export type WatchKind =
  | "client_spike"
  | "client_school_break"
  | "client_new_reason"
  | "client_silent"
  | "kill_reach"
  | "native_parse"
  | "client_daily"
  | "radar_watch_error"
  | "radar_test"

/** A query or input of one run that can fail (WatchQueryName or the rule load). */
export type WatchSource = WatchQueryName | "rules"

/** Every kind radar-watch writes; dedupe reads only these. */
export const WATCH_KINDS: readonly WatchKind[] = [
  "client_spike",
  "client_school_break",
  "client_new_reason",
  "client_silent",
  "kill_reach",
  "native_parse",
  "client_daily",
  "radar_watch_error",
  "radar_test",
]

export interface WatchAlert extends RadarAlert {
  kind: WatchKind
  /** Dedupe identity, stored as details.watch_key. */
  key: string
  /** The same key is not pushed again within this many hours. */
  cooldownHours: number
  details: Record<string, unknown>
}

export const THRESHOLDS = {
  spike: { minUsers: 3, minRate: 0.25, lowUserMinRate: 0.5, baselineFactor: 3, baselineFloor: 0.01, minUsersForBaseline: 5, minRateForBaseline: 0.15, cooldownHours: 6 },
  school: { minUsers: 2, minRate: 0.5, maxPriorSchools: 3, cooldownHours: 12 },
  newReason: { minUsers: 3, minSchools: 2, cooldownHours: 24 * 14 },
  silent: { minActiveUsers: 40, minRunShare: 0.02, minRuns: 3, minNativeUsers: 40, minExtensionShare: 0.1, parserRunFromHour: 8, floorUsers: 10, floorFromHour: 9, floorToHour: 14, cooldownHours: 4 },
  killReach: { graceMinutes: 60, maxAgeHours: 24, cooldownHours: 24 * 7 },
  native: { minUsers: 3, cooldownHours: 6 },
  daily: { minUserDays: 8, minRate: 0.02, cooldownHours: 20 },
  watchError: { cooldownHours: 12 },
} as const

// ── Coercion ────────────────────────────────────────────────────────────

export function num(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) ? n : 0
}

export function str(value: unknown): string {
  if (value === null || value === undefined) return ""
  return String(value)
}

const KEY_PART = /^[A-Za-z0-9:_*-]{1,80}$/
/** A page key / reason / platform as it may appear in a title, key or push: static codes only. */
export function code(value: unknown, fallback = "unknown"): string {
  const s = str(value).trim()
  return KEY_PART.test(s) ? s : fallback
}

function pct(rate: number): string {
  return `${Math.round(rate * 100)} %`
}

function rate(fail: number, rendered: number): number {
  const total = fail + rendered
  return total > 0 ? fail / total : 0
}

// ── A1 spike ────────────────────────────────────────────────────────────

export function spikeAlerts(rows: HogqlRow[]): WatchAlert[] {
  const t = THRESHOLDS.spike
  const out: WatchAlert[] = []
  for (const row of rows) {
    const f = num(row.f), u = num(row.u)
    const r = rate(f, num(row.okw))
    const base = rate(num(row.base_f), num(row.base_okw))
    const byBaseline = u >= t.minUsersForBaseline && r >= t.minRateForBaseline && r >= t.baselineFactor * Math.max(base, t.baselineFloor)
    const minRate = u < t.minUsersForBaseline ? t.lowUserMinRate : t.minRate
    if (u < t.minUsers || !(r >= minRate || byBaseline)) continue
    const platform = code(row.platform, "extension"), page = code(row.page)
    out.push({
      severity: "warn",
      kind: "client_spike",
      key: `client_spike:${platform}:${page}`,
      cooldownHours: t.cooldownHours,
      title: `Fallback-spike på ${page} (${platform}): ${u} brugere, ${pct(r)} den seneste time (normalt ${pct(base)})`,
      pages: [page],
      details: { platform, page, failures: f, users: u, rate: round(r), baseline_rate: round(base) },
    })
  }
  return out
}

// ── A2 per-school break ─────────────────────────────────────────────────

export function schoolBreakAlerts(rows: HogqlRow[]): WatchAlert[] {
  const t = THRESHOLDS.school
  const out: WatchAlert[] = []
  for (const row of rows) {
    const f = num(row.f), u = num(row.u)
    const r = rate(f, num(row.okw))
    const school = str(row.school)
    if (!/^\d{1,6}$/.test(school)) continue
    if (u < t.minUsers || r < t.minRate || num(row.prior_schools) >= t.maxPriorSchools) continue
    const platform = code(row.platform, "extension"), page = code(row.page), reason = code(row.reason)
    out.push({
      severity: "warn",
      kind: "client_school_break",
      key: `client_school_break:${platform}:${page}:${school}:${reason}`,
      cooldownHours: t.cooldownHours,
      title: `${page} fejler på skole ${school} (${platform}): ${reason}, ${u} brugere, ${pct(r)} de seneste 6 timer`,
      pages: [page],
      details: { platform, page, school_id: school, reason, failures: f, users: u, rate: round(r), prior_schools: num(row.prior_schools) },
    })
  }
  return out
}

// ── A3 new reason ───────────────────────────────────────────────────────

export function newReasonAlerts(rows: HogqlRow[]): WatchAlert[] {
  const t = THRESHOLDS.newReason
  const out: WatchAlert[] = []
  for (const row of rows) {
    const u = num(row.u), schools = num(row.schools)
    if (num(row.prior) > 0 || u < t.minUsers || schools < t.minSchools) continue
    const platform = code(row.platform, "extension"), page = code(row.page), reason = code(row.reason)
    out.push({
      severity: "warn",
      kind: "client_new_reason",
      key: `client_new_reason:${platform}:${page}:${reason}`,
      cooldownHours: t.cooldownHours,
      title: `Ny fejlårsag på ${page} (${platform}): ${reason}, ${u} brugere på ${schools} skoler (ikke set de sidste 14 dage)`,
      pages: [page],
      details: { platform, page, reason, users: u, schools, failures: num(row.f) },
    })
  }
  return out
}

// ── A4 silent ───────────────────────────────────────────────────────────

export function silentAlerts(rows: HogqlRow[], at: Date): WatchAlert[] {
  const t = THRESHOLDS.silent
  const row = rows[0]
  if (!row) return []
  const runs = num(row.parser_runs), ext = num(row.extension_users), nat = num(row.native_users)
  const details = { parser_runs: runs, extension_users: ext, native_users: nat }
  const out: WatchAlert[] = []
  const clock = copenhagenClock(at)
  const schoolHours = WEEKDAYS.includes(clock.weekday) && clock.hour >= t.floorFromHour && clock.hour <= t.floorToHour
  if (schoolHours && ext + nat < t.floorUsers) {
    out.push({
      severity: "warn",
      kind: "client_silent",
      key: "client_silent:all",
      cooldownHours: t.cooldownHours,
      title: `Al telemetri er tavs: ${ext} udvidelses- og ${nat} app-brugere de seneste 2 timer i skoletiden (PostHog eller alle klienter nede?)`,
      pages: [],
      details: { ...details, check: "all" },
    })
  } else if (nat >= t.minNativeUsers && ext < t.minExtensionShare * nat) {
    out.push({
      severity: "warn",
      kind: "client_silent",
      key: "client_silent:extension",
      cooldownHours: t.cooldownHours,
      title: `Udvidelsens telemetri er tavs: ${ext} aktive brugere mod ${nat} i apps de seneste 2 timer`,
      pages: [],
      details: { ...details, check: "extension" },
    })
  } else if (clock.hour >= t.parserRunFromHour && ext >= t.minActiveUsers && runs < Math.max(t.minRuns, t.minRunShare * ext)) {
    out.push({
      severity: "warn",
      kind: "client_silent",
      key: "client_silent:parser_run",
      cooldownHours: t.cooldownHours,
      title: `parser_run er tavs: ${runs} kørsler fra ${ext} aktive brugere de seneste 2 timer`,
      pages: [],
      details: { ...details, check: "parser_run" },
    })
  }
  return out
}

// ── A6 kill switch reach ────────────────────────────────────────────────

export interface RemoteRule {
  id: number | string
  key: string
  mode: string
  updated_at: string
  created_at?: string
  /** Targeting (absent on rows read before the columns were selected = untargeted). */
  school_ids?: unknown
  browsers?: unknown
  min_version?: string | null
  max_version?: string | null
}

/** Every extension browser the remote config knows; a rule listing all (or none) is not browser-limited. */
const ALL_BROWSERS = ["chrome", "edge", "firefox", "safari"]

/** Why a rule may legitimately reach nobody: school, version or browser targeting. Empty = untargeted. */
export function ruleTargeting(rule: RemoteRule): string[] {
  const out: string[] = []
  if (Array.isArray(rule.school_ids) && rule.school_ids.length > 0) out.push("skoler")
  if (str(rule.min_version) !== "" || str(rule.max_version) !== "") out.push("version")
  if (Array.isArray(rule.browsers) && rule.browsers.length > 0 && !ALL_BROWSERS.every((b) => (rule.browsers as unknown[]).includes(b))) {
    out.push("browser")
  }
  return out
}

export function killReachAlerts(rules: RemoteRule[], rows: HogqlRow[], at: Date): WatchAlert[] {
  const t = THRESHOLDS.killReach
  const out: WatchAlert[] = []
  for (const rule of rules) {
    if (rule.mode !== "native") continue
    const id = str(rule.id)
    const changed = Date.parse(rule.updated_at)
    if (!/^\d{1,12}$/.test(id) || !Number.isFinite(changed)) continue
    const ageMin = (at.getTime() - changed) / 60_000
    if (ageMin < t.graceMinutes || ageMin > t.maxAgeHours * 60) continue
    const key = code(rule.key, "")
    const hits = rows.filter((r) => {
      const last = Date.parse(normalizeTs(str(r.last_at)))
      const matches = str(r.rule_id) === id || (key !== "" && str(r.rule_id) === "" && str(r.reason) === `remote:${key}`)
      return matches && Number.isFinite(last) && last >= changed
    })
    const users = hits.reduce((s, r) => s + num(r.u), 0)
    const stamp = new Date(changed).toISOString()
    if (users > 0) {
      out.push({
        severity: "info",
        kind: "kill_reach",
        key: `kill_reach_ok:${id}:${stamp}`,
        cooldownHours: t.cooldownHours,
        title: `Kill switch-regel ${id} (${key || "?"}) har nået klienter (op til ${users} brugere)`,
        pages: key && key !== "*" ? [key] : [],
        details: { rule_id: id, rule_key: key, users, changed_at: stamp, reached: true },
      })
    } else {
      const targeting = ruleTargeting(rule)
      const targeted = targeting.length > 0
      out.push({
        severity: targeted ? "info" : "warn",
        kind: "kill_reach",
        key: `kill_reach:${id}:${stamp}`,
        cooldownHours: t.cooldownHours,
        title: targeted
          ? `Målrettet kill switch-regel ${id} (${key || "?"}, ${targeting.join("/")}) har ikke nået nogen klient ${Math.round(ageMin)} min efter ændringen`
          : `Kill switch-regel ${id} (${key || "?"}) har ikke nået nogen klient ${Math.round(ageMin)} min efter ændringen`,
        pages: key && key !== "*" ? [key] : [],
        details: { rule_id: id, rule_key: key, users: 0, changed_at: stamp, reached: false, age_minutes: Math.round(ageMin), targeting },
      })
    }
  }
  return out
}

/** HogQL toString(DateTime) is 'YYYY-MM-DD HH:MM:SS' in UTC; ISO strings pass through. */
function normalizeTs(value: string): string {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)) return `${value.replace(" ", "T")}Z`
  return value
}

// ── A7 native parse failures ────────────────────────────────────────────

export function nativeParseAlerts(rows: HogqlRow[]): WatchAlert[] {
  const t = THRESHOLDS.native
  const out: WatchAlert[] = []
  for (const row of rows) {
    const platform = str(row.platform)
    if (platform !== "ios" && platform !== "android") continue
    const u = num(row.u)
    if (u < t.minUsers) continue
    const pages = str(row.pages).split(",").map((p) => code(p, "")).filter(Boolean).slice(0, 10)
    out.push({
      severity: "warn",
      kind: "native_parse",
      key: `native_parse:${platform}`,
      cooldownHours: t.cooldownHours,
      title: `Parse-fejl i ${platform === "ios" ? "iOS" : "Android"}-appen: ${u} brugere den seneste time`,
      pages,
      details: { platform, users: u, events: num(row.n), pages },
    })
  }
  return out
}

// ── F2 daily ────────────────────────────────────────────────────────────

export function dailyAlerts(rows: HogqlRow[]): WatchAlert[] {
  const t = THRESHOLDS.daily
  const rendered = new Map<string, number>()
  const failed = new Map<string, number>()
  for (const row of rows) {
    const pk = `${code(row.platform, "extension")}|${code(row.page)}`
    if (str(row.reason_key) === "") rendered.set(pk, (rendered.get(pk) ?? 0) + num(row.okw))
    else failed.set(pk, (failed.get(pk) ?? 0) + num(row.user_days))
  }
  const out: WatchAlert[] = []
  for (const row of rows) {
    if (str(row.reason_key) === "") continue
    const platform = code(row.platform, "extension"), page = code(row.page), reason = code(row.reason_key)
    const pk = `${platform}|${page}`
    const userDays = num(row.user_days)
    const r = rate(userDays, (rendered.get(pk) ?? 0) + (failed.get(pk) ?? 0) - userDays)
    if (userDays < t.minUserDays || r < t.minRate) continue
    out.push({
      severity: "warn",
      kind: "client_daily",
      key: `client_daily:${platform}:${page}:${reason}`,
      cooldownHours: t.cooldownHours,
      title: `${page} (${platform}) falder tilbage til Lectio: ${reason}, ${userDays} bruger-dage, ${pct(r)} af visningerne det seneste døgn`,
      pages: [page],
      details: { platform, page, reason, user_days: userDays, failures: num(row.f), rate: round(r) },
    })
  }
  return out
}

// ── Watch self-errors ───────────────────────────────────────────────────

const ERROR_CODE = /^[a-z_]{1,24}(_\d{3})?$/

/**
 * radar-watch's own failures. Every source failing (or the read key missing)
 * is one alert; otherwise one alert per failing source × static code, so a
 * single persistently failing query cannot switch its rule off unnoticed.
 */
export function watchErrorAlerts(errors: Partial<Record<WatchSource, string>>, answered: number): WatchAlert[] {
  const cooldownHours = THRESHOLDS.watchError.cooldownHours
  const failed = (Object.entries(errors) as Array<[WatchSource, string]>).filter(([, c]) => c)
  if (failed.length === 0) return []
  if (answered === 0) {
    const all = [...new Set(failed.map(([, c]) => (ERROR_CODE.test(c) ? c : "error")))].sort().join(",").slice(0, 60) || "error"
    return [{
      severity: "warn",
      kind: "radar_watch_error",
      key: `radar_watch_error:${all}`,
      cooldownHours,
      title: all === "config_missing"
        ? "Radar-watch kan ikke læse PostHog: POSTHOG_RADAR_READ_KEY mangler"
        : `Radar-watch kan ikke læse PostHog (${all})`,
      pages: [],
      details: { errors },
    }]
  }
  return failed.sort(([a], [b]) => a.localeCompare(b)).map(([source, raw]) => {
    const c = ERROR_CODE.test(raw) ? raw : "error"
    const what = source === "rules" ? "kill switch-reglerne kunne ikke læses, A6 er slået fra" : `forespørgslen ${source} fejler, reglen er slået fra`
    return {
      severity: "warn" as const,
      kind: "radar_watch_error" as const,
      key: `radar_watch_error:${source}:${c}`,
      cooldownHours,
      title: `Radar-watch er delvist blind: ${what} (${c})`,
      pages: [],
      details: { source, code: c, answered, errors },
    }
  })
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

// ── Run window ──────────────────────────────────────────────────────────

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"]

const CPH = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", weekday: "short", hour: "2-digit", hourCycle: "h23" })

/** Copenhagen weekday (Mon..Sun) and hour of an instant. */
export function copenhagenClock(at: Date): { weekday: string; hour: number } {
  const parts = CPH.formatToParts(at)
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? ""
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? NaN)
  return { weekday, hour }
}

/** Cron runs: weekdays 07:00-22:59 Europe/Copenhagen. */
export function inWatchWindow(at: Date): boolean {
  const { weekday, hour } = copenhagenClock(at)
  return WEEKDAYS.includes(weekday) && hour >= 7 && hour <= 22
}

// ── Dedupe ──────────────────────────────────────────────────────────────

export interface PriorWatchRow {
  kind: string
  watch_key: string | null
  created_at: string
  webhook_status: string
}

export interface WatchDecision {
  /** New alerts: record them, and push the warn+ ones. */
  fresh: WatchAlert[]
  /** Alerts held back because the same key fired within its cooldown. */
  suppressed: WatchAlert[]
}

/**
 * An alert is fresh unless its key was recorded within its cooldown. One
 * retry: if the only row in the cooldown failed to push, the alert is fresh
 * again; after a second failed row the admin page is the record.
 */
export function dedupeWatchAlerts(alerts: WatchAlert[], prior: PriorWatchRow[], at: Date): WatchDecision {
  const fresh: WatchAlert[] = []
  const suppressed: WatchAlert[] = []
  const seen = new Set<string>()
  for (const alert of alerts) {
    if (seen.has(alert.key)) continue
    seen.add(alert.key)
    const since = at.getTime() - alert.cooldownHours * 3600_000
    const recent = prior.filter((p) => p.watch_key === alert.key && Date.parse(p.created_at) >= since)
    const retry = recent.length === 1 && recent[0].webhook_status === "failed" && alert.severity !== "info"
    if (recent.length === 0 || retry) fresh.push(alert)
    else suppressed.push(alert)
  }
  return { fresh, suppressed }
}

/** The longest cooldown: how far back dedupe must read. */
export const MAX_COOLDOWN_HOURS = Math.max(...Object.values(THRESHOLDS).map((t) => t.cooldownHours))
