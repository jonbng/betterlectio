import { assert, assertEquals } from "jsr:@std/assert@1"
import { type HogqlRow, rowsFromResponse, type WatchQueryName } from "./posthog-hogql.ts"
import {
  code,
  copenhagenClock,
  dailyAlerts,
  dedupeWatchAlerts,
  inWatchWindow,
  killReachAlerts,
  MAX_COOLDOWN_HOURS,
  nativeParseAlerts,
  newReasonAlerts,
  num,
  type PriorWatchRow,
  ruleTargeting,
  schoolBreakAlerts,
  silentAlerts,
  spikeAlerts,
  type WatchAlert,
  watchErrorAlerts,
} from "./radar-watch-rules.ts"
import { alertKeys, formatNtfyMessage, shouldNotify } from "./radar-webhook.ts"

// ── Recorded data ───────────────────────────────────────────────────────
// testdata/radar-watch-recorded.json: every radar-watch query (except A6:
// no kill-switch rule exists yet) recorded read-only for every weekday hour
// 07-22 Copenhagen, Dec 14-18 2026, in PostHog's {columns, results} shape.
// Known state in that data: the fravær contract noise
// (fravaer_records_partial ~6 % of fravær runs, fravaer_records_empty from
// Dec 15), parser_run starting Dec 13, and extension telemetry going silent
// from ~17:15 Copenhagen on Dec 18.

type Recorded = Record<string, Record<Exclude<WatchQueryName, "a6_kill_reach">, HogqlRow[]>>

const RECORDED: Recorded = await (async () => {
  const raw = JSON.parse(await Deno.readTextFile(new URL("./testdata/radar-watch-recorded.json", import.meta.url))) as {
    instants: Record<string, Record<string, unknown>>
  }
  const out: Recorded = {}
  for (const [at, queries] of Object.entries(raw.instants)) {
    out[at] = Object.fromEntries(Object.entries(queries).map(([q, body]) => [q, rowsFromResponse(body)])) as Recorded[string]
  }
  return out
})()

const INSTANTS = Object.keys(RECORDED).sort()
/** The extension telemetry outage of Dec 18 evening (from 17:15 Copenhagen). */
const OUTAGE = (at: string) => at >= "2026-12-18T17:05:00Z"
/** "Current" data: the last two recorded days. */
const CURRENT = (at: string) => at >= "2026-12-17T00:00:00Z"

function keys(alerts: WatchAlert[]): string[] {
  return alerts.map((a) => a.key).sort()
}

Deno.test("recorded fixture covers 80 weekday hours", () => {
  assertEquals(INSTANTS.length, 80)
  for (const at of INSTANTS) assert(inWatchWindow(new Date(at)), at)
})

Deno.test("A1 spike stays silent on every recorded hour, fravær noise included", () => {
  let fraværHours = 0
  for (const at of INSTANTS) {
    const rows = RECORDED[at].a1_spike
    if (rows.some((r) => r.page === "fravaer" && num(r.u) >= 3)) fraværHours++
    assertEquals(keys(spikeAlerts(rows)), [], at)
  }
  // The data does hold hours with >= 3 failing fravær users (up to 20 %).
  assert(fraværHours >= 10, `only ${fraværHours} noisy hours`)
})

Deno.test("A2 school break stays silent on every recorded hour", () => {
  for (const at of INSTANTS) assertEquals(keys(schoolBreakAlerts(RECORDED[at].a2_school)), [], at)
})

Deno.test("A3 new reason: silent on current data, fired only on the two real first appearances", () => {
  const fired = new Map<string, string>()
  for (const at of INSTANTS) {
    for (const a of newReasonAlerts(RECORDED[at].a3_new_reason)) if (!fired.has(a.key)) fired.set(a.key, at)
    if (CURRENT(at)) assertEquals(keys(newReasonAlerts(RECORDED[at].a3_new_reason)), [], at)
  }
  // fravaer_records_partial: parser_run went live on Dec 13; fravaer_records_empty first seen Dec 15-16.
  assertEquals([...fired.keys()].sort(), [
    "client_new_reason:extension:fravaer:fravaer_records_empty",
    "client_new_reason:extension:fravaer:fravaer_records_partial",
  ])
  assert(fired.get("client_new_reason:extension:fravaer:fravaer_records_partial")!.startsWith("2026-12-14"))
  assert(fired.get("client_new_reason:extension:fravaer:fravaer_records_empty")!.startsWith("2026-12-16"))
})

Deno.test("A4 silent: quiet on normal hours, fires on the recorded Dec 18 extension outage", () => {
  for (const at of INSTANTS) {
    const alerts = silentAlerts(RECORDED[at].a4_silent, new Date(at))
    if (OUTAGE(at) && at !== "2026-12-18T17:05:00Z") {
      assertEquals(keys(alerts), ["client_silent:extension"], at)
    } else if (!OUTAGE(at)) {
      assertEquals(keys(alerts), [], at)
    }
  }
})

Deno.test("A7 native parse stays silent on every recorded hour", () => {
  for (const at of INSTANTS) assertEquals(keys(nativeParseAlerts(RECORDED[at].a7_native)), [], at)
})

Deno.test("F2 daily flags the fravær contract issue on current data, and nothing else", () => {
  for (const at of INSTANTS) {
    for (const a of dailyAlerts(RECORDED[at].f2_daily)) {
      assertEquals(a.key, "client_daily:extension:fravaer:fravaer_records_partial", at)
    }
  }
  const midday = dailyAlerts(RECORDED["2026-12-18T11:05:00Z"].f2_daily)
  assertEquals(keys(midday), ["client_daily:extension:fravaer:fravaer_records_partial"])
  const a = midday[0]
  assert(num(a.details.user_days) >= 8)
  assert(num(a.details.rate) >= 0.02 && num(a.details.rate) < 0.25)
  assertEquals(a.severity, "warn")
  assertEquals(a.pages, ["fravaer"])
  // fravaer_records_empty never reaches 8 user-days a day.
  for (const at of INSTANTS) assert(!keys(dailyAlerts(RECORDED[at].f2_daily)).some((k) => k.endsWith("_empty")), at)
})

// ── Synthetic positives ─────────────────────────────────────────────────

Deno.test("A1 fires on a broken page (high rate) and on a 3× baseline jump", () => {
  const broken = spikeAlerts([{ platform: "extension", page: "opgaver", f: 12, u: 11, okw: 8, base_f: 10, base_okw: 3000 }])
  assertEquals(keys(broken), ["client_spike:extension:opgaver"])
  assertEquals(broken[0].severity, "warn")
  assert(broken[0].title.includes("opgaver") && broken[0].title.includes("60 %"))
  // 18 % now vs 2 % normally: below 25 % but 9× baseline with 6 users.
  assertEquals(keys(spikeAlerts([{ platform: "extension", page: "lektier", f: 9, u: 6, okw: 41, base_f: 20, base_okw: 980 }])), [
    "client_spike:extension:lektier",
  ])
  // Schema 1 rows (platform missing) are the extension.
  assertEquals(keys(spikeAlerts([{ platform: null, page: "karakterer", f: 5, u: 5, okw: 0, base_f: 0, base_okw: 100 }])), [
    "client_spike:extension:karakterer",
  ])
})

Deno.test("A1 stays silent below the user floor and on the baseline branch with few users", () => {
  assertEquals(spikeAlerts([{ platform: "extension", page: "opgaver", f: 2, u: 2, okw: 0, base_f: 0, base_okw: 100 }]), [])
  // 20 % vs 6.8 % baseline with 3 users: the noisiest recorded fravær hour.
  assertEquals(spikeAlerts([{ platform: "extension", page: "fravaer", f: 3, u: 3, okw: 12, base_f: 140, base_okw: 1900 }]), [])
})

Deno.test("A1 with 3-4 users needs 50 %: one or two sampled ok runs are noise, a whole broken page is not", () => {
  // 3 failures vs one sampled ok run (weight 4): 43 %, silent.
  assertEquals(spikeAlerts([{ platform: "extension", page: "lektier", f: 3, u: 3, okw: 4, base_f: 5, base_okw: 900 }]), [])
  // 4 users, 4 failures vs two sampled ok runs: 33 %, silent.
  assertEquals(spikeAlerts([{ platform: "extension", page: "lektier", f: 4, u: 4, okw: 8, base_f: 5, base_okw: 900 }]), [])
  // The page is broken for all 3 users of a quiet hour: 100 %, fires.
  assertEquals(keys(spikeAlerts([{ platform: "extension", page: "lektier", f: 3, u: 3, okw: 0, base_f: 5, base_okw: 900 }])), [
    "client_spike:extension:lektier",
  ])
  // 5+ users keep the 25 % floor: 6 failures vs 16 weighted ok runs = 27 %, fires.
  assertEquals(keys(spikeAlerts([{ platform: "extension", page: "lektier", f: 6, u: 5, okw: 16, base_f: 5, base_okw: 900 }])), [
    "client_spike:extension:lektier",
  ])
})

Deno.test("A2 fires on a per-school break of a reason that is not widespread", () => {
  const alerts = schoolBreakAlerts([
    { platform: "extension", page: "skema", school: "523", reason: "skema_bricks_empty", f: 4, u: 3, okw: 2, prior_schools: 0 },
  ])
  assertEquals(keys(alerts), ["client_school_break:extension:skema:523:skema_bricks_empty"])
  assert(alerts[0].title.includes("skole 523"))
  // Widespread reason, low rate, one user, or a non-numeric school: silent.
  assertEquals(schoolBreakAlerts([
    { platform: "extension", page: "fravaer", school: "305", reason: "fravaer_records_partial", f: 3, u: 3, okw: 0, prior_schools: 37 },
    { platform: "extension", page: "skema", school: "523", reason: "x_empty", f: 2, u: 2, okw: 20, prior_schools: 0 },
    { platform: "extension", page: "skema", school: "523", reason: "x_empty", f: 1, u: 1, okw: 0, prior_schools: 0 },
    { platform: "extension", page: "skema", school: "../1", reason: "x_empty", f: 5, u: 5, okw: 0, prior_schools: 0 },
  ]), [])
})

Deno.test("A3 fires on a never-seen reason with >= 3 users at >= 2 schools", () => {
  assertEquals(keys(newReasonAlerts([
    { platform: "ios", page: "fravaer", reason: "fravaer_holds_missing", u: 4, schools: 3, f: 4, prior: 0 },
    { platform: "extension", page: "opgaver", reason: "opgaver_rows_partial", u: 5, schools: 1, f: 5, prior: 0 },
    { platform: "extension", page: "opgaver", reason: "opgaver_rows_empty", u: 9, schools: 4, f: 9, prior: 2 },
  ])), ["client_new_reason:ios:fravaer:fravaer_holds_missing"])
})

Deno.test("A4 fires when parser_run is silent during the school day, not before 08:00", () => {
  const rows = [{ parser_runs: 2, extension_users: 400, native_users: 300 }]
  assertEquals(keys(silentAlerts(rows, new Date("2026-12-16T09:05:00Z"))), ["client_silent:parser_run"])
  // 07:05 Copenhagen: the window is 05-07, when parser runs are legitimately ~0.
  assertEquals(silentAlerts(rows, new Date("2026-12-16T06:05:00Z")), [])
  // Holiday / night: few users anywhere, nothing fires.
  assertEquals(silentAlerts([{ parser_runs: 0, extension_users: 12, native_users: 20 }], new Date("2026-12-23T10:05:00Z")), [])
  assertEquals(silentAlerts([], new Date("2026-12-16T09:05:00Z")), [])
})

Deno.test("A4 total silence: an absolute floor in weekday school hours catches a full outage", () => {
  const dead = [{ parser_runs: 0, extension_users: 2, native_users: 3 }]
  // Wednesday 11:05 Copenhagen: neither ratio check can fire (no users anywhere), the floor does.
  const alerts = silentAlerts(dead, new Date("2026-12-16T10:05:00Z"))
  assertEquals(keys(alerts), ["client_silent:all"])
  assertEquals(alerts[0].severity, "warn")
  assertEquals(alerts[0].details.check, "all")
  // Zero rows' worth of data still comes back as one all-zero aggregate row.
  assertEquals(keys(silentAlerts([{ parser_runs: 0, extension_users: 0, native_users: 0 }], new Date("2026-12-16T13:05:00Z"))), ["client_silent:all"])
  // Outside 09:00-14:59 Copenhagen (08:05, 15:05) or at the weekend: no floor.
  assertEquals(silentAlerts(dead, new Date("2026-12-16T07:05:00Z")), [])
  assertEquals(silentAlerts(dead, new Date("2026-12-16T14:05:00Z")), [])
  assertEquals(silentAlerts(dead, new Date("2026-12-19T10:05:00Z")), [])
  // CEST: 09:05 Copenhagen is 07:05 UTC.
  assertEquals(keys(silentAlerts(dead, new Date("2026-06-17T07:05:00Z"))), ["client_silent:all"])
  // The autumn-break low (~70-90 users per 2 h) and a 10-user hour stay quiet.
  assertEquals(silentAlerts([{ parser_runs: 20, extension_users: 41, native_users: 29 }], new Date("2026-10-14T09:05:00Z")), [])
  assertEquals(silentAlerts([{ parser_runs: 2, extension_users: 4, native_users: 6 }], new Date("2026-12-16T10:05:00Z")), [])
  // An extension-only outage still reports as the extension check, not "all".
  assertEquals(keys(silentAlerts([{ parser_runs: 0, extension_users: 1, native_users: 385 }], new Date("2026-12-16T10:05:00Z"))), [
    "client_silent:extension",
  ])
})

Deno.test("A4 floor never fires on the recorded school hours", () => {
  for (const at of INSTANTS) {
    if (OUTAGE(at)) continue
    assert(!keys(silentAlerts(RECORDED[at].a4_silent, new Date(at))).includes("client_silent:all"), at)
  }
})

Deno.test("A6 kill reach: warns when a native rule reached nobody after 60 min, records reach otherwise", () => {
  const at = new Date("2026-12-18T11:00:00Z")
  const rules = [
    { id: 7, key: "fravaer", mode: "native", updated_at: "2026-12-18T09:30:00+00:00" },
    { id: 8, key: "opgaver", mode: "native", updated_at: "2026-12-18T09:00:00+00:00" },
    { id: 9, key: "lektier", mode: "native", updated_at: "2026-12-18T10:30:00+00:00" }, // too young
    { id: 10, key: "skema", mode: "enabled", updated_at: "2026-12-18T09:00:00+00:00" }, // not a kill
    { id: 11, key: "beskeder", mode: "native", updated_at: "2026-12-16T09:00:00+00:00" }, // too old
    { id: 12, key: "karakterer", mode: "native", updated_at: "2026-12-18T09:00:00+00:00" },
  ]
  const rows = [
    // Rule 8 reached through its rule id (0.0.51+).
    { rule_id: "8", reason: "remote:opgaver", last_at: "2026-12-18 09:20:00", n: 5, u: 4 },
    // Rule 12 reached by an 0.0.50 client (no rule id, reason remote:<key>).
    { rule_id: "", reason: "remote:karakterer", last_at: "2026-12-18 10:00:00", n: 1, u: 1 },
    // An older hit of rule 7's key before its last change does not count.
    { rule_id: "", reason: "remote:fravaer", last_at: "2026-12-18 09:00:00", n: 3, u: 3 },
  ]
  const alerts = killReachAlerts(rules, rows, at)
  const warn = alerts.filter((a) => a.severity === "warn")
  assertEquals(keys(warn), ["kill_reach:7:2026-12-18T09:30:00.000Z"])
  assert(warn[0].title.includes("90 min"))
  assertEquals(keys(alerts.filter((a) => a.severity === "info")), [
    "kill_reach_ok:12:2026-12-18T09:00:00.000Z",
    "kill_reach_ok:8:2026-12-18T09:00:00.000Z",
  ])
  assertEquals(killReachAlerts([], rows, at), [])
})

Deno.test("A6 kill reach: a targeted rule that reached nobody is info and says it is targeted", () => {
  const at = new Date("2026-12-18T15:00:00Z")
  const base = { mode: "native", updated_at: "2026-12-18T13:07:32.623536+00:00" }
  const rules = [
    // The live prod rule shape: version-pinned to 0.0.50, chrome + edge only.
    { ...base, id: 3, key: "beskeder-compose", school_ids: [], browsers: ["chrome", "edge"], min_version: "0.0.50", max_version: "0.0.50" },
    { ...base, id: 4, key: "skema", school_ids: [523], browsers: [], min_version: null, max_version: null },
    { ...base, id: 5, key: "fravaer", school_ids: [], browsers: ["chrome", "edge", "firefox", "safari"], min_version: null, max_version: null },
    { ...base, id: 6, key: "opgaver", school_ids: [], browsers: [], min_version: null, max_version: null },
  ]
  const alerts = killReachAlerts(rules, [], at)
  const by = new Map(alerts.map((a) => [a.details.rule_id, a]))
  assertEquals(by.get("3")!.severity, "info")
  assertEquals(by.get("3")!.details.targeting, ["version", "browser"])
  assert(by.get("3")!.title.startsWith("Målrettet") && by.get("3")!.title.includes("version/browser"))
  assertEquals(by.get("4")!.severity, "info")
  assertEquals(by.get("4")!.details.targeting, ["skoler"])
  // All four browsers, no schools, no versions: untargeted, so a miss is a real warning.
  assertEquals(by.get("5")!.severity, "warn")
  assertEquals(by.get("6")!.severity, "warn")
  assertEquals(by.get("6")!.details.targeting, [])
  // Info alerts are recorded, never pushed.
  assertEquals(alerts.filter(shouldNotify).map((a) => a.details.rule_id).sort(), ["5", "6"])
})

Deno.test("ruleTargeting tolerates rows without the targeting columns", () => {
  assertEquals(ruleTargeting({ id: 1, key: "x", mode: "native", updated_at: "2026-12-18T00:00:00Z" }), [])
  assertEquals(ruleTargeting({ id: 1, key: "x", mode: "native", updated_at: "", school_ids: null, browsers: "chrome", min_version: "" }), [])
  assertEquals(ruleTargeting({ id: 1, key: "x", mode: "native", updated_at: "", max_version: "0.0.51" }), ["version"])
})

Deno.test("watch errors: all failing is one alert, a partial failure is one alert per source and code", () => {
  assertEquals(watchErrorAlerts({}, 7), [])
  const all = watchErrorAlerts({ a1_spike: "http_401", a2_school: "http_401", f2_daily: "timeout" }, 0)
  assertEquals(keys(all), ["radar_watch_error:http_401,timeout"])
  assertEquals(keys(watchErrorAlerts({ a1_spike: "config_missing" }, 0)), ["radar_watch_error:config_missing"])
  const partial = watchErrorAlerts({ a4_silent: "timeout", a1_spike: "http_400", rules: "load_failed" }, 5)
  assertEquals(partial.map((a) => a.key), [
    "radar_watch_error:a1_spike:http_400",
    "radar_watch_error:a4_silent:timeout",
    "radar_watch_error:rules:load_failed",
  ])
  for (const a of partial) {
    assertEquals(a.severity, "warn")
    assertEquals(a.kind, "radar_watch_error")
    assertEquals(a.cooldownHours, 12)
    assert(shouldNotify(a))
  }
  assert(partial[2].title.includes("A6"))
  // A code that is not a static code never reaches a key or title.
  const odd = watchErrorAlerts({ a3_new_reason: "https://secret.example/x" }, 6)
  assertEquals(odd[0].key, "radar_watch_error:a3_new_reason:error")
  assert(!odd[0].title.includes("secret"))
})

Deno.test("A7 fires on >= 3 native users with parse failures", () => {
  const alerts = nativeParseAlerts([
    { platform: "ios", u: 4, n: 6, pages: "grades,absence" },
    { platform: "android", u: 2, n: 2, pages: "schedule" },
    { platform: "other", u: 9, n: 9, pages: "x" },
  ])
  assertEquals(keys(alerts), ["native_parse:ios"])
  assertEquals(alerts[0].pages, ["grades", "absence"])
})

Deno.test("F2 needs both user-days and rate", () => {
  const rows = [
    { platform: "extension", page: "opgaver", reason_key: "", user_days: 0, f: 0, okw: 2000 },
    { platform: "extension", page: "opgaver", reason_key: "opgaver_rows_partial", user_days: 30, f: 30, okw: 0 }, // 1.5 %
    { platform: "extension", page: "profil", reason_key: "", user_days: 0, f: 0, okw: 20 },
    { platform: "extension", page: "profil", reason_key: "profil_name_missing", user_days: 5, f: 5, okw: 0 }, // 20 % but 5
    { platform: "ios", page: "skema", reason_key: "", user_days: 0, f: 0, okw: 100 },
    { platform: "ios", page: "skema", reason_key: "skema_bricks_partial", user_days: 9, f: 9, okw: 0 }, // 8 %
  ]
  assertEquals(keys(dailyAlerts(rows)), ["client_daily:ios:skema:skema_bricks_partial"])
})

// ── Shape and safety ────────────────────────────────────────────────────

Deno.test("titles, keys and pages contain only static codes, even from hostile rows", () => {
  const hostile = "<img src=x onerror=alert(1)> Jonas Jensen"
  const alerts = [
    ...spikeAlerts([{ platform: hostile, page: hostile, f: 9, u: 9, okw: 0, base_f: 0, base_okw: 0 }]),
    ...newReasonAlerts([{ platform: "extension", page: "skema", reason: hostile, u: 4, schools: 3, f: 4, prior: 0 }]),
    ...nativeParseAlerts([{ platform: "ios", u: 4, n: 4, pages: `${hostile},grades` }]),
  ]
  assertEquals(alerts.length, 3)
  for (const a of alerts) {
    assert(!a.title.includes("<") && !a.title.includes("Jonas"), a.title)
    assert(!a.key.includes(" "), a.key)
    assert(a.title.length <= 300)
    for (const p of a.pages) assert(/^[A-Za-z0-9_/-]{1,60}$/.test(p), p)
  }
  assertEquals(code("fravaer_records_partial"), "fravaer_records_partial")
  assertEquals(code("a b"), "unknown")
})

Deno.test("watch alerts are notifiable and fit the shared push formatter", () => {
  const alert = dailyAlerts(RECORDED["2026-12-18T11:05:00Z"].f2_daily)[0]
  assert(shouldNotify(alert))
  assertEquals(alertKeys([alert]), ["client_daily:fravaer"])
  const msg = formatNtfyMessage({ type: "problem", alerts: [alert], newAlerts: [alert], context: [] }, "client_watch")
  assertEquals(msg.priority, 4)
  assert(msg.body.includes("WARN client_daily: fravaer"))
  assert(msg.body.includes("Run status: client_watch"))
})

// ── Window and dedupe ───────────────────────────────────────────────────

Deno.test("watch window is weekdays 07-22 Copenhagen across DST", () => {
  assertEquals(copenhagenClock(new Date("2026-12-18T06:05:00Z")), { weekday: "Fri", hour: 7 })
  assert(inWatchWindow(new Date("2026-12-18T06:05:00Z"))) // 07:05 CET
  assert(!inWatchWindow(new Date("2026-12-18T05:05:00Z"))) // 06:05 CET
  assert(inWatchWindow(new Date("2026-12-18T21:05:00Z"))) // 22:05 CET
  assert(!inWatchWindow(new Date("2026-12-18T22:05:00Z"))) // 23:05 CET
  assert(!inWatchWindow(new Date("2026-12-19T10:05:00Z"))) // Saturday
  assert(inWatchWindow(new Date("2026-06-15T05:05:00Z"))) // Monday 07:05 CEST
  assert(!inWatchWindow(new Date("2026-06-15T21:05:00Z"))) // 23:05 CEST
  assert(!inWatchWindow(new Date("2026-12-20T23:05:00Z"))) // Monday 00:05 CET
})

function alert(key: string, cooldownHours = 6, severity: WatchAlert["severity"] = "warn"): WatchAlert {
  return { severity, kind: "client_spike", key, cooldownHours, title: key, pages: [], details: {} }
}

function prior(key: string, hoursAgo: number, status = "sent"): PriorWatchRow {
  return { kind: "client_spike", watch_key: key, created_at: new Date(AT_MS - hoursAgo * 3600_000).toISOString(), webhook_status: status }
}

const AT_MS = Date.parse("2026-12-18T12:05:00Z")
const NOW = new Date(AT_MS)

Deno.test("dedupe: new key fresh, recent key suppressed, expired cooldown fresh again", () => {
  const d = dedupeWatchAlerts([alert("a"), alert("b"), alert("c")], [prior("b", 2), prior("c", 7)], NOW)
  assertEquals(keys(d.fresh), ["a", "c"])
  assertEquals(keys(d.suppressed), ["b"])
})

Deno.test("dedupe: one retry after a failed push, then the admin page is the record", () => {
  assertEquals(keys(dedupeWatchAlerts([alert("a")], [prior("a", 1, "failed")], NOW).fresh), ["a"])
  assertEquals(keys(dedupeWatchAlerts([alert("a")], [prior("a", 1, "failed"), prior("a", 2, "failed")], NOW).fresh), [])
  assertEquals(keys(dedupeWatchAlerts([alert("a")], [prior("a", 1, "skipped")], NOW).fresh), [])
  // Info rows are records, never retried.
  assertEquals(keys(dedupeWatchAlerts([alert("i", 6, "info")], [prior("i", 1, "failed")], NOW).fresh), [])
})

Deno.test("dedupe: duplicate keys in one run collapse to one alert", () => {
  assertEquals(dedupeWatchAlerts([alert("a"), alert("a")], [], NOW).fresh.length, 1)
})

Deno.test("dedupe history reaches back over the longest cooldown", () => {
  assertEquals(MAX_COOLDOWN_HOURS, 24 * 14)
})

Deno.test("replaying the recorded hours through dedupe pushes F2 once a day, not hourly", () => {
  const history: PriorWatchRow[] = []
  const pushed: string[] = []
  for (const at of INSTANTS.filter((a) => !OUTAGE(a))) {
    const now = new Date(at)
    const d = dedupeWatchAlerts(dailyAlerts(RECORDED[at].f2_daily), history, now)
    for (const a of d.fresh) {
      pushed.push(at)
      history.push({ kind: a.kind, watch_key: a.key, created_at: now.toISOString(), webhook_status: "sent" })
    }
  }
  // 5 recorded days, cooldown 20 h, hours 07-22: one push per day.
  assertEquals(pushed.length, 5, pushed.join(" "))
})
