-- Lectio change radar, part B: daily read-only donor-session canary.
-- PROPOSED, NOT APPLIED. Owner approval required.
--
-- Safe to apply on prod: only NEW tables/functions plus one cron job. Nothing
-- existing is altered. The cron job is inert until the Edge secret
-- LECTIO_CANARY_ENABLED=true is set AND the lectio-canary function is deployed
-- (until then pg_net just gets a 404/disabled answer once or twice a day).
--
-- Donor safety contract (enforced here and in functions/lectio-canary):
-- * Exactly one consented grant: claim_lectio_session_for_canary REQUIRES
--   p_grant_id (Edge secret LECTIO_CANARY_GRANT_ID) and never falls back to
--   another grant. Missing/unknown id => 'config_missing', no Lectio request.
-- * The canary takes the SAME lease as lectio-session-keepalive
--   (lectio_session_credentials.claimed_until / claim_token), so the two never
--   run concurrently. It refuses while any lease is live or ended < 10 min ago
--   (a crashed holder's in-flight request is long dead by then), and refuses
--   while the keepalive is failing (consecutive_failures > 0 or no success in
--   the last 45 min) - in that state the canary has nothing safe to add.
-- * Releasing the lease never touches the encrypted jar, next_keepalive_at,
--   failure counters or last_error_code. The only write-back path is the
--   keepalive's existing claim-token-fenced complete_lectio_session_keepalive,
--   used solely if Lectio ever hands the canary a new autologin key.
-- * Every claim is audited in lectio_session_access_audit (accessor lectio-canary).
-- * Stored data is structural only (skeletons, count buckets, codes, diffs).
--   Skeletons of a known donor are still treated as pseudonymous personal
--   data: 90-day retention, service-role only.
--
-- Vault: reuses lectio_keepalive_project_url / lectio_keepalive_cron_secret
-- unless lectio_canary_project_url / lectio_canary_cron_secret exist. The
-- bearer must equal Edge secret LECTIO_CANARY_CRON_SECRET (or, if unset,
-- LECTIO_KEEPALIVE_CRON_SECRET).

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ── Tables ────────────────────────────────────────────────────────────────

create table public.lectio_canary_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  trigger text not null default 'cron' check (trigger in ('cron', 'manual')),
  status text not null default 'running' check (status in (
    'running', 'ok', 'changed', 'degraded', 'broken', 'session_dead', 'skipped', 'error'
  )),
  session_dead boolean not null default false,
  skip_reason text check (skip_reason is null or length(skip_reason) <= 100),
  stop_reason text check (stop_reason is null or length(stop_reason) <= 100),
  lectio_version text check (lectio_version is null or lectio_version ~ '^[0-9]{1,3}\.[0-9]{1,4}$'),
  pages_total integer not null default 0 check (pages_total >= 0),
  pages_ok integer not null default 0 check (pages_ok >= 0),
  lectio_requests integer not null default 0 check (lectio_requests >= 0),
  summary jsonb not null default '{}'::jsonb
);

create index lectio_canary_runs_started_idx on public.lectio_canary_runs (started_at desc);

-- One row per (structure, page). Today's skeleton is stored only when its
-- hash is new, so unchanged days cost one small upsert.
create table public.lectio_canary_skeletons (
  page text not null check (page ~ '^[a-z_]{1,40}$'),
  hash text not null check (hash ~ '^[0-9a-f]{32}$'),
  skeleton jsonb not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (page, hash)
);

create table public.lectio_canary_pages (
  id bigint generated always as identity primary key,
  run_id bigint not null references public.lectio_canary_runs(id) on delete cascade,
  page text not null check (page ~ '^[a-z_]{1,40}$'),
  status text not null check (status in ('ok', 'changed', 'degraded', 'broken', 'session_dead', 'error', 'skipped')),
  http_status integer,
  error_code text check (error_code is null or length(error_code) <= 100),
  skeleton_hash text check (skeleton_hash is null or skeleton_hash ~ '^[0-9a-f]{32}$'),
  baseline_hash text check (baseline_hash is null or baseline_hash ~ '^[0-9a-f]{32}$'),
  counts jsonb,
  anchors jsonb,
  failures jsonb,
  diff jsonb,
  lectio_version text,
  truncated boolean not null default false,
  duration_ms integer,
  created_at timestamptz not null default now()
);

create index lectio_canary_pages_run_idx on public.lectio_canary_pages (run_id);
create index lectio_canary_pages_page_idx on public.lectio_canary_pages (page, run_id desc) where skeleton_hash is not null;

create table public.lectio_radar_alerts (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  run_id bigint references public.lectio_canary_runs(id) on delete cascade,
  severity text not null check (severity in ('info', 'warn', 'critical')),
  kind text not null check (kind ~ '^[a-z_]{1,60}$'),
  title text not null check (length(title) between 1 and 300),
  pages text[] not null default '{}',
  details jsonb not null default '{}'::jsonb,
  webhook_status text not null default 'skipped' check (webhook_status in ('skipped', 'sent', 'failed')),
  acknowledged_at timestamptz,
  acknowledged_by text check (acknowledged_by is null or length(acknowledged_by) <= 200)
);

create index lectio_radar_alerts_created_idx on public.lectio_radar_alerts (created_at desc);
create index lectio_radar_alerts_open_idx on public.lectio_radar_alerts (created_at desc) where acknowledged_at is null;

alter table public.lectio_canary_runs enable row level security;
alter table public.lectio_canary_skeletons enable row level security;
alter table public.lectio_canary_pages enable row level security;
alter table public.lectio_radar_alerts enable row level security;

revoke all on public.lectio_canary_runs from public, anon, authenticated;
revoke all on public.lectio_canary_skeletons from public, anon, authenticated;
revoke all on public.lectio_canary_pages from public, anon, authenticated;
revoke all on public.lectio_radar_alerts from public, anon, authenticated;
revoke all on sequence public.lectio_canary_runs_id_seq from public, anon, authenticated;
revoke all on sequence public.lectio_canary_pages_id_seq from public, anon, authenticated;
revoke all on sequence public.lectio_radar_alerts_id_seq from public, anon, authenticated;

grant select, insert, update, delete on public.lectio_canary_runs to service_role;
grant select, insert, update, delete on public.lectio_canary_skeletons to service_role;
grant select, insert, update, delete on public.lectio_canary_pages to service_role;
grant select, insert, update, delete on public.lectio_radar_alerts to service_role;
grant usage, select on sequence public.lectio_canary_runs_id_seq to service_role;
grant usage, select on sequence public.lectio_canary_pages_id_seq to service_role;
grant usage, select on sequence public.lectio_radar_alerts_id_seq to service_role;

-- ── Lease: claim / release (shares the keepalive's lease columns) ──────────

-- p_grant_id is REQUIRED: the canary may only ever touch the one grant whose
-- donor consented to it (Edge secret LECTIO_CANARY_GRANT_ID). There is no
-- "pick a grant" fallback; a null or non-matching id claims nothing.
create or replace function public.claim_lectio_session_for_canary(
  p_grant_id uuid,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
  v_token uuid;
  v_until timestamptz;
begin
  if p_grant_id is null then
    return jsonb_build_object('status', 'config_missing');
  end if;

  select c.grant_id, c.key_version, c.ciphertext, c.iv, c.wrapped_dek, c.wrap_iv,
         c.claimed_until, c.disabled_at, c.consecutive_failures, c.last_success_at,
         c.last_error_code, g.student_id, g.school_id
    into v
  from public.lectio_session_credentials c
  join public.lectio_session_grants g on g.id = c.grant_id
  where g.enabled
    and g.revoked_at is null
    and c.grant_id = p_grant_id
  for update of c skip locked;

  if not found then
    if exists (
      select 1 from public.lectio_session_credentials c
      join public.lectio_session_grants g on g.id = c.grant_id
      where g.enabled and g.revoked_at is null
        and c.grant_id = p_grant_id
    ) then
      return jsonb_build_object('status', 'busy');
    end if;
    -- Unknown, disabled or revoked grant id: treat as a configuration error.
    return jsonb_build_object('status', 'config_missing');
  end if;

  if v.disabled_at is not null then
    return jsonb_build_object('status', 'credential_disabled', 'error_code', v.last_error_code);
  end if;
  -- Any live lease, or one that ended (or expired) less than 10 minutes ago.
  if v.claimed_until is not null and v.claimed_until > now() - interval '10 minutes' then
    return jsonb_build_object('status', 'busy');
  end if;
  if v.consecutive_failures > 0
     or v.last_success_at is null
     or v.last_success_at < now() - interval '45 minutes' then
    return jsonb_build_object('status', 'keepalive_unhealthy', 'error_code', v.last_error_code);
  end if;

  v_token := gen_random_uuid();
  v_until := now() + make_interval(secs => greatest(60, least(coalesce(p_lease_seconds, 300), 600)));
  update public.lectio_session_credentials
     set claimed_until = v_until,
         claim_token = v_token,
         updated_at = now()
   where grant_id = v.grant_id;

  insert into public.lectio_session_access_audit (grant_id, accessor)
  values (v.grant_id, 'lectio-canary');

  return jsonb_build_object(
    'status', 'claimed',
    'grant_id', v.grant_id,
    'student_id', v.student_id,
    'school_id', v.school_id,
    'key_version', v.key_version,
    'ciphertext', v.ciphertext,
    'iv', v.iv,
    'wrapped_dek', v.wrapped_dek,
    'wrap_iv', v.wrap_iv,
    'claim_token', v_token,
    'claimed_until', v_until
  );
end;
$$;

-- Clears ONLY the lease, and only if this caller still owns it.
create or replace function public.release_lectio_session_canary_claim(
  p_grant_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.lectio_session_credentials
     set claimed_until = null,
         claim_token = null,
         updated_at = now()
   where grant_id = p_grant_id
     and claim_token = p_claim_token;
  return found;
end;
$$;

-- ── Retention (90 days; skeletons of a known donor are pseudonymous data) ──

create or replace function public.prune_lectio_canary_history()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.lectio_radar_alerts where created_at < now() - interval '90 days';
  delete from public.lectio_canary_runs where started_at < now() - interval '90 days';
  delete from public.lectio_canary_skeletons s
   where s.last_seen_at < now() - interval '90 days'
     and not exists (
       select 1 from public.lectio_canary_pages p
        where p.page = s.page and p.skeleton_hash = s.hash
     );
end;
$$;

revoke all on function public.claim_lectio_session_for_canary(uuid, integer) from public, anon, authenticated;
revoke all on function public.release_lectio_session_canary_claim(uuid, uuid) from public, anon, authenticated;
revoke all on function public.prune_lectio_canary_history() from public, anon, authenticated;
grant execute on function public.claim_lectio_session_for_canary(uuid, integer) to service_role;
grant execute on function public.release_lectio_session_canary_claim(uuid, uuid) to service_role;
grant execute on function public.prune_lectio_canary_history() to service_role;

-- ── Schedule: 06:15 Europe/Copenhagen ─────────────────────────────────────
-- pg_cron runs in UTC, so fire at 04:15 and 05:15 UTC; the function only
-- proceeds for the tick that is 06:xx in Copenhagen (CEST and CET).
-- Both ticks sit between the keepalive's :00/:30 runs.

create or replace function public.schedule_lectio_canary()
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
       where name in ('lectio_canary_project_url', 'lectio_keepalive_project_url')
         and nullif(decrypted_secret, '') is not null
     ) or not exists (
       select 1 from vault.decrypted_secrets
       where name in ('lectio_canary_cron_secret', 'lectio_keepalive_cron_secret')
         and nullif(decrypted_secret, '') is not null
     ) then
    raise exception 'Missing canary/keepalive project URL or cron secret in Vault';
  end if;

  perform cron.unschedule(jobid) from cron.job where jobname = 'lectio-canary';

  select cron.schedule(
    'lectio-canary',
    '15 4,5 * * *',
    $cron$select net.http_post(
      url := rtrim((select decrypted_secret from vault.decrypted_secrets where name in ('lectio_canary_project_url','lectio_keepalive_project_url') and nullif(decrypted_secret, '') is not null order by (name = 'lectio_canary_project_url') desc, created_at desc limit 1), '/') || '/functions/v1/lectio-canary',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name in ('lectio_canary_cron_secret','lectio_keepalive_cron_secret') and nullif(decrypted_secret, '') is not null order by (name = 'lectio_canary_cron_secret') desc, created_at desc limit 1)),
      body := '{"source":"supabase-cron"}'::jsonb,
      timeout_milliseconds := 150000
    );$cron$
  ) into v_job_id;
  return v_job_id;
end;
$$;

revoke all on function public.schedule_lectio_canary() from public, anon, authenticated;
grant execute on function public.schedule_lectio_canary() to service_role;

do $$
begin
  if exists (
       select 1 from vault.decrypted_secrets
       where name in ('lectio_canary_project_url', 'lectio_keepalive_project_url')
         and nullif(decrypted_secret, '') is not null
     ) and exists (
       select 1 from vault.decrypted_secrets
       where name in ('lectio_canary_cron_secret', 'lectio_keepalive_cron_secret')
         and nullif(decrypted_secret, '') is not null
     ) then
    perform public.schedule_lectio_canary();
  else
    raise notice 'lectio-canary not scheduled: add Vault secrets, then call public.schedule_lectio_canary()';
  end if;
end;
$$;

comment on table public.lectio_canary_runs is
  'Lectio change radar: one row per daily read-only donor canary run. Structural data only; 90-day retention.';
comment on function public.claim_lectio_session_for_canary(uuid, integer) is
  'Takes the keepalive lease for the K-free canary on exactly p_grant_id (required, no fallback); refuses when busy (lease live or ended < 10 min ago) or keepalive unhealthy. Audited.';
