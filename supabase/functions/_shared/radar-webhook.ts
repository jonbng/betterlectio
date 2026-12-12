// Optional Discord-compatible webhook for Lectio radar alerts.
// No-op unless RADAR_WEBHOOK_URL is set. Messages contain only static text,
// page keys and structural tokens: never Lectio content or personal data.

export interface RadarAlert {
  severity: "info" | "warn" | "critical"
  kind: string
  title: string
  pages: string[]
}

const ICON: Record<RadarAlert["severity"], string> = { critical: "🔴", warn: "🟠", info: "🔵" }

/** Alerts worth a push: everything warn+, plus Lectio version changes. */
export function shouldNotify(alert: RadarAlert): boolean {
  return alert.severity !== "info" || alert.kind === "version_changed"
}

export function formatDiscordPayload(alerts: RadarAlert[], adminUrl?: string | null): Record<string, unknown> | null {
  const notify = alerts.filter(shouldNotify)
  if (!notify.length) return null
  const lines = notify.map((a) => {
    const pages = a.pages.length ? ` (${a.pages.slice(0, 9).join(", ")})` : ""
    return `${ICON[a.severity]} **${a.title}**${pages}`
  })
  if (adminUrl && /^https:\/\//.test(adminUrl)) lines.push(`${adminUrl.replace(/\/$/, "")}/lectio-radar`)
  let content = `**Lectio radar**\n${lines.join("\n")}`
  if (content.length > 1900) content = content.slice(0, 1897) + "…"
  return { username: "Lectio radar", content, allowed_mentions: { parse: [] } }
}

export type WebhookStatus = "skipped" | "sent" | "failed"

export async function sendRadarWebhook(
  url: string | undefined | null,
  payload: Record<string, unknown> | null,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookStatus> {
  if (!url || !payload) return "skipped"
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return "failed"
  }
  if (parsed.protocol !== "https:") return "failed"
  try {
    const res = await fetchImpl(parsed.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    await res.body?.cancel()
    return res.ok ? "sent" : "failed"
  } catch {
    return "failed"
  }
}
