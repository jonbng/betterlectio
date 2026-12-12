// lectio-canary: daily, strictly read-only Lectio markup canary ("Lectio change radar").
//
// Safety model (the donor is a real student; see the migration header too):
// - Off unless LECTIO_CANARY_ENABLED=true. Bearer cron secret required.
// - Pinned to exactly one consented grant (LECTIO_CANARY_GRANT_ID). If it is
//   unset, malformed, or not an enabled grant, the run is recorded as
//   skipped/config_missing and no Lectio request is made. No fallback.
// - Takes the SAME database lease (claimed_until/claim_token) as
//   lectio-session-keepalive through claim_lectio_session_for_canary, which
//   refuses while any lease is live or ended < 10 min ago, and refuses when
//   the keepalive is unhealthy. The two can therefore never run concurrently.
// - Sends S (ASP.NET_SessionId) + non-primary cookies only, NEVER the
//   autologin key. A dead session therefore yields a login redirect, which is
//   recorded as session_dead; the canary never logs in and never rotates K.
// - Persists nothing to the credential row, with one narrow exception: if
//   Lectio ever sets a NEW non-empty autologinkeyV2 on a canary response
//   (which it should not do without being sent K), the stored K may have been
//   superseded. Dropping the new key could later make the keepalive present a
//   consumed key and trip Lectio's reuse detector, logging the donor out
//   everywhere. So, while still holding the lease, the stored jar is written
//   back with ONLY K replaced, through the keepalive's own fenced RPC
//   (complete_lectio_session_keepalive, claim-token checked), the run stops,
//   and a critical alert is raised. Rotated S / other cookies are never written.
// - Raw HTML never leaves memory. Only structural skeletons, count buckets,
//   static codes and diffs are stored (90-day retention).
// - At most 2 Lectio-touching runs per 24 h (cron + one manual).

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.8"
import {
  diffSkeletons,
  emptiedFailures,
  type HealthFailure,
  pageStatus,
  type SkeletonDiff,
} from "../_shared/lectio-canary-analyze.ts"
import { canaryGrantId, isAutologinCookieName } from "../_shared/lectio-canary-guard.ts"
import { type CanaryRunResult, runCanaryFetches } from "../_shared/lectio-canary-runner.ts"
import type { PageSkeleton } from "../_shared/lectio-skeleton.ts"
import {
  cookieJarPayload,
  decryptLectioSession,
  encryptLectioSession,
  payloadToJar,
} from "../_shared/lectio-session-crypto.ts"
import { currentKeyVersion, masterKeyForVersion } from "../_shared/lectio-session-capture.ts"
import {
  decideRadarPush,
  deliverRadarPush,
  type PriorAlert,
  type PriorRun,
  previousRadarState,
  type RadarAlert,
} from "../_shared/radar-webhook.ts"

const LEASE_SECONDS = 300
const RUN_BUDGET_MS = 100_000
const REQUEST_TIMEOUT_MS = 15_000
const GAP_MS = 2_000
const MAX_RUNS_PER_DAY = 2

interface Claim {
  status: string
  error_code?: string | null
  grant_id?: string
  student_id?: string
  school_id?: number
  key_version?: number
  ciphertext?: string
  iv?: string
  wrapped_dek?: string
  wrap_iv?: string
  claim_token?: string
}

interface AlertRow extends RadarAlert {
  details: Record<string, unknown>
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function copenhagenHour(date = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", hour: "2-digit", hourCycle: "h23" }).format(date))
}

async function finishRun(admin: SupabaseClient, runId: number, patch: Record<string, unknown>) {
  const { error } = await admin.from("lectio_canary_runs").update({ ...patch, finished_at: new Date().toISOString() }).eq("id", runId)
  if (error) console.error("lectio-canary: could not finish run", { runId, message: error.message })
}

/** Radar state left by earlier runs (see previousRadarState). Fails open to "unknown" (null). */
async function loadPreviousRadarState(admin: SupabaseClient, runId: number): Promise<string[] | null> {
  const { data: runs, error } = await admin
    .from("lectio_canary_runs")
    .select("id, status")
    .lt("id", runId)
    .neq("status", "running")
    .order("id", { ascending: false })
    .limit(20)
  if (error || !runs?.length) return null
  const ids = (runs as PriorRun[]).map((r) => r.id)
  const { data: alerts, error: alertsError } = await admin
    .from("lectio_radar_alerts")
    .select("run_id, severity, kind, title, pages")
    .in("run_id", ids)
  if (alertsError) return null
  return previousRadarState(runs as PriorRun[], (alerts ?? []) as PriorAlert[])
}

/**
 * Store this run's alerts and push only on a state change (new problem or
 * recovery to green) to the configured channels (RADAR_WEBHOOK_URL Discord,
 * RADAR_NTFY_URL ntfy). Runs even with no alerts so a recovery can be sent.
 */
async function recordAlerts(admin: SupabaseClient, runId: number, alerts: AlertRow[], runStatus: string) {
  const webhookUrl = Deno.env.get("RADAR_WEBHOOK_URL")
  const ntfyUrl = Deno.env.get("RADAR_NTFY_URL")
  let pushStatus: "skipped" | "sent" | "failed" = "skipped"
  if (webhookUrl || ntfyUrl) {
    const previous = await loadPreviousRadarState(admin, runId)
    const push = decideRadarPush(previous, alerts, runStatus)
    pushStatus = await deliverRadarPush(push, runStatus, { webhookUrl, ntfyUrl, adminUrl: Deno.env.get("RADAR_ADMIN_URL") })
    if (push) console.log("lectio-canary: radar push", { runId, type: push.type, status: pushStatus })
  }
  if (!alerts.length) return
  const { error } = await admin.from("lectio_radar_alerts").insert(alerts.map((a) => ({
    run_id: runId,
    severity: a.severity,
    kind: a.kind,
    title: a.title,
    pages: a.pages,
    details: a.details,
    webhook_status: pushStatus,
  })))
  if (error) console.error("lectio-canary: could not record alerts", { runId, message: error.message })
}

/** Narrow write-back: stored jar with only the autologin key replaced, fenced by the claim token. */
async function persistUnexpectedAutologinKey(
  admin: SupabaseClient,
  claim: Required<Pick<Claim, "grant_id" | "student_id" | "school_id" | "claim_token">>,
  storedJar: Map<string, string>,
  newKey: string,
): Promise<boolean> {
  const jar = new Map(storedJar)
  let replaced = false
  for (const name of jar.keys()) {
    if (isAutologinCookieName(name)) {
      jar.set(name, newKey)
      replaced = true
    }
  }
  if (!replaced) jar.set("autologinkeyV2", newKey)
  const version = currentKeyVersion()
  const encrypted = await encryptLectioSession(
    cookieJarPayload(jar, claim.student_id, String(claim.school_id)),
    masterKeyForVersion(version),
    version,
  )
  const { data, error } = await admin.rpc("complete_lectio_session_keepalive", {
    p_grant_id: claim.grant_id,
    p_claim_token: claim.claim_token,
    p_key_version: encrypted.keyVersion,
    p_ciphertext: encrypted.ciphertext,
    p_iv: encrypted.iv,
    p_wrapped_dek: encrypted.wrappedDek,
    p_wrap_iv: encrypted.wrapIv,
  })
  if (error) return false
  return Boolean(data)
}

interface PreviousPage {
  skeleton_hash: string
  counts: Record<string, string> | null
}

async function previousPage(admin: SupabaseClient, page: string, runId: number): Promise<PreviousPage | null> {
  const { data } = await admin
    .from("lectio_canary_pages")
    .select("skeleton_hash, counts")
    .eq("page", page)
    .lt("run_id", runId)
    .not("skeleton_hash", "is", null)
    .order("run_id", { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data as PreviousPage | null) ?? null
}

async function loadSkeleton(admin: SupabaseClient, page: string, hash: string): Promise<PageSkeleton | null> {
  const { data } = await admin
    .from("lectio_canary_skeletons")
    .select("skeleton")
    .eq("page", page)
    .eq("hash", hash)
    .maybeSingle()
  return (data?.skeleton as PageSkeleton | undefined) ?? null
}

async function storeResults(admin: SupabaseClient, runId: number, run: CanaryRunResult): Promise<{
  alerts: AlertRow[]
  status: string
  pagesOk: number
  version: string | null
}> {
  const alerts: AlertRow[] = []
  const broken: string[] = []
  const degraded: Array<{ page: string; codes: string[] }> = []
  const majorChanges: Array<{ page: string; diff: SkeletonDiff }> = []
  const minorChanges: string[] = []
  const errored: Array<{ page: string; outcome: string; http_status: number | null }> = []
  let pagesOk = 0
  let version: string | null = null
  const rows: Record<string, unknown>[] = []
  const nowIso = new Date().toISOString()

  for (const result of run.pages) {
    const base = {
      run_id: runId,
      page: result.page.key,
      http_status: result.httpStatus,
      error_code: result.code,
      duration_ms: result.durationMs,
    }
    if (!result.analysis) {
      const status = result.outcome === "skipped" ? "skipped" : result.outcome === "session_dead" ? "session_dead" : "error"
      rows.push({ ...base, status, error_code: result.code ?? result.outcome })
      // Lectio maintenance/503 gets its own info alert; don't page for it.
      if (status === "error" && result.outcome !== "lectio_unavailable") errored.push({ page: result.page.key, outcome: result.outcome, http_status: result.httpStatus })
      continue
    }
    const a = result.analysis
    version ??= a.lectioVersion
    const prev = await previousPage(admin, result.page.key, runId)
    let diff: SkeletonDiff | null = null
    if (prev && prev.skeleton_hash !== a.hash) {
      const baseline = await loadSkeleton(admin, result.page.key, prev.skeleton_hash)
      if (baseline) diff = diffSkeletons(baseline, a.skeleton)
    }
    const failures: HealthFailure[] = [...a.failures, ...emptiedFailures(result.page.key, a.counts, prev?.counts ?? null)]
    const status = pageStatus(failures, diff)

    const { error: skeletonError } = await admin
      .from("lectio_canary_skeletons")
      .upsert({ page: result.page.key, hash: a.hash, skeleton: a.skeleton, last_seen_at: nowIso }, { onConflict: "page,hash" })
    if (skeletonError) console.error("lectio-canary: skeleton upsert failed", { page: result.page.key, message: skeletonError.message })

    rows.push({
      ...base,
      status,
      skeleton_hash: a.hash,
      baseline_hash: prev?.skeleton_hash ?? null,
      counts: a.counts,
      anchors: a.anchors,
      failures,
      diff,
      lectio_version: a.lectioVersion,
      truncated: a.skeleton.truncated,
    })
    if (status === "ok" || status === "changed") pagesOk++
    if (status === "broken") broken.push(result.page.key)
    if (status === "degraded") degraded.push({ page: result.page.key, codes: failures.map((f) => f.code) })
    if (diff?.significance === "major") majorChanges.push({ page: result.page.key, diff })
    else if (diff?.significance === "minor") minorChanges.push(result.page.key)
  }

  const { error: pagesError } = await admin.from("lectio_canary_pages").insert(rows)
  if (pagesError) console.error("lectio-canary: page insert failed", { runId, message: pagesError.message })

  if (broken.length) {
    alerts.push({
      severity: "critical", kind: "health_failed", title: "Lectio-markup ser ud til at være brudt (anker-tabel mangler)",
      pages: broken, details: { pages: broken },
    })
  }
  if (degraded.length) {
    alerts.push({
      severity: "warn", kind: "health_degraded", title: "Sider mangler forventet indhold (tom/ankre)",
      pages: degraded.map((d) => d.page), details: { pages: degraded },
    })
  }
  if (majorChanges.length) {
    alerts.push({
      severity: "warn", kind: "markup_changed", title: "Lectio-markup ændret (ids/tabeller/kolonner)",
      pages: majorChanges.map((m) => m.page),
      details: {
        pages: majorChanges.map((m) => ({
          page: m.page, ids_removed: m.diff.ids.removed, tables_removed: m.diff.tables.removed, tables_changed: m.diff.tables.changed,
        })),
      },
    })
  }
  if (minorChanges.length) {
    alerts.push({ severity: "info", kind: "markup_drift", title: "Mindre markup-ændringer", pages: minorChanges, details: { pages: minorChanges } })
  }
  if (errored.length) {
    alerts.push({ severity: "warn", kind: "canary_error", title: "Canary kunne ikke hente nogle sider", pages: errored.map((e) => e.page), details: { pages: errored } })
  }

  const statuses = rows.map((r) => String(r.status))
  const status = statuses.includes("broken") ? "broken"
    : statuses.includes("degraded") || statuses.includes("error") ? "degraded"
    : statuses.includes("changed") ? "changed"
    : "ok"
  return { alerts, status, pagesOk, version }
}

async function previousVersion(admin: SupabaseClient, runId: number): Promise<string | null> {
  const { data } = await admin
    .from("lectio_canary_runs")
    .select("lectio_version")
    .lt("id", runId)
    .not("lectio_version", "is", null)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data?.lectio_version as string | undefined) ?? null
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
  const expected = Deno.env.get("LECTIO_CANARY_CRON_SECRET") ?? Deno.env.get("LECTIO_KEEPALIVE_CRON_SECRET")
  if (!expected || req.headers.get("authorization") !== `Bearer ${expected}`) {
    return json({ error: "Unauthorized" }, 401)
  }
  if (Deno.env.get("LECTIO_CANARY_ENABLED") !== "true") return json({ ok: true, disabled: true })

  let source = "manual"
  try {
    const body = await req.json() as { source?: unknown }
    if (body?.source === "supabase-cron") source = "cron"
  } catch { /* empty body = manual */ }
  // Cron fires at 04:15 and 05:15 UTC; only the one that is 06:15 in Copenhagen runs.
  if (source === "cron" && copenhagenHour() !== 6) return json({ ok: true, skipped: "outside_window" })

  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "")

  // Fail closed before anything else touches the donor credential.
  const grantIdSetting = canaryGrantId(Deno.env.get("LECTIO_CANARY_GRANT_ID"))
  if (!grantIdSetting) {
    const { data: cfgRow } = await admin
      .from("lectio_canary_runs")
      .insert({ trigger: source, status: "skipped", skip_reason: "config_missing", finished_at: new Date().toISOString() })
      .select("id")
      .single()
    if (cfgRow) {
      await recordAlerts(admin, Number(cfgRow.id), [{
        severity: "warn", kind: "canary_config_missing", title: "Canary sprunget over: LECTIO_CANARY_GRANT_ID mangler/ugyldig",
        pages: [], details: { reason: "config_missing" },
      }], "skipped")
    }
    return json({ ok: true, skipped: "config_missing" })
  }

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { count, error: countError } = await admin
    .from("lectio_canary_runs")
    .select("id", { count: "exact", head: true })
    .gte("started_at", since)
    .gt("lectio_requests", 0)
  if (countError) return json({ error: "Run cap check failed" }, 500)
  if ((count ?? 0) >= MAX_RUNS_PER_DAY) return json({ ok: true, skipped: "run_cap" })

  const { data: runRow, error: runError } = await admin
    .from("lectio_canary_runs")
    .insert({ trigger: source, status: "running" })
    .select("id")
    .single()
  if (runError || !runRow) return json({ error: "Could not start run" }, 500)
  const runId = Number(runRow.id)

  const { data: claimData, error: claimError } = await admin.rpc("claim_lectio_session_for_canary", {
    p_grant_id: grantIdSetting,
    p_lease_seconds: LEASE_SECONDS,
  })
  const claim = (claimData ?? { status: "claim_failed" }) as Claim
  if (claimError || claim.status !== "claimed") {
    const reason = claimError ? "claim_failed" : claim.status
    // A credential the keepalive disabled (e.g. session_expired) means the session is dead.
    const dead = reason === "credential_disabled"
    await finishRun(admin, runId, {
      status: dead ? "session_dead" : "skipped",
      session_dead: dead,
      skip_reason: reason,
      summary: { keepalive_error: claim.error_code ?? null },
    })
    const alert: AlertRow = dead
      ? { severity: "critical", kind: "session_dead", title: "Donor-sessionen er død (keepalive har deaktiveret den)", pages: [], details: { reason, keepalive_error: claim.error_code ?? null } }
      : { severity: reason === "busy" ? "info" : "warn", kind: "canary_skipped", title: `Canary sprunget over: ${reason}`, pages: [], details: { reason, keepalive_error: claim.error_code ?? null } }
    await recordAlerts(admin, runId, [alert], dead ? "session_dead" : "skipped")
    return json({ ok: true, runId, skipped: reason })
  }

  const grantId = claim.grant_id!
  if (String(grantId).toLowerCase() !== grantIdSetting) {
    // Cannot happen with the RPC's exact-match filter; refuse anyway, release, and stop.
    await admin.rpc("release_lectio_session_canary_claim", { p_grant_id: grantId, p_claim_token: claim.claim_token })
    await finishRun(admin, runId, { status: "skipped", skip_reason: "config_missing" })
    return json({ ok: false, runId, skipped: "config_missing" }, 500)
  }
  const claimToken = claim.claim_token!
  const studentId = String(claim.student_id)
  const schoolId = String(claim.school_id)
  let leaseReleased = false
  let run: CanaryRunResult | null = null
  let storedJar: Map<string, string> | null = null
  let fatal: string | null = null
  let rotationPersisted: boolean | null = null
  // Count this run against the daily cap even if the worker dies mid-run.
  await admin.from("lectio_canary_runs").update({ lectio_requests: 1 }).eq("id", runId)

  try {
    const payload = await decryptLectioSession(
      { keyVersion: claim.key_version!, ciphertext: claim.ciphertext!, iv: claim.iv!, wrappedDek: claim.wrapped_dek!, wrapIv: claim.wrap_iv! },
      masterKeyForVersion(claim.key_version!),
      studentId,
      schoolId,
    )
    storedJar = payloadToJar(payload)
    run = await runCanaryFetches({
      schoolId,
      jar: storedJar,
      deadline: Date.now() + RUN_BUDGET_MS,
      gapMs: GAP_MS,
      timeoutMs: REQUEST_TIMEOUT_MS,
    })
    if (run.newAutologinKey) {
      rotationPersisted = await persistUnexpectedAutologinKey(
        admin,
        { grant_id: grantId, student_id: studentId, school_id: Number(schoolId), claim_token: claimToken },
        storedJar,
        run.newAutologinKey,
      )
      // complete_lectio_session_keepalive clears the claim when it succeeds.
      leaseReleased = rotationPersisted
    }
  } catch (error) {
    fatal = error instanceof DOMException && error.name === "OperationError" ? "decrypt_failed"
      : error instanceof Error && error.name === "CanaryGuardError" ? "guard_violation"
      : "canary_failed"
    console.error("lectio-canary: run failed", { runId, fatal })
  } finally {
    storedJar = null
    if (!leaseReleased) {
      const { error } = await admin.rpc("release_lectio_session_canary_claim", { p_grant_id: grantId, p_claim_token: claimToken })
      if (error) console.error("lectio-canary: could not release lease", { runId })
    }
  }

  if (!run) {
    await finishRun(admin, runId, { status: "error", skip_reason: fatal, lectio_requests: 0 })
    await recordAlerts(admin, runId, [{ severity: "warn", kind: "canary_error", title: `Canary fejlede: ${fatal}`, pages: [], details: { reason: fatal } }], "error")
    return json({ ok: false, runId, error: fatal }, 500)
  }

  const stored = await storeResults(admin, runId, run)
  const alerts = stored.alerts
  const sessionDead = run.stopReason === "session_dead"
  if (sessionDead) {
    alerts.unshift({
      severity: "critical", kind: "session_dead",
      title: "Donor-sessionen er død (Lectio sendte login). Canary loggede IKKE ind.",
      pages: run.pages.filter((p) => p.outcome === "session_dead").map((p) => p.page.key),
      details: { stop_reason: run.stopReason },
    })
  }
  if (run.newAutologinKey) {
    alerts.unshift({
      severity: "critical", kind: "unexpected_autologin_cookie",
      title: rotationPersisted
        ? "Lectio udstedte en ny autologin-nøgle til canary; gemt under lease, kørslen stoppet"
        : "Lectio udstedte en ny autologin-nøgle til canary; KUNNE IKKE gemmes. Tjek donor-sessionen nu",
      pages: [], details: { persisted: rotationPersisted },
    })
  }
  if (run.autologinCleared) {
    alerts.unshift({ severity: "critical", kind: "autologin_cleared", title: "Lectio sendte tom autologin-nøgle (mulig tilbagekaldelse)", pages: [], details: {} })
  }
  if (run.stopReason === "lectio_unavailable") {
    alerts.push({ severity: "info", kind: "lectio_unavailable", title: "Lectio svarede utilgængelig/vedligehold; kørslen stoppet", pages: [], details: {} })
  }
  if (run.stopReason === "blocked") {
    alerts.push({ severity: "warn", kind: "canary_blocked", title: "Guard blokerede et redirect; kørslen stoppet", pages: [], details: {} })
  }
  if (stored.version) {
    const before = await previousVersion(admin, runId)
    if (before && before !== stored.version) {
      alerts.push({ severity: "info", kind: "version_changed", title: `Lectio version ${before} → ${stored.version}`, pages: [], details: { before, after: stored.version } })
    }
  }

  const status = sessionDead ? "session_dead" : run.newAutologinKey ? "error" : stored.status
  await finishRun(admin, runId, {
    status,
    session_dead: sessionDead,
    stop_reason: run.stopReason,
    lectio_version: stored.version,
    pages_total: run.pages.length,
    pages_ok: stored.pagesOk,
    lectio_requests: run.requests,
    summary: {
      autologin_cookie: Boolean(run.newAutologinKey),
      autologin_persisted: rotationPersisted,
      autologin_cleared: run.autologinCleared,
      session_id_changed: run.sessionIdChanged,
    },
  })
  await recordAlerts(admin, runId, alerts, status)

  const { error: pruneError } = await admin.rpc("prune_lectio_canary_history")
  if (pruneError) console.error("lectio-canary: prune failed", { message: pruneError.message })

  return json({ ok: true, runId, status, requests: run.requests, alerts: alerts.length })
})
