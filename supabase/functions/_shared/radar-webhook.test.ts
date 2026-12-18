import { assert, assertEquals } from "jsr:@std/assert@1"
import {
  alertKeys,
  alertRowsForRun,
  combineStatuses,
  decideRadarPush,
  deliverRadarPush,
  formatDiscordPayload,
  formatNtfyMessage,
  type PriorAlert,
  type PriorRun,
  previousRadarState,
  type RadarAlert,
  type RadarDelivery,
  sendNtfy,
  sendRadarWebhook,
  shouldNotify,
} from "./radar-webhook.ts"

interface Call {
  url: string
  init: RequestInit
}

/** Run `fn` with console.error captured (failed deliveries log by design). */
async function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; logs: unknown[][] }> {
  const original = console.error
  const logs: unknown[][] = []
  console.error = (...args: unknown[]) => { logs.push(args) }
  try {
    return { result: await fn(), logs }
  } finally {
    console.error = original
  }
}

function recorder(status = 200) {
  const calls: Call[] = []
  const fake = ((url: string, init: RequestInit) => {
    calls.push({ url, init })
    return Promise.resolve(new Response(null, { status }))
  }) as typeof fetch
  return { calls, fake }
}

const sessionDead: RadarAlert = { severity: "critical", kind: "session_dead", title: "Donor-sessionen er død", pages: [] }
const broken: RadarAlert = { severity: "critical", kind: "health_failed", title: "Brudt", pages: ["SkemaNy"] }
const markup: RadarAlert = {
  severity: "warn",
  kind: "markup_changed",
  title: "Lectio-markup ændret",
  pages: ["OpgaverElev"],
  details: {
    pages: [{ page: "OpgaverElev", ids_removed: ["s_m_Content_x", "s_m_y"], tables_removed: ["printGrid"], tables_changed: [] }],
  },
}
const drift: RadarAlert = { severity: "info", kind: "markup_drift", title: "drift", pages: ["forside"] }

Deno.test("webhook is a no-op without URL or notifiable alerts", async () => {
  let called = false
  const fake = (() => { called = true; return Promise.resolve(new Response("")) }) as typeof fetch
  assertEquals((await sendRadarWebhook(undefined, { content: "x" }, fake)).status, "skipped")
  assertEquals((await sendRadarWebhook("", { content: "x" }, fake)).status, "skipped")
  assertEquals(formatDiscordPayload([drift]), null)
  assertEquals(called, false)
})

Deno.test("Discord payload: warn+ only, version bump only as context, no mentions, https only", async () => {
  const version: RadarAlert = { severity: "info", kind: "version_changed", title: "Lectio version 24.092 → 24.101", pages: [] }
  assertEquals(formatDiscordPayload([version, drift], "https://admin.example"), null, "a version bump alone is not a push")
  const payload = formatDiscordPayload([
    { severity: "critical", kind: "session_dead", title: "Session død", pages: [] },
    version,
    drift,
  ], "https://admin.example", [version])!
  const content = String(payload.content)
  assert(content.includes("Session død") && content.includes("24.101") && !content.includes("drift"))
  assert(content.includes("https://admin.example/lectio-radar"))
  assertEquals(payload.allowed_mentions, { parse: [] })
  const { calls, fake } = recorder(204)
  assertEquals(await sendRadarWebhook("https://discord.example/api/webhooks/1/x", payload, fake), { status: "sent", http: 204 })
  assertEquals(JSON.parse(String(calls[0].init.body)).username, "Lectio radar")
  const insecure = await quietly(() => sendRadarWebhook("http://insecure.example/hook", payload, fake))
  assertEquals(insecure.result, { status: "failed", http: null, error: "not_https" })
  assertEquals(calls.length, 1, "a non-https URL is never fetched")
})

Deno.test("alert keys: session_dead is one state, pages keyed individually, info ignored", () => {
  assertEquals(alertKeys([
    { ...sessionDead, pages: ["forside"] },
    { severity: "warn", kind: "health_degraded", title: "t", pages: ["a", "b"] },
    drift,
  ]), ["health_degraded:a", "health_degraded:b", "session_dead"])
})

Deno.test("dedup: green -> red pushes, same red next day does not, red -> green recovers", () => {
  // First ever run: unknown previous state, problem pushes.
  assertEquals(decideRadarPush(null, [broken], "broken")?.type, "problem")
  // Nothing to say on a first green run.
  assertEquals(decideRadarPush(null, [], "ok"), null)
  // green -> red
  assertEquals(decideRadarPush([], [broken], "broken")?.type, "problem")
  // same red again
  assertEquals(decideRadarPush(alertKeys([broken]), [broken], "broken"), null)
  // red -> red with a NEW page broken pushes, listing only what is new as the trigger
  const more: RadarAlert = { ...broken, pages: ["SkemaNy", "forside"] }
  const push = decideRadarPush(alertKeys([broken]), [more], "broken")
  assertEquals(push?.type, "problem")
  // partial improvement is not a push
  assertEquals(decideRadarPush(alertKeys([more]), [broken], "broken"), null)
  // red -> green
  const rec = decideRadarPush(alertKeys([broken]), [drift], "changed")
  assertEquals(rec, { type: "recovery", cleared: ["health_failed:SkemaNy"] })
  // a non-green run without notifiable alerts (e.g. Lectio maintenance) is not a recovery
  assertEquals(decideRadarPush(alertKeys([broken]), [], "degraded"), null)
  assertEquals(decideRadarPush(alertKeys([broken]), [], "skipped"), null)
})

Deno.test("dedup: session alive -> dead pushes once, whichever path detected it", () => {
  assertEquals(decideRadarPush([], [sessionDead], "session_dead")?.type, "problem")
  const viaRun = { ...sessionDead, pages: ["forside"] }
  assertEquals(decideRadarPush(alertKeys([sessionDead]), [viaRun], "session_dead"), null)
  assertEquals(decideRadarPush(alertKeys([viaRun]), [sessionDead], "session_dead"), null)
})

Deno.test("previous state ignores running runs and info-only skips", () => {
  const runs = [
    { id: 10, status: "broken" },
    { id: 11, status: "skipped" }, // busy lease, info alert only
    { id: 12, status: "running" },
  ]
  const alerts = [
    { run_id: 10, severity: "critical" as const, kind: "health_failed", title: "Brudt", pages: ["SkemaNy"] },
    { run_id: 11, severity: "info" as const, kind: "canary_skipped", title: "Canary sprunget over: busy", pages: null },
  ]
  assertEquals(previousRadarState(runs, alerts), ["health_failed:SkemaNy"])
  assertEquals(previousRadarState([{ id: 3, status: "ok" }], []), [])
  assertEquals(previousRadarState([{ id: 4, status: "skipped" }], []), null)
  assertEquals(previousRadarState([], []), null)
})

Deno.test("ntfy problem message: priority, tags, click, counts only", () => {
  const dead = formatNtfyMessage(decideRadarPush([], [sessionDead], "session_dead")!, "session_dead")
  assertEquals(dead.priority, 5)
  assertEquals(dead.tags, ["rotating_light"])
  assertEquals(dead.click, "https://admin.betterlectio.dk/lectio-radar")
  assertEquals(dead.title, "Lectio radar: donor session dead")

  const changed = formatNtfyMessage(decideRadarPush([], [markup, drift], "changed")!, "changed", "https://admin.example/")
  assertEquals(changed.priority, 4)
  assertEquals(changed.tags, ["warning"])
  assertEquals(changed.click, "https://admin.example/lectio-radar")
  assertEquals(changed.title, "Lectio radar: markup changed")
  assert(changed.body.includes("WARN markup_changed: OpgaverElev (ids -2, tables -1, tables changed 0)"))
  assert(changed.body.includes("Run status: changed"))
  // Counts only: no structural tokens, no Danish free text, info drift omitted.
  assert(!changed.body.includes("s_m_") && !changed.body.includes("printGrid"))
  assert(!changed.body.includes("ændret") && !changed.body.includes("markup_drift"))

  const brokenMsg = formatNtfyMessage(decideRadarPush([], [broken], "broken")!, "broken")
  assertEquals(brokenMsg.priority, 5)

  // Unsafe page keys and non-https admin URLs are dropped.
  const odd = formatNtfyMessage(
    decideRadarPush([], [{ severity: "warn", kind: "health_degraded", title: "t", pages: ["Jens Hansen <x>"] }], "degraded")!,
    "degraded",
    "http://evil.example",
  )
  assert(!odd.body.includes("Jens"))
  assertEquals(odd.click, "https://admin.betterlectio.dk/lectio-radar")
})

Deno.test("ntfy recovery message: priority 2, white_check_mark", () => {
  const msg = formatNtfyMessage({ type: "recovery", cleared: ["health_failed:SkemaNy", "session_dead"] }, "ok")
  assertEquals(msg.priority, 2)
  assertEquals(msg.tags, ["white_check_mark"])
  assert(msg.body.includes("health_failed, session_dead"))
  assert(!msg.body.includes("SkemaNy"))
})

Deno.test("sendNtfy posts plain text with ntfy headers; no-op when unset; https only", async () => {
  const msg = formatNtfyMessage(decideRadarPush([], [markup], "changed")!, "changed")
  const { calls, fake } = recorder()
  assertEquals((await sendNtfy(undefined, msg, fake)).status, "skipped")
  assertEquals((await sendNtfy("", msg, fake)).status, "skipped")
  assertEquals((await sendNtfy("https://ntfy.sh/topic", null, fake)).status, "skipped")
  assertEquals(calls.length, 0)
  assertEquals((await quietly(() => sendNtfy("http://ntfy.sh/topic", msg, fake))).result.error, "not_https")
  assertEquals(calls.length, 0)

  assertEquals(await sendNtfy("https://ntfy.sh/bl-test-topic", msg, fake), { status: "sent", http: 200 })
  assertEquals(calls.length, 1)
  const { url, init } = calls[0]
  assertEquals(url, "https://ntfy.sh/bl-test-topic")
  assertEquals(init.method, "POST")
  assertEquals(init.redirect, "error")
  const headers = init.headers as Record<string, string>
  assertEquals(headers.Title, "Lectio radar: markup changed")
  assertEquals(headers.Priority, "4")
  assertEquals(headers.Tags, "warning")
  assertEquals(headers.Click, "https://admin.betterlectio.dk/lectio-radar")
  assert(headers["Content-Type"].startsWith("text/plain"))
  // Header values must be ByteStrings.
  for (const v of Object.values(headers)) assert(/^[\x20-\x7e]*$/.test(v), v)
  assertEquals(init.body, msg.body)

  const failing = recorder(500)
  assertEquals((await quietly(() => sendNtfy("https://ntfy.sh/t", msg, failing.fake))).result, { status: "failed", http: 500 })
  const throwing = (() => Promise.reject(new TypeError("network"))) as typeof fetch
  assertEquals((await quietly(() => sendNtfy("https://ntfy.sh/t", msg, throwing))).result, { status: "failed", http: null, error: "network" })
})

Deno.test("deliverRadarPush fans out to both channels and combines status", async () => {
  const { calls, fake } = recorder()
  const env = { webhookUrl: "https://discord.example/hook", ntfyUrl: "https://ntfy.sh/t" }
  assertEquals((await deliverRadarPush(null, "ok", env, fake)).status, "skipped")
  assertEquals(calls.length, 0)
  assertEquals((await deliverRadarPush({ type: "recovery", cleared: ["session_dead"] }, "ok", env, fake)).status, "sent")
  assertEquals(calls.map((c) => c.url).sort(), ["https://discord.example/hook", "https://ntfy.sh/t"])
  const ntfyOnly = recorder()
  const delivered = await deliverRadarPush(decideRadarPush([], [broken], "broken"), "broken", { ntfyUrl: "https://ntfy.sh/t" }, ntfyOnly.fake)
  assertEquals(delivered.status, "sent")
  assertEquals(delivered.channels, { discord: { status: "skipped", http: null }, ntfy: { status: "sent", http: 200 } })
  assertEquals(ntfyOnly.calls.length, 1)
  assertEquals((ntfyOnly.calls[0].init.headers as Record<string, string>).Priority, "5")
  assertEquals(combineStatuses(["sent", "failed"]), "failed")
  assertEquals(combineStatuses(["skipped", "sent"]), "sent")
  assertEquals(combineStatuses(["skipped", "skipped"]), "skipped")
})

// ── C1: version bumps never push on their own ────────────────────────────

const versionAlert = (before: string, after: string): RadarAlert => ({
  severity: "info", kind: "version_changed", title: `Lectio version ${before} → ${after}`, pages: [], details: { before, after },
})

/**
 * Simulates the canary's recordAlerts across runs: previous state from the
 * stored rows, decide, deliver, store rows. Returns the pushes that were sent.
 */
async function simulateRuns(
  runs: Array<{ status: string; alerts: RadarAlert[]; channelStatus?: number }>,
): Promise<{ pushes: Array<{ run: number; type: string; status: string }>; rows: PriorAlert[] }> {
  const priorRuns: PriorRun[] = []
  const rows: PriorAlert[] = []
  const pushes: Array<{ run: number; type: string; status: string }> = []
  let id = 0
  for (const r of runs) {
    id++
    const previous = previousRadarState(priorRuns, rows)
    const push = decideRadarPush(previous, r.alerts, r.status)
    const { fake } = recorder(r.channelStatus ?? 200)
    const delivery = (await quietly(() => deliverRadarPush(push, r.status, { ntfyUrl: "https://ntfy.sh/t" }, fake))).result
    if (push) pushes.push({ run: id, type: push.type, status: delivery.status })
    for (const row of alertRowsForRun(r.alerts, push, delivery)) {
      rows.push({ run_id: id, severity: row.severity, kind: row.kind, title: row.title, pages: row.pages, webhook_status: row.webhook_status })
    }
    priorRuns.push({ id, status: r.status })
  }
  return { pushes, rows }
}

Deno.test("C1: three version-only runs give 0 pushes", async () => {
  assertEquals(shouldNotify(versionAlert("24.093", "24.094")), false)
  const { pushes } = await simulateRuns([
    { status: "ok", alerts: [versionAlert("24.093", "24.094")] },
    { status: "ok", alerts: [versionAlert("24.094", "24.095")] },
    { status: "changed", alerts: [versionAlert("24.095", "24.096"), drift] },
  ])
  assertEquals(pushes, [])
})

Deno.test("C1: a version bump rides along as context when another push fires", () => {
  const push = decideRadarPush([], [broken, versionAlert("24.095", "24.096")], "broken")
  assert(push && push.type === "problem")
  assertEquals(push.newAlerts, [broken])
  assertEquals(push.context.map((c) => c.kind), ["version_changed"])
  const msg = formatNtfyMessage(push, "broken")
  assert(msg.body.includes("INFO version_changed: 24.095 -> 24.096"), msg.body)
  assertEquals(msg.title, "Lectio radar: page broken")
})

// ── C2: per-channel results, failed pushes retried once ──────────────────

Deno.test("C2: a failed push is retried on the next run, then deduplicated once delivered", async () => {
  const { pushes } = await simulateRuns([
    { status: "session_dead", alerts: [sessionDead], channelStatus: 500 },
    { status: "session_dead", alerts: [sessionDead] },
    { status: "session_dead", alerts: [sessionDead] },
  ])
  assertEquals(pushes, [
    { run: 1, type: "problem", status: "failed" },
    { run: 2, type: "problem", status: "sent" },
  ])
})

Deno.test("C2: a failed push is retried only once", async () => {
  const { pushes } = await simulateRuns([
    { status: "broken", alerts: [broken], channelStatus: 400 },
    { status: "broken", alerts: [broken], channelStatus: 400 },
    { status: "broken", alerts: [broken], channelStatus: 400 },
    { status: "broken", alerts: [broken] },
  ])
  assertEquals(pushes.map((p) => [p.run, p.status]), [[1, "failed"], [2, "failed"]])
})

Deno.test("C2: only the alerts that triggered a push carry its status; others stay deduplicated", async () => {
  const { pushes, rows } = await simulateRuns([
    { status: "broken", alerts: [broken] },
    { status: "broken", alerts: [broken, markup], channelStatus: 502 },
    { status: "broken", alerts: [broken, markup] },
  ])
  // Run 2 pushed only for the new markup alert; it failed, so run 3 retries it.
  assertEquals(pushes.map((p) => [p.run, p.status]), [[1, "sent"], [2, "failed"], [3, "sent"]])
  const run2 = rows.filter((r) => r.run_id === 2)
  assertEquals(run2.find((r) => r.kind === "health_failed")?.webhook_status, "skipped")
  assertEquals(run2.find((r) => r.kind === "markup_changed")?.webhook_status, "failed")
})

Deno.test("C2: per-channel {status, http} lands in details.push; logs carry no URL", async () => {
  const secretUrl = "https://ntfy.sh/bl-secret-topic-123"
  const failing = recorder(403)
  const push = decideRadarPush([], [broken], "broken")
  const { result: delivery, logs } = await quietly(() =>
    deliverRadarPush(push, "broken", { webhookUrl: "https://discord.example/api/webhooks/1/tok", ntfyUrl: secretUrl }, failing.fake)
  )
  assertEquals(delivery.status, "failed")
  assertEquals(delivery.channels.ntfy, { status: "failed", http: 403 })
  assertEquals(logs.length, 2)
  const logged = JSON.stringify(logs)
  assert(logged.includes("403"))
  assert(!logged.includes("bl-secret-topic") && !logged.includes("webhooks"), logged)

  const rows = alertRowsForRun([broken, drift], push, delivery)
  const pushed = rows.find((r) => r.kind === "health_failed")!
  assertEquals(pushed.webhook_status, "failed")
  assertEquals(pushed.details.push, {
    type: "problem",
    status: "failed",
    channels: { discord: { status: "failed", http: 403 }, ntfy: { status: "failed", http: 403 } },
  })
  assert(!JSON.stringify(rows).includes("bl-secret-topic"))
  const info = rows.find((r) => r.kind === "markup_drift")!
  assertEquals(info.webhook_status, "skipped")
  assertEquals(info.details.push, undefined)
})

Deno.test("C2: a timeout is reported as a static reason", async () => {
  const timingOut = (() => Promise.reject(new DOMException("timed out", "TimeoutError"))) as typeof fetch
  const { result } = await quietly(() => sendNtfy("https://ntfy.sh/t", formatNtfyMessage(decideRadarPush([], [broken], "broken")!, "broken"), timingOut))
  assertEquals(result, { status: "failed", http: null, error: "timeout" })
})

Deno.test("C2: a recovery is recorded as a radar_recovery info row even with no alerts", async () => {
  const push = decideRadarPush(["health_failed:skema", "session_dead"], [], "ok")
  assert(push?.type === "recovery")
  const { fake } = recorder(200)
  const delivery = await deliverRadarPush(push, "ok", { ntfyUrl: "https://ntfy.sh/t" }, fake)
  const rows = alertRowsForRun([], push, delivery)
  assertEquals(rows.length, 1)
  assertEquals(rows[0].kind, "radar_recovery")
  assertEquals(rows[0].severity, "info")
  assertEquals(rows[0].webhook_status, "sent")
  assertEquals(rows[0].details.cleared, ["health_failed:skema", "session_dead"])
  assertEquals((rows[0].details.push as Record<string, unknown>).type, "recovery")
  // An info row never becomes part of the radar state.
  assertEquals(alertKeys([{ ...rows[0] }]), [])
  // No push decided and no alerts: nothing to store.
  const none: RadarDelivery = await deliverRadarPush(null, "ok", {}, fake)
  assertEquals(alertRowsForRun([], null, none), [])
})
