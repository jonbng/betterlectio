// Optional push channels for Lectio radar alerts:
// - Discord-compatible webhook (RADAR_WEBHOOK_URL), JSON.
// - ntfy (RADAR_NTFY_URL, the full topic URL), plain text plus headers.
// Each is a no-op unless its env var is set. Pushes are deduplicated: they
// fire on state changes (green -> red, new problem, red -> green), not every
// day the same red. Messages contain only static text, page keys, statuses and
// counts: never Lectio content or personal data.

export interface RadarAlert {
  severity: "info" | "warn" | "critical"
  kind: string
  title: string
  pages: string[]
  details?: Record<string, unknown>
}

const ICON: Record<RadarAlert["severity"], string> = { critical: "🔴", warn: "🟠", info: "🔵" }
const SEVERITY_RANK: Record<RadarAlert["severity"], number> = { info: 0, warn: 1, critical: 2 }
const PAGE_KEY = /^[A-Za-z0-9_/-]{1,60}$/
const VERSION = /^[0-9]{1,3}\.[0-9]{1,4}$/
export const DEFAULT_ADMIN_URL = "https://admin.betterlectio.dk"

/** Alerts worth a push: everything warn+, plus Lectio version changes. */
export function shouldNotify(alert: Pick<RadarAlert, "severity" | "kind">): boolean {
  return alert.severity !== "info" || alert.kind === "version_changed"
}

/**
 * Stable identity of a notifiable problem, used to compare consecutive runs.
 * session_dead is one state regardless of which path detected it; page-scoped
 * alerts are keyed per page; other alerts by kind + static title.
 */
export function alertKeys(alerts: Array<Pick<RadarAlert, "severity" | "kind" | "title" | "pages">>): string[] {
  const keys = new Set<string>()
  for (const a of alerts) {
    if (!shouldNotify(a)) continue
    if (a.kind === "session_dead") keys.add("session_dead")
    else if (a.pages.length) for (const p of a.pages) keys.add(`${a.kind}:${p}`)
    else keys.add(`${a.kind}:${a.title}`)
  }
  return [...keys].sort()
}

export interface PriorRun {
  id: number
  status: string
}

export interface PriorAlert {
  run_id: number
  severity: RadarAlert["severity"]
  kind: string
  title: string
  pages: string[] | null
}

/**
 * The radar state left by earlier runs: notifiable keys of the latest finished
 * run that either evaluated Lectio or raised a notifiable alert. Skips with
 * only info alerts (busy lease) say nothing about Lectio and are ignored.
 * null when there is no such run yet.
 */
export function previousRadarState(runs: PriorRun[], alerts: PriorAlert[]): string[] | null {
  const sorted = [...runs].filter((r) => r.status !== "running").sort((a, b) => b.id - a.id)
  for (const run of sorted) {
    const keys = alertKeys(alerts.filter((a) => a.run_id === run.id).map((a) => ({ ...a, pages: a.pages ?? [] })))
    if (run.status !== "skipped" || keys.length) return keys
  }
  return null
}

export type RadarPush =
  | { type: "problem"; alerts: RadarAlert[]; newAlerts: RadarAlert[] }
  | { type: "recovery"; cleared: string[] }

/**
 * Decide whether this run is a state change worth a push.
 * - problem: at least one notifiable key not present in the previous state.
 * - recovery: the run came back green (ok/changed), the previous state had
 *   problems, and nothing notifiable is left.
 */
export function decideRadarPush(previous: string[] | null, alerts: RadarAlert[], runStatus: string): RadarPush | null {
  const notify = alerts.filter(shouldNotify)
  const prev = new Set(previous ?? [])
  const newAlerts = notify.filter((a) => alertKeys([a]).some((k) => !prev.has(k)))
  if (newAlerts.length) return { type: "problem", alerts: notify, newAlerts }
  const green = runStatus === "ok" || runStatus === "changed"
  if (green && !notify.length && prev.size) return { type: "recovery", cleared: [...prev].sort() }
  return null
}

function adminRadarUrl(adminUrl?: string | null): string {
  const base = adminUrl && /^https:\/\/[^\s]+$/.test(adminUrl) ? adminUrl : DEFAULT_ADMIN_URL
  return `${base.replace(/\/+$/, "")}/lectio-radar`
}

export function formatDiscordPayload(alerts: RadarAlert[], adminUrl?: string | null): Record<string, unknown> | null {
  const notify = alerts.filter(shouldNotify)
  if (!notify.length) return null
  const lines = notify.map((a) => {
    const pages = a.pages.length ? ` (${a.pages.slice(0, 9).join(", ")})` : ""
    return `${ICON[a.severity]} **${a.title}**${pages}`
  })
  if (adminUrl && /^https:\/\//.test(adminUrl)) lines.push(adminRadarUrl(adminUrl))
  let content = `**Lectio radar**\n${lines.join("\n")}`
  if (content.length > 1900) content = content.slice(0, 1897) + "…"
  return { username: "Lectio radar", content, allowed_mentions: { parse: [] } }
}

export function formatDiscordRecovery(adminUrl?: string | null): Record<string, unknown> {
  const lines = ["**Lectio radar**", "✅ **Alt grønt igen**"]
  if (adminUrl && /^https:\/\//.test(adminUrl)) lines.push(adminRadarUrl(adminUrl))
  return { username: "Lectio radar", content: lines.join("\n"), allowed_mentions: { parse: [] } }
}

export interface NtfyMessage {
  title: string
  body: string
  priority: 1 | 2 | 3 | 4 | 5
  tags: string[]
  click: string
}

// ASCII only: header values must be ByteStrings.
const NTFY_TITLE: Record<string, string> = {
  session_dead: "Lectio radar: donor session dead",
  health_failed: "Lectio radar: page broken",
  health_degraded: "Lectio radar: pages degraded",
  markup_changed: "Lectio radar: markup changed",
  unexpected_autologin_cookie: "Lectio radar: unexpected autologin key",
  autologin_cleared: "Lectio radar: autologin key cleared",
  version_changed: "Lectio radar: Lectio version changed",
  canary_error: "Lectio radar: canary error",
  canary_blocked: "Lectio radar: canary blocked",
  canary_skipped: "Lectio radar: canary skipped",
  canary_config_missing: "Lectio radar: canary config missing",
}

function safePages(pages: string[]): string[] {
  return pages.filter((p) => PAGE_KEY.test(p))
}

function len(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

/** Counts-only diff summary for markup_changed; never ids, classes or texts. */
function diffCounts(alert: RadarAlert): Map<string, string> {
  const out = new Map<string, string>()
  const pages = alert.details?.pages
  if (alert.kind !== "markup_changed" || !Array.isArray(pages)) return out
  for (const entry of pages) {
    if (!entry || typeof entry !== "object") continue
    const e = entry as Record<string, unknown>
    if (typeof e.page !== "string" || !PAGE_KEY.test(e.page)) continue
    out.set(e.page, `ids -${len(e.ids_removed)}, tables -${len(e.tables_removed)}, tables changed ${len(e.tables_changed)}`)
  }
  return out
}

function alertLine(alert: RadarAlert): string {
  const head = `${alert.severity.toUpperCase()} ${alert.kind}`
  if (alert.kind === "version_changed") {
    const before = alert.details?.before
    const after = alert.details?.after
    if (typeof before === "string" && typeof after === "string" && VERSION.test(before) && VERSION.test(after)) {
      return `${head}: ${before} -> ${after}`
    }
    return head
  }
  const pages = safePages(alert.pages)
  if (!pages.length) return head
  const counts = diffCounts(alert)
  return `${head}: ${pages.slice(0, 9).map((p) => counts.has(p) ? `${p} (${counts.get(p)})` : p).join(", ")}`
}

export function formatNtfyMessage(push: RadarPush, runStatus: string, adminUrl?: string | null): NtfyMessage {
  const click = adminRadarUrl(adminUrl)
  const status = /^[a-z_]{1,20}$/.test(runStatus) ? runStatus : "unknown"
  if (push.type === "recovery") {
    const cleared = push.cleared.map((k) => k.split(":")[0]).filter((k) => /^[a-z_]{1,60}$/.test(k))
    return {
      title: "Lectio radar: all green again",
      body: `Recovered. Run status: ${status}\nCleared: ${[...new Set(cleared)].join(", ") || "-"}`,
      priority: 2,
      tags: ["white_check_mark"],
      click,
    }
  }
  const top = [...push.newAlerts].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])[0]
  const critical = push.newAlerts.some((a) => a.severity === "critical" || a.kind === "session_dead")
  const warn = push.newAlerts.some((a) => a.severity === "warn")
  const priority = critical ? 5 : warn ? 4 : 3
  const tags = critical ? ["rotating_light"] : warn ? ["warning"] : ["information_source"]
  const ordered = [...push.alerts].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
  let body = [...ordered.map(alertLine), `Run status: ${status}`].join("\n")
  if (body.length > 3500) body = body.slice(0, 3497) + "..."
  return { title: NTFY_TITLE[top.kind] ?? "Lectio radar: alert", body, priority, tags, click }
}

export type WebhookStatus = "skipped" | "sent" | "failed"

function httpsUrl(url: string): URL | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" ? parsed : null
  } catch {
    return null
  }
}

export async function sendRadarWebhook(
  url: string | undefined | null,
  payload: Record<string, unknown> | null,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookStatus> {
  if (!url || !payload) return "skipped"
  const parsed = httpsUrl(url)
  if (!parsed) return "failed"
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

export async function sendNtfy(
  url: string | undefined | null,
  message: NtfyMessage | null,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookStatus> {
  if (!url || !message) return "skipped"
  const parsed = httpsUrl(url)
  if (!parsed) return "failed"
  try {
    const res = await fetchImpl(parsed.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        Title: message.title,
        Priority: String(message.priority),
        Tags: message.tags.join(","),
        Click: message.click,
      },
      body: message.body,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    await res.body?.cancel()
    return res.ok ? "sent" : "failed"
  } catch {
    return "failed"
  }
}

/** One status for the alert rows: failed if any configured channel failed, else sent if any sent. */
export function combineStatuses(statuses: WebhookStatus[]): WebhookStatus {
  if (statuses.includes("failed")) return "failed"
  if (statuses.includes("sent")) return "sent"
  return "skipped"
}

export interface RadarPushEnv {
  webhookUrl?: string | null
  ntfyUrl?: string | null
  adminUrl?: string | null
}

/** Send one decided push to every configured channel. */
export async function deliverRadarPush(
  push: RadarPush | null,
  runStatus: string,
  env: RadarPushEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookStatus> {
  if (!push) return "skipped"
  const discord = push.type === "problem" ? formatDiscordPayload(push.alerts, env.adminUrl) : formatDiscordRecovery(env.adminUrl)
  const [a, b] = await Promise.all([
    sendRadarWebhook(env.webhookUrl, discord, fetchImpl),
    sendNtfy(env.ntfyUrl, formatNtfyMessage(push, runStatus, env.adminUrl), fetchImpl),
  ])
  return combineStatuses([a, b])
}
