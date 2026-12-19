-- Lectio change radar: hourly client-telemetry watch (radar-watch).
-- PROPOSED, NOT APPLIED. Owner approval required.
--
-- Safe to apply on prod: one new partial index, one new SECURITY DEFINER
-- scheduling function and one pg_cron job. No table, column or constraint
-- changes, no data writes.
--
-- * Alert kinds: lectio_radar_alerts.kind is constrained only by the regex
--   '^[a-z_]{1,60}$' (20261212190000_add_lectio_canary.sql). The new kinds
--   client_spike, client_school_break, client_new_reason, client_silent,
--   kill_reach, native_parse, client_daily, radar_watch_error and radar_test
--   all match it, so NO constraint widening is needed. The guarded block
--   below only fails loudly if someone replaced that constraint with an enum
--   list in the meantime.
-- * radar-watch rows have run_id NULL (they belong to no canary run) and carry
--   details.watch_key. The canary's own dedupe reads only rows of its runs
--   (run_id IN ...), so the two never see each other's state.
-- * The cron job is inert until the function is deployed AND the Edge secret
--   RADAR_WATCH_ENABLED=true is set (until then each tick gets a 404 or
--   {"disabled":true}). It also needs POSTHOG_RADAR_READ_KEY (a PostHog
--   personal API key with query:read only); without it a run records one
--   radar_watch_error alert per 12 h.
-- * Deploy (REQUIRED: gateway JWT verification must be OFF for radar-watch):
--   supabase/config.toml must contain
--       [functions.radar-watch]
--       verify_jwt = false
--   (it does on the radar2/supabase-radar-watch branch), and deploy with
--       bunx supabase functions deploy radar-watch --no-verify-jwt
--   The cron bearer is not a JWT; the function checks it itself. With
--   verify_jwt on, every hourly tick gets a 401 at the gateway, the function
--   never runs, and nothing alerts (radar-watch is the only thing that could).
--   After deploy, check the next tick returned 200, not 401:
--       select status_code, created from net._http_response
--       order by created desc limit 5;
-- * Self-monitoring: if any single query (or the rule load) fails after one
--   retry for transient errors, the run raises
--   radar_watch_error:<query>:<code> (warn, 12 h cooldown); all queries
--   failing raises one radar_watch_error:<codes>.
--
-- Vault: reuses lectio_keepalive_project_url / lectio_keepalive_cron_secret
-- unless radar_watch_project_url / radar_watch_cron_secret exist. The bearer
-- must equal Edge secret RADAR_WATCH_CRON_SECRET (or, if unset,
-- LECTIO_KEEPALIVE_CRON_SECRET).

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ── Kind constraint check (no change expected) ─────────────────────────────

do $$
declare
  v_def text;
begin
  for v_def in
    select pg_get_constraintdef(c.oid)
      from pg_constraint c
     where c.conrelid = 'public.lectio_radar_alerts'::regclass
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ilike '%kind%'
  loop
    if v_def not like '%^[a-z_]{1,60}$%' then
      raise exception 'lectio_radar_alerts.kind constraint changed (%); widen it for the radar-watch kinds before applying', v_def;
    end if;
  end loop;
end;
$$;

-- ── Dedupe read path ──────────────────────────────────────────────────────
-- radar-watch reads its own rows of the last 14 days every hour:
--   where run_id is null and kind in (...) and created_at >= now() - 14 days.

create index if not exists lectio_radar_alerts_watch_idx
  on public.lectio_radar_alerts (kind, created_at desc)
  where run_id is null;

-- ── Schedule: hourly at :05, weekdays 07-22 Europe/Copenhagen ─────────────
-- pg_cron runs in UTC: 05:05-21:05 UTC Mon-Fri covers 06-22 CET and
-- 07-23 CEST; the function itself only evaluates weekdays 07:00-22:59
-- Copenhagen and answers the other ticks with skipped/outside_window.
-- :05 keeps it off the keepalive's :00/:30 and the canary's :15.

create or replace function public.schedule_radar_watch()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id bigint;
begin
  if not exists (
       select 1 from vault.decrypted_secrets
       where name in ('radar_watch_project_url', 'lectio_keepalive_project_url')
         and nullif(decrypted_secret, '') is not null
     ) or not exists (
       select 1 from vault.decrypted_secrets
       where name in ('radar_watch_cron_secret', 'lectio_keepalive_cron_secret')
         and nullif(decrypted_secret, '') is not null
     ) then
    raise exception 'Missing radar-watch/keepalive project URL or cron secret in Vault';
  end if;

  perform cron.unschedule(jobid) from cron.job where jobname = 'radar-watch';

  select cron.schedule(
    'radar-watch',
    '5 5-21 * * 1-5',
    $cron$select net.http_post(
      url := rtrim((select decrypted_secret from vault.decrypted_secrets where name in ('radar_watch_project_url','lectio_keepalive_project_url') and nullif(decrypted_secret, '') is not null order by (name = 'radar_watch_project_url') desc, created_at desc limit 1), '/') || '/functions/v1/radar-watch',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name in ('radar_watch_cron_secret','lectio_keepalive_cron_secret') and nullif(decrypted_secret, '') is not null order by (name = 'radar_watch_cron_secret') desc, created_at desc limit 1)),
      body := '{"source":"supabase-cron"}'::jsonb,
      timeout_milliseconds := 60000
    );$cron$
  ) into v_job_id;
  return v_job_id;
end;
$$;

revoke all on function public.schedule_radar_watch() from public, anon, authenticated;
grant execute on function public.schedule_radar_watch() to service_role;

do $$
begin
  if exists (
       select 1 from vault.decrypted_secrets
       where name in ('radar_watch_project_url', 'lectio_keepalive_project_url')
         and nullif(decrypted_secret, '') is not null
     ) and exists (
       select 1 from vault.decrypted_secrets
       where name in ('radar_watch_cron_secret', 'lectio_keepalive_cron_secret')
         and nullif(decrypted_secret, '') is not null
     ) then
    perform public.schedule_radar_watch();
  else
    raise notice 'radar-watch not scheduled: add Vault secrets, then call public.schedule_radar_watch()';
  end if;
end;
$$;

comment on function public.schedule_radar_watch() is
  'Lectio change radar: (re)schedules the hourly radar-watch client-telemetry alert job (weekdays, :05 UTC 05-21; the function gates to 07-22 Copenhagen).';

-- Rollback:
--   select cron.unschedule(jobid) from cron.job where jobname = 'radar-watch';
--   drop function if exists public.schedule_radar_watch();
--   drop index if exists public.lectio_radar_alerts_watch_idx;
