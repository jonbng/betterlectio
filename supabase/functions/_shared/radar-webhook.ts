// Optional push channels for Lectio radar alerts:
// - Discord-compatible webhook (RADAR_WEBHOOK_URL), JSON.
// - ntfy (RADAR_NTFY_URL, the full topic URL), plain text plus headers.
// Each is a no-op unless its env var is set. Pushes are deduplicated: they
// fire on state changes (green -> red, new problem, red -> green), not every
// day the same red. A push that failed to deliver is retried once on the next
// run. Lectio version bumps are admin-only info (Lectio bumps its version
// almost daily); they only ride along as context in a push that fires anyway.
// Messages contain only static text, page keys, statuses and counts: never
// Lectio content or personal data. Logs carry channel + HTTP status, never a
// URL (the ntfy topic and the Discord webhook URL are secrets).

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

/** Alerts worth a push: everything warn+. Info (incl. version_changed) is admin-only. */
export function shouldNotify(alert: Pick<RadarAlert, "severity" | "kind">): boolean {
  return alert.severity !== "info"
}

/** Info alerts that may ride along as context in a push that fires for another reason. */
export function isPushContext(alert: Pick<RadarAlert, "severity" | "kind">): boolean {
  return alert.kind === "version_changed"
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
  /** Push outcome stored on the row ("failed" = this alert's push did not reach anyone). */
  webhook_status?: string | null
}

function keysOf(alerts: PriorAlert[]): string[] {
  return alertKeys(alerts.map((a) => ({ ...a, pages: a.pages ?? [] })))
}

/**
 * The radar state left by earlier runs: notifiable keys of the latest finished
 * run that either evaluated Lectio or raised a notifiable alert. Skips with
 * only info alerts (busy lease) say nothing about Lectio and are ignored.
 * null when there is no such run yet.
 *
 * Retry once: keys whose push FAILED in that run are left out, so the next run
 * sees them as new and pushes again. If the run before it had already failed
 * the same key (this was the retry), the key stays in the state: one retry,
 * then the admin page is the record.
 */
export function previousRadarState(runs: PriorRun[], alerts: PriorAlert[]): string[] | null {
  const sorted = [...runs].filter((r) => r.status !== "running").sort((a, b) => b.id - a.id)
  const relevant: Array<{ keys: string[]; failed: Set<string> }> = []
  for (const run of sorted) {
    const own = alerts.filter((a) => a.run_id === run.id)
    const keys = keysOf(own)
    if (run.status === "skipped" && !keys.length) continue
    relevant.push({ keys, failed: new Set(keysOf(own.filter((a) => a.webhook_status === "failed"))) })
    if (relevant.length === 2) break
  }
  if (!relevant.length) return null
  const [latest, before] = relevant
  return latest.keys.filter((k) => !latest.failed.has(k) || (before?.failed.has(k) ?? false))
}

export type RadarPush =
  | { type: "problem"; alerts: RadarAlert[]; newAlerts: RadarAlert[]; context: RadarAlert[] }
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
  if (newAlerts.length) return { type: "problem", alerts: notify, newAlerts, context: alerts.filter(isPushContext) }
  const green = runStatus === "ok" || runStatus === "changed"
  if (green && !notify.length && prev.size) return { type: "recovery", cleared: [...prev].sort() }
  return null
}

function adminRadarUrl(adminUrl?: string | null): string {
  const base = adminUrl && /^https:\/\/[^\s]+$/.test(adminUrl) ? adminUrl : DEFAULT_ADMIN_URL
  return `${base.replace(/\/+$/, "")}/lectio-radar`
}

/** Discord message for notifiable alerts; `context` (version bumps) only rides along. */
export function formatDiscordPayload(
  alerts: RadarAlert[],
  adminUrl?: string | null,
  context: RadarAlert[] = [],
): Record<string, unknown> | null {
  const notify = alerts.filter(shouldNotify)
  if (!notify.length) return null
  const lines = notify.map((a) => {
    const pages = a.pages.length ? ` (${a.pages.slice(0, 9).join(", ")})` : ""
    return `${ICON[a.severity]} **${a.title}**${pages}`
  })
  for (const c of context.filter(isPushContext)) lines.push(`${ICON.info} ${c.title}`)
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
  const context = (push.context ?? []).filter(isPushContext)
  let body = [...ordered.map(alertLine), ...context.map(alertLine), `Run status: ${status}`].join("\n")
  if (body.length > 3500) body = body.slice(0, 3497) + "..."
  return { title: NTFY_TITLE[top.kind] ?? "Lectio radar: alert", body, priority, tags, click }
}

export type WebhookStatus = "skipped" | "sent" | "failed"

export type RadarChannel = "discord" | "ntfy"

/**
 * Outcome of one channel. `http` is the response status when a response came
 * back; `error` is a static reason when none did. Never contains the URL.
 */
export interface ChannelResult {
  status: WebhookStatus
  http: number | null
  error?: "not_https" | "timeout" | "network"
}

const SKIPPED: ChannelResult = { status: "skipped", http: null }

function httpsUrl(url: string): URL | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" ? parsed : null
  } catch {
    return null
  }
}

/** Log a failed delivery: channel, HTTP status or static reason. Never the URL, body or error message. */
function logFailure(channel: RadarChannel, result: ChannelResult): ChannelResult {
  console.error("radar push failed", { channel, http: result.http, error: result.error ?? null })
  return result
}

async function post(channel: RadarChannel, url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<ChannelResult> {
  const parsed = httpsUrl(url)
  if (!parsed) return logFailure(channel, { status: "failed", http: null, error: "not_https" })
  try {
    const res = await fetchImpl(parsed.toString(), { ...init, method: "POST", redirect: "error", signal: AbortSignal.timeout(5000) })
    await res.body?.cancel().catch(() => {})
    if (res.ok) return { status: "sent", http: res.status }
    return logFailure(channel, { status: "failed", http: res.status })
  } catch (error) {
    const timeout = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
    return logFailure(channel, { status: "failed", http: null, error: timeout ? "timeout" : "network" })
  }
}

export function sendRadarWebhook(
  url: string | undefined | null,
  payload: Record<string, unknown> | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelResult> {
  if (!url || !payload) return Promise.resolve(SKIPPED)
  return post("discord", url, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, fetchImpl)
}

export function sendNtfy(
  url: string | undefined | null,
  message: NtfyMessage | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelResult> {
  if (!url || !message) return Promise.resolve(SKIPPED)
  return post("ntfy", url, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      Title: message.title,
      Priority: String(message.priority),
      Tags: message.tags.join(","),
      Click: message.click,
    },
    body: message.body,
  }, fetchImpl)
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

/** Result of delivering one push: the combined status plus every channel's own outcome. */
export interface RadarDelivery {
  type: RadarPush["type"] | null
  status: WebhookStatus
  channels: Record<RadarChannel, ChannelResult>
}

/**
 * Send one decided push to every configured channel and report each channel.
 * Shared API: the canary and other radar functions (client-telemetry watch)
 * push through this, and store the result as `details.push`.
 */
export async function deliverRadarPush(
  push: RadarPush | null,
  runStatus: string,
  env: RadarPushEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<RadarDelivery> {
  if (!push) return { type: null, status: "skipped", channels: { discord: SKIPPED, ntfy: SKIPPED } }
  const discordPayload = push.type === "problem"
    ? formatDiscordPayload(push.alerts, env.adminUrl, push.context)
    : formatDiscordRecovery(env.adminUrl)
  const [discord, ntfy] = await Promise.all([
    sendRadarWebhook(env.webhookUrl, discordPayload, fetchImpl),
    sendNtfy(env.ntfyUrl, formatNtfyMessage(push, runStatus, env.adminUrl), fetchImpl),
  ])
  return { type: push.type, status: combineStatuses([discord.status, ntfy.status]), channels: { discord, ntfy } }
}

/** What is stored in an alert row's `details.push`. */
export function pushDetails(delivery: RadarDelivery): Record<string, unknown> {
  const channel = (r: ChannelResult) => (r.error ? { status: r.status, http: r.http, error: r.error } : { status: r.status, http: r.http })
  return { type: delivery.type, status: delivery.status, channels: { discord: channel(delivery.channels.discord), ntfy: channel(delivery.channels.ntfy) } }
}

export interface RadarAlertRow extends RadarAlert {
  details: Record<string, unknown>
  webhook_status: WebhookStatus
}

/**
 * The rows to store for a run's alerts after a push decision:
 * - each alert that triggered the push gets the push status and `details.push`
 *   (so a failed key is retried once by previousRadarState),
 * - every other alert is "skipped" (not pushed this time),
 * - a recovery push adds a synthetic info row `radar_recovery`, so the outcome
 *   of a recovery is visible even on a run without alerts.
 */
export function alertRowsForRun(alerts: RadarAlert[], push: RadarPush | null, delivery: RadarDelivery): RadarAlertRow[] {
  const pushed = new Set(push?.type === "problem" ? push.newAlerts : [])
  const details = pushDetails(delivery)
  const rows: RadarAlertRow[] = alerts.map((a) => pushed.has(a)
    ? { ...a, details: { ...(a.details ?? {}), push: details }, webhook_status: delivery.status }
    : { ...a, details: { ...(a.details ?? {}) }, webhook_status: "skipped" })
  if (push?.type === "recovery") {
    const cleared = push.cleared.filter((k) => /^[a-z_]{1,60}(:[A-Za-z0-9_/-]{1,60})?$/.test(k))
    rows.push({
      severity: "info",
      kind: "radar_recovery",
      title: "Radaren er grøn igen (recovery-push)",
      pages: [],
      details: { cleared, push: details },
      webhook_status: delivery.status,
    })
  }
  return rows
}
