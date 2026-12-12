import { assert, assertEquals } from "jsr:@std/assert@1"
import { formatDiscordPayload, sendRadarWebhook } from "./radar-webhook.ts"

Deno.test("webhook is a no-op without URL or notifiable alerts", async () => {
  let called = false
  const fake = (() => { called = true; return Promise.resolve(new Response("")) }) as typeof fetch
  assertEquals(await sendRadarWebhook(undefined, { content: "x" }, fake), "skipped")
  assertEquals(await sendRadarWebhook("", { content: "x" }, fake), "skipped")
  assertEquals(formatDiscordPayload([{ severity: "info", kind: "markup_drift", title: "t", pages: [] }]), null)
  assertEquals(called, false)
})

Deno.test("Discord payload: warn+ and version changes, no mentions, https only", async () => {
  const payload = formatDiscordPayload([
    { severity: "critical", kind: "session_dead", title: "Session død", pages: [] },
    { severity: "info", kind: "version_changed", title: "Lectio version 24.092 → 24.101", pages: [] },
    { severity: "info", kind: "markup_drift", title: "drift", pages: ["forside"] },
  ], "https://admin.example")!
  const content = String(payload.content)
  assert(content.includes("Session død") && content.includes("24.101") && !content.includes("drift"))
  assert(content.includes("https://admin.example/lectio-radar"))
  assertEquals(payload.allowed_mentions, { parse: [] })
  let sentBody = ""
  const fake = ((_u: string, init: RequestInit) => { sentBody = String(init.body); return Promise.resolve(new Response(null, { status: 204 })) }) as typeof fetch
  assertEquals(await sendRadarWebhook("https://discord.example/api/webhooks/1/x", payload, fake), "sent")
  assertEquals(JSON.parse(sentBody).username, "Lectio radar")
  assertEquals(await sendRadarWebhook("http://insecure.example/hook", payload, fake), "failed")
})
