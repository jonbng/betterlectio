// radar-watch: hourly automated alerts on client parser telemetry (Lectio change radar).
//
// Reads PostHog parser_run / page_fallback / load_completed aggregates with a
// read-only HogQL key (Edge secret POSTHOG_RADAR_READ_KEY, optional
// POSTHOG_RADAR_HOST / POSTHOG_RADAR_PROJECT_ID), runs the pure rules in
// _shared/radar-watch-rules.ts, dedupes against its own rows in
// lectio_radar_alerts (run_id null, details.watch_key) and pushes fresh warn+
// alerts through deliverRadarPush (RADAR_WEBHOOK_URL / RADAR_NTFY_URL).
// It never contacts Lectio and never writes anything but lectio_radar_alerts.
//
// Auth: bearer = SUPABASE_SERVICE_ROLE_KEY, or the cron secret
// RADAR_WATCH_CRON_SECRET (falls back to LECTIO_KEEPALIVE_CRON_SECRET).
// ?test=1 and ?dry=1 are service-role only. Inert unless
// RADAR_WATCH_ENABLED=true (test and dry work regardless). Deploy with
// --no-verify-jwt (the cron bearer is not a JWT); supabase/config.toml pins
// [functions.radar-watch] verify_jwt = false so a plain deploy keeps it off.
// Modes: see handler.ts.

import { createClient } from "npm:@supabase/supabase-js@2.49.8"
import { createHogqlRunner } from "../_shared/posthog-hogql.ts"
import type { PriorWatchRow, RemoteRule } from "../_shared/radar-watch-rules.ts"
import { WATCH_KINDS } from "../_shared/radar-watch-rules.ts"
import { type AlertInsert, handleRadarWatch, type WatchStore } from "./handler.ts"

const env = (name: string) => Deno.env.get(name)

function store(): WatchStore {
  const admin = createClient(env("SUPABASE_URL") ?? "", env("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return {
    async loadPrior(sinceIso: string): Promise<PriorWatchRow[]> {
      const { data, error } = await admin
        .from("lectio_radar_alerts")
        .select("kind, created_at, webhook_status, watch_key:details->>watch_key")
        .in("kind", [...WATCH_KINDS])
        .is("run_id", null)
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .limit(2000)
      if (error) throw new Error("load_prior_failed")
      return (data ?? []) as unknown as PriorWatchRow[]
    },
    async loadRules(sinceIso: string): Promise<RemoteRule[]> {
      const { data, error } = await admin
        .from("extension_remote_config_rules")
        .select("id, key, mode, created_at, updated_at, school_ids, browsers, min_version, max_version")
        .gte("updated_at", sinceIso)
        .order("updated_at", { ascending: false })
        .limit(200)
      if (error) throw new Error("load_rules_failed")
      return (data ?? []) as unknown as RemoteRule[]
    },
    async insertAlerts(rows: AlertInsert[]): Promise<void> {
      const { error } = await admin.from("lectio_radar_alerts").insert(rows)
      if (error) throw new Error("insert_failed")
    },
  }
}

Deno.serve((req: Request) =>
  handleRadarWatch(req, {
    env,
    now: () => new Date(),
    store: store(),
    hogql: (e) => {
      const apiKey = e("POSTHOG_RADAR_READ_KEY")
      return apiKey ? createHogqlRunner({ apiKey, host: e("POSTHOG_RADAR_HOST"), projectId: e("POSTHOG_RADAR_PROJECT_ID") }) : null
    },
  })
)
