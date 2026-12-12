import { assert, assertEquals } from "jsr:@std/assert@1"
import {
  alertKeys,
  combineStatuses,
  decideRadarPush,
  deliverRadarPush,
  formatDiscordPayload,
  formatNtfyMessage,
  previousRadarState,
  type RadarAlert,
  sendNtfy,
  sendRadarWebhook,
} from "./radar-webhook.ts"

interface Call {
  url: string
  init: RequestInit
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
  assertEquals(await sendRadarWebhook(undefined, { content: "x" }, fake), "skipped")
  assertEquals(await sendRadarWebhook("", { content: "x" }, fake), "skipped")
  assertEquals(formatDiscordPayload([drift]), null)
  assertEquals(called, false)
})

Deno.test("Discord payload: warn+ and version changes, no mentions, https only", async () => {
  const payload = formatDiscordPayload([
    { severity: "critical", kind: "session_dead", title: "Session død", pages: [] },
    { severity: "info", kind: "version_changed", title: "Lectio version 24.092 → 24.101", pages: [] },
    drift,
  ], "https://admin.example")!
  const content = String(payload.content)
  assert(content.includes("Session død") && content.includes("24.101") && !content.includes("drift"))
  assert(content.includes("https://admin.example/lectio-radar"))
  assertEquals(payload.allowed_mentions, { parse: [] })
  const { calls, fake } = recorder(204)
  assertEquals(await sendRadarWebhook("https://discord.example/api/webhooks/1/x", payload, fake), "sent")
  assertEquals(JSON.parse(String(calls[0].init.body)).username, "Lectio radar")
  assertEquals(await sendRadarWebhook("http://insecure.example/hook", payload, fake), "failed")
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
  assertEquals(await sendNtfy(undefined, msg, fake), "skipped")
  assertEquals(await sendNtfy("", msg, fake), "skipped")
  assertEquals(await sendNtfy("https://ntfy.sh/topic", null, fake), "skipped")
  assertEquals(calls.length, 0)
  assertEquals(await sendNtfy("http://ntfy.sh/topic", msg, fake), "failed")
  assertEquals(calls.length, 0)

  assertEquals(await sendNtfy("https://ntfy.sh/bl-test-topic", msg, fake), "sent")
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
  assertEquals(await sendNtfy("https://ntfy.sh/t", msg, failing.fake), "failed")
  const throwing = (() => Promise.reject(new TypeError("network"))) as typeof fetch
  assertEquals(await sendNtfy("https://ntfy.sh/t", msg, throwing), "failed")
})

Deno.test("deliverRadarPush fans out to both channels and combines status", async () => {
  const { calls, fake } = recorder()
  const env = { webhookUrl: "https://discord.example/hook", ntfyUrl: "https://ntfy.sh/t" }
  assertEquals(await deliverRadarPush(null, "ok", env, fake), "skipped")
  assertEquals(calls.length, 0)
  assertEquals(await deliverRadarPush({ type: "recovery", cleared: ["session_dead"] }, "ok", env, fake), "sent")
  assertEquals(calls.map((c) => c.url).sort(), ["https://discord.example/hook", "https://ntfy.sh/t"])
  const ntfyOnly = recorder()
  assertEquals(await deliverRadarPush(decideRadarPush([], [broken], "broken"), "broken", { ntfyUrl: "https://ntfy.sh/t" }, ntfyOnly.fake), "sent")
  assertEquals(ntfyOnly.calls.length, 1)
  assertEquals((ntfyOnly.calls[0].init.headers as Record<string, string>).Priority, "5")
  assertEquals(combineStatuses(["sent", "failed"]), "failed")
  assertEquals(combineStatuses(["skipped", "sent"]), "sent")
  assertEquals(combineStatuses(["skipped", "skipped"]), "skipped")
})
