-- Admin dashboard auth hardening (admin repo branch security/hardening).
-- PROPOSED, NOT APPLIED. Owner approval required.
--
-- Safe to apply on prod: only NEW tables/functions. Nothing existing is
-- altered, no data is touched, no cron job is added. Both tables are
-- service-role only (RLS on, no policies, grants revoked from anon/authenticated).
--
-- The admin app works without this migration:
-- * login throttling falls back to the previous per-instance in-memory limiter
--   (logged as "[admin-auth] persistent throttle unavailable");
-- * short-lived mobile admin tokens cannot be minted (the pairing page says so)
--   and only the legacy static ADMIN_MOBILE_TOKEN works, if enabled.
--
-- Apply with the extension repo as migration source, e.g. copy to
-- extension/supabase/migrations/ and run it via the SQL editor / bl-db.

-- ---------------------------------------------------------------------------
-- 1. Persistent, cross-instance login throttle with exponential lockout.
--    Keys: 'global' and 'ip:<hex HMAC-SHA256 of client IP>' (raw IPs are never
--    stored). Policy numbers are passed by the app so they can be tuned without
--    a migration; the function only clamps them to sane bounds.
-- ---------------------------------------------------------------------------

create table public.admin_auth_throttle (
  key text primary key check (key ~ '^(global|ip:[0-9a-f]{64})$'),
  failures integer not null default 0 check (failures >= 0),
  first_failure_at timestamptz,
  last_failure_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.admin_auth_throttle enable row level security;
revoke all on public.admin_auth_throttle from public, anon, authenticated;
grant select, insert, update, delete on public.admin_auth_throttle to service_role;

-- Latest lockout in effect for any of the given keys (null = not locked).
create or replace function public.admin_auth_throttle_locked_until(p_keys text[])
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select max(t.locked_until)
  from public.admin_auth_throttle t
  where t.key = any(p_keys)
    and t.locked_until > clock_timestamp();
$$;

-- Record one failed login for p_key. Failures older than p_decay_seconds are
-- forgotten. After p_free_attempts failures each further failure locks the key
-- for p_base_seconds * 2^(n - free - 1), capped at p_max_seconds.
-- Returns the resulting locked_until (null if not locked).
create or replace function public.admin_auth_throttle_register_failure(
  p_key text,
  p_free_attempts integer,
  p_base_seconds integer,
  p_max_seconds integer,
  p_decay_seconds integer
)
returns timestamptz
language plpgsql
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_free integer := least(greatest(coalesce(p_free_attempts, 5), 0), 1000);
  v_base integer := least(greatest(coalesce(p_base_seconds, 30), 1), 3600);
  v_max integer := least(greatest(coalesce(p_max_seconds, 86400), 1), 7 * 86400);
  v_decay integer := least(greatest(coalesce(p_decay_seconds, 86400), 60), 30 * 86400);
  v_failures integer;
  v_locked_until timestamptz;
begin
  if p_key is null or p_key !~ '^(global|ip:[0-9a-f]{64})$' then
    raise exception 'Invalid throttle key';
  end if;

  -- Opportunistic retention: forget keys idle for 30 days.
  delete from public.admin_auth_throttle t
  where t.last_failure_at < v_now - interval '30 days'
    and (t.locked_until is null or t.locked_until < v_now);

  insert into public.admin_auth_throttle as t (
    key, failures, first_failure_at, last_failure_at, updated_at
  ) values (p_key, 1, v_now, v_now, v_now)
  on conflict (key) do update set
    failures = case
      when t.last_failure_at is null
        or t.last_failure_at < v_now - make_interval(secs => v_decay)
      then 1 else t.failures + 1 end,
    first_failure_at = case
      when t.last_failure_at is null
        or t.last_failure_at < v_now - make_interval(secs => v_decay)
      then v_now else t.first_failure_at end,
    locked_until = case
      when t.last_failure_at is null
        or t.last_failure_at < v_now - make_interval(secs => v_decay)
      then null else t.locked_until end,
    last_failure_at = v_now,
    updated_at = v_now
  returning t.failures, t.locked_until into v_failures, v_locked_until;

  if v_failures > v_free then
    v_locked_until := greatest(
      coalesce(v_locked_until, v_now),
      v_now + make_interval(secs => least(
        v_max::double precision,
        v_base * power(2::double precision, least(v_failures - v_free - 1, 30))
      ))
    );
    update public.admin_auth_throttle t
    set locked_until = v_locked_until, updated_at = v_now
    where t.key = p_key;
  end if;

  return case when v_locked_until > v_now then v_locked_until else null end;
end;
$$;

-- Successful login: forget failures for the given keys.
create or replace function public.admin_auth_throttle_clear(p_keys text[])
returns void
language sql
set search_path = ''
as $$
  delete from public.admin_auth_throttle t where t.key = any(p_keys);
$$;

revoke all on function public.admin_auth_throttle_locked_until(text[]) from public, anon, authenticated;
revoke all on function public.admin_auth_throttle_register_failure(text, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.admin_auth_throttle_clear(text[]) from public, anon, authenticated;
grant execute on function public.admin_auth_throttle_locked_until(text[]) to service_role;
grant execute on function public.admin_auth_throttle_register_failure(text, integer, integer, integer, integer) to service_role;
grant execute on function public.admin_auth_throttle_clear(text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Short-lived, revocable mobile admin sessions.
--    The dashboard mints a one-time pairing code (10 min). The admin mobile
--    app redeems it once for a signed bearer token (12 h) whose `sid` is this
--    row's id. Every mobile request re-checks the row, so revoking is instant.
--    Only the SHA-256 hash of the pairing code is stored; the bearer token is
--    never stored (it is an HMAC-signed claim set).
-- ---------------------------------------------------------------------------

create table public.admin_mobile_sessions (
  id uuid primary key default gen_random_uuid(),
  pairing_code_hash text not null unique check (pairing_code_hash ~ '^[0-9a-f]{64}$'),
  created_by text not null check (length(created_by) between 1 and 100),
  created_at timestamptz not null default now(),
  pairing_expires_at timestamptz not null,
  redeemed_at timestamptz,
  platform text check (platform in ('admin-ios', 'admin-android')),
  device_label text check (length(device_label) <= 100),
  token_expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by text check (length(revoked_by) <= 100),
  constraint admin_mobile_sessions_pairing_window check (
    pairing_expires_at > created_at
    and pairing_expires_at <= created_at + interval '15 minutes'
  ),
  constraint admin_mobile_sessions_token_window check (
    token_expires_at is null
    or (redeemed_at is not null and token_expires_at <= redeemed_at + interval '24 hours')
  )
);

create index admin_mobile_sessions_active_idx
  on public.admin_mobile_sessions (token_expires_at)
  where revoked_at is null and redeemed_at is not null;

alter table public.admin_mobile_sessions enable row level security;
revoke all on public.admin_mobile_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.admin_mobile_sessions to service_role;
