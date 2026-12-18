# radar-watch

Hourly alerts on client parser telemetry (Lectio change radar). It reads
PostHog aggregates with a read-only HogQL key, runs the pure rules in
`../_shared/radar-watch-rules.ts`, dedupes against its own rows in
`lectio_radar_alerts` (`run_id` null, `details.watch_key`) and pushes fresh
warn+ alerts through `../_shared/radar-webhook.ts`. It never contacts Lectio
and writes nothing except `lectio_radar_alerts`.

## Deploy (required steps)

1. **Gateway JWT verification must be off.** `supabase/config.toml` must hold

   ```toml
   [functions.radar-watch]
   verify_jwt = false
   ```

   and the deploy command is

   ```sh
   bunx supabase functions deploy radar-watch --no-verify-jwt
   ```

   The pg_cron bearer is the cron secret, not a JWT. With `verify_jwt` on,
   every tick gets a 401 at the gateway, the function never runs, and nothing
   alerts, because radar-watch is the only thing that could.
   `handler.test.ts` fails if the config entry is missing.
2. Edge secrets: `POSTHOG_RADAR_READ_KEY` (PostHog personal API key, scope
   `query:read` only), `RADAR_WATCH_CRON_SECRET` (optional, falls back to
   `LECTIO_KEEPALIVE_CRON_SECRET`), the push channels `RADAR_WEBHOOK_URL` /
   `RADAR_NTFY_URL`, and `RADAR_WATCH_ENABLED=true` last.
3. The owner applies the migration
   `plan/proposed-migrations/20261218100000_radar_watch.sql` (index plus
   `schedule_radar_watch()`, cron `5 5-21 * * 1-5` UTC).
4. Check one tick: `select status_code, created from net._http_response
   order by created desc limit 5;` must show 200, not 401. Then
   `POST ?test=1` with the service role sends one test push per channel.

## Modes

`POST` only. Cron (`{"source":"supabase-cron"}`) runs weekdays 07:00-22:59
Copenhagen. Manual (no source) skips the window check. `?dry=1` and `?test=1`
are service role only and work while disabled. Details: `handler.ts`.

## Self-monitoring

- A query failing with a transient error (429, 5xx, network, unreadable
  body) is retried once. 4xx and timeouts are not retried.
- Any query (or the remote-config rule load) that still fails raises
  `radar_watch_error:<query>:<code>` (warn, pushed, 12 h cooldown), so one
  broken query cannot switch its rule off silently. All queries failing
  raises one `radar_watch_error:<codes>`.
- A failed alert insert is retried once. If it still fails, the run answers
  `ok:false, recorded:false`, and the next run pushes the same alerts again
  (at most hourly while the database is down). That is accepted on purpose:
  a repeated push is better than a dropped one.

## Known limits

- **A7 native_parse is blind today.** No native client sends `parser_run`
  yet, and `load_completed.failure_code` never equals `parsing` /
  `parsing_error` in live data (Android sends R8-minified class names,
  iOS sends `parsing_error` only for `LectioError.parsingError`). A quiet A7
  says nothing about the apps until native `parser_run` schema 2 ships.
- **A6 kill_reach** only reports "not reached" as a pushed warning for an
  untargeted rule. A rule narrowed by `school_ids`, a version bound or a
  browser subset may legitimately reach nobody, so its miss is info
  (recorded, not pushed). v2 fields (`platform`, `expires_at`) are not read
  yet. The reached-users count is an upper bound over the rule's 7-day
  fallback groups.
- **A4** has an absolute floor only in weekday school hours (09:00-14:59
  Copenhagen, fewer than 10 extension + native users in 2 h). A total outage
  in the evening is caught at 09:05 the next school day.
