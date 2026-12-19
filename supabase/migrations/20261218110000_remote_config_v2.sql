-- PROPOSED (not applied). Remote config protocol v2 + narrow radar-fixer read path.
-- Owner applies. Test file: 20261218110000_remote_config_v2.test.sql (pgTAP,
-- run against a local DB with this migration applied).
--
-- Depends on (both live in prod):
--   20261212160000_add_extension_remote_config.sql
--   20261212210000_remote_config_school_targeting.sql
--   20261212190000_add_lectio_canary.sql (only for radar_fixer_read)
--
-- Client contract this serves: lib/remote-config.ts on extension main
-- (protocol v2, shipping in 0.0.51), lib/__compat__/remote-config-v0.0.50.ts
-- (what 0.0.50 really does), and the Android client in progress
-- (core/remoteconfig/RemoteConfigParser.kt, get_app_remote_config).
--
-- What changes
--  1. mode: also 'lenient' (F1). New row checks: `lenient` only on keys
--     `contract:<page>[:<reason>]`; a `contract:` key is never `native` and
--     must match the client grammar exactly.
--  2. expires_at timestamptz (F11). NEW rows default to now() + 14 days.
--     EXISTING rows keep NULL (= never expire): the live 0.0.50
--     beskeder-compose kill must not silently lapse 14 days after apply.
--     Expired rows are filtered out in both RPCs.
--  3. platform text not null default 'extension' in (extension, ios, android)
--     plus app_min_version / app_max_version for the apps (F4). Extension rows
--     may not carry app bounds; app rows may not carry extension bounds or
--     browsers. get_extension_remote_config() serves ONLY extension rows.
--  4. get_extension_remote_config() response (same signature, same anon GET):
--       rules        global legacy-safe rules           (0.0.50 + 0.0.51)
--       scopedRules  school-scoped legacy-safe rules     (0.0.50 + 0.0.51)
--       rules2       rules with new semantics (lenient)  (0.0.51+ only)
--       rev          max(updated_at) of the served rows + "-" + their count
--     Every rule gains `id` (text) and `expiresAt`; rules2 rules also carry
--     `platform: "extension"` and `requires` (the capabilities they use).
--     A row is in exactly one array. "Legacy-safe" = mode enabled/native and
--     only narrowing fields 0.0.50 understands (versions, browsers, schoolIds).
--     Expiry is enforced server-side, so an expiring rule may sit in a legacy
--     array: 0.0.50 stops applying it at its next fetch (<= 10 min TTL +
--     30 s HTTP cache), exactly like a deleted rule today.
--  5. Cache-Control: public, max-age=30 (no stale-while-revalidate) (F12).
--  6. NEW get_app_remote_config(p_platform, p_app_version) for iOS/Android:
--     only rows whose platform explicitly names that app; app version bounds
--     evaluated server-side (an unparseable/absent app version never matches
--     a bounded rule); everything is served in `rules2` with
--     minVersion/maxVersion = the APP bounds and `requires`. `rules` and
--     `scopedRules` are always [] there.
--     NOTE: iOS users today are EXTENSION clients. The iOS app bundles the
--     0.0.50 extension as a Safari Web Extension (browser 'safari', same as
--     macOS Safari); it calls get_extension_remote_config and reads
--     rules + scopedRules (rules2 too once a 0.0.51 sync ships). To target
--     them use platform = 'extension' + browsers {safari} (+ version bounds);
--     platform = 'ios' / browsers {ios} rows never reach them.
--  7. NEW NOLOGIN role radar_fixer + radar_fixer_read(p_page, p_alert_id) (C5),
--     exactly the contract in tools/radar-fixer/src/canary-rpc.ts. The role
--     can execute this one function and nothing else (no table grants).
--
-- Not included
--  - C8 (finalize stuck canary runs): already done in code. lectio-canary
--    finalizeAbandonedRuns() marks `running` rows older than 15 min as
--    status 'error', skip_reason 'abandoned' before each new run; both values
--    pass the existing check constraints, so no schema change is needed.
--
-- Safety
--  - Additive columns (constant defaults or NULL: metadata-only), widened mode
--    check, new row checks that every prod row passes (prod 2026-12-18: one
--    row, id 3 beskeder-compose native 0.0.50..0.0.50 chrome,edge, no schools).
--  - Same-signature replace of get_extension_remote_config(); grants unchanged.
--  - The one live row is served exactly as today in `rules` (plus additive
--    `id` and `expiresAt: null`, which 0.0.50 ignores).
--  - New role/function grant nothing to anon/authenticated/public.
--
-- Rollback (in one transaction, as the role that applied this file, e.g. postgres
-- in the SQL editor; first delete rows the old RPC cannot express). Dry-run
-- 2026-12-18 on local supabase/postgres:17.6.1.063: passes, leaves no
-- radar_fixer role, helpers or new columns, and the old RPC answers:
--   delete from public.extension_remote_config_rules
--    where platform <> 'extension' or mode = 'lenient';
--   -- re-run the function body of 20261212210000_remote_config_school_targeting.sql
--   drop function if exists public.get_app_remote_config(text, text);
--   drop function if exists public.radar_fixer_read(text, bigint);
--   -- the role holds USAGE on schema public; drop role fails until it is revoked
--   revoke usage on schema public from radar_fixer;
--   revoke radar_fixer from authenticator; drop role if exists radar_fixer;
--   -- the helpers reference the columns dropped below (and are unused once the
--   -- old get_extension_remote_config body is back)
--   drop function if exists public.remote_config_rule_requires(public.extension_remote_config_rules, boolean);
--   drop function if exists public.remote_config_rule_is_v2(public.extension_remote_config_rules);
--   drop function if exists public.remote_config_iso(timestamptz);
--   alter table public.extension_remote_config_rules
--     drop constraint if exists extension_remote_config_rules_contract_check,
--     drop constraint if exists extension_remote_config_rules_platform_check,
--     drop constraint if exists extension_remote_config_rules_platform_fields_check,
--     drop constraint if exists extension_remote_config_rules_app_versions_check,
--     drop constraint if exists extension_remote_config_rules_mode_check,
--     add constraint extension_remote_config_rules_mode_check check (mode in ('enabled', 'native')),
--     drop column if exists app_max_version,
--     drop column if exists app_min_version,
--     drop column if exists platform,
--     drop column if exists expires_at;

begin;

-- ── 1. Modes ──────────────────────────────────────────────────────────────

alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_mode_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_mode_check
    check (mode in ('enabled', 'native', 'lenient'));

-- Mirrors CONTRACT_KEY_RE in lib/remote-config.ts:
--   ^contract:([a-z0-9-]{1,30})(?::([a-z0-9_]{1,60}))?$
-- (the table's key check additionally caps the whole key at 64 chars).
alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_contract_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_contract_check
    check (
      case
        when key like 'contract:%' then
          key ~ '^contract:[a-z0-9-]{1,30}(:[a-z0-9_]{1,60})?$' and mode in ('enabled', 'lenient')
        else mode <> 'lenient'
      end
    );

-- ── 2. Expiry ─────────────────────────────────────────────────────────────

-- Added without a default first, so existing rows stay NULL (never expire).
alter table public.extension_remote_config_rules
  add column if not exists expires_at timestamptz;
alter table public.extension_remote_config_rules
  alter column expires_at set default (now() + interval '14 days');

-- ── 3. Platform + app version bounds ──────────────────────────────────────

alter table public.extension_remote_config_rules
  add column if not exists platform text not null default 'extension',
  add column if not exists app_min_version text,
  add column if not exists app_max_version text;

alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_platform_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_platform_check
    check (platform in ('extension', 'ios', 'android'));

alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_app_versions_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_app_versions_check
    check (
      (app_min_version is null or public.extension_version_parts(app_min_version) is not null)
      and (app_max_version is null or public.extension_version_parts(app_max_version) is not null)
      and (
        app_min_version is null or app_max_version is null
        or public.extension_version_parts(app_min_version) <= public.extension_version_parts(app_max_version)
      )
    );

-- Extension rows: no app bounds. App rows: no extension bounds, no browsers
-- (an app rule must never be evaluated with the extension's version scale).
alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_platform_fields_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_platform_fields_check
    check (
      case platform
        when 'extension' then app_min_version is null and app_max_version is null
        else min_version is null and max_version is null and cardinality(browsers) = 0
      end
    );

create index if not exists extension_remote_config_rules_platform_idx
  on public.extension_remote_config_rules (platform);

comment on column public.extension_remote_config_rules.expires_at is
  'Rule stops being served after this time. New rows default to now()+14 days; NULL = never (rows older than protocol v2).';
comment on column public.extension_remote_config_rules.platform is
  'extension rows are served by get_extension_remote_config(); ios/android rows only by get_app_remote_config(p_platform, ...).';
comment on column public.extension_remote_config_rules.app_min_version is
  'Inclusive lower app version bound (ios/android rows only).';

-- ── Shared helpers (private) ──────────────────────────────────────────────

-- Capabilities a served rule uses, in the client vocabulary
-- (REMOTE_CAPABILITIES in lib/remote-config.ts, CAPABILITIES in the Android
-- parser). A client drops a rule naming a capability it lacks. `browsers` is
-- only named for extension rows; app rows never have browsers.
create or replace function public.remote_config_rule_requires(
  r public.extension_remote_config_rules,
  p_emit_platform boolean
)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(cap order by ord), '[]'::jsonb)
  from (values
    (1, 'versions', case when r.platform = 'extension'
                         then r.min_version is not null or r.max_version is not null
                         else r.app_min_version is not null or r.app_max_version is not null end),
    (2, 'browsers', cardinality(r.browsers) > 0),
    (3, 'schools',  cardinality(r.school_ids) > 0),
    (4, 'lenient',  r.mode = 'lenient'),
    (5, 'platform', p_emit_platform),
    (6, 'expires',  r.expires_at is not null)
  ) as c(ord, cap, used)
  where used;
$$;

-- True when 0.0.50 would mis-evaluate the row, i.e. the row may only be
-- served in `rules2`. Today that is mode 'lenient' (0.0.50 drops it anyway,
-- but rules2 keeps the arrays honest). EVERY future narrowing column must be
-- added here (and to remote_config_rule_requires) in the same migration.
create or replace function public.remote_config_rule_is_v2(
  r public.extension_remote_config_rules
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select r.mode not in ('enabled', 'native');
$$;

-- ISO-8601 UTC, charset-safe for the clients' REV_RE ^[A-Za-z0-9:.+_-]{1,64}$.
create or replace function public.remote_config_iso(p_ts timestamptz)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;

revoke all on function public.remote_config_rule_requires(public.extension_remote_config_rules, boolean) from public, anon, authenticated;
revoke all on function public.remote_config_rule_is_v2(public.extension_remote_config_rules) from public, anon, authenticated;
revoke all on function public.remote_config_iso(timestamptz) from public, anon, authenticated;

-- ── 4./5. Extension RPC ───────────────────────────────────────────────────

create or replace function public.get_extension_remote_config()
returns jsonb
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
begin
  -- The extension background throttles itself (10 min) and fetches with
  -- cache:'no-cache'; this only bounds shared caches. No SWR: a stale kill
  -- or un-kill must not linger (F12).
  perform set_config('response.headers', '[{"Cache-Control": "public, max-age=30"}]', true);

  return (
    with served as (
      select r.*,
             public.remote_config_rule_is_v2(r) as v2,
             public.remote_config_rule_requires(r, true) as requires
      from public.extension_remote_config_rules as r
      where r.platform = 'extension'
        and (r.expires_at is null or r.expires_at > v_now)
    )
    select jsonb_build_object(
      -- Legacy array: global, legacy-safe rules. Same fields as before plus
      -- additive `id` and `expiresAt` (0.0.50 ignores unknown fields).
      'rules', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id::text,
          'key', s.key,
          'mode', s.mode,
          'minVersion', s.min_version,
          'maxVersion', s.max_version,
          'browsers', to_jsonb(s.browsers),
          'message', s.message,
          'expiresAt', public.remote_config_iso(s.expires_at)
        ) order by s.key, s.id)
        from served s
        where not s.v2 and cardinality(s.school_ids) = 0
      ), '[]'::jsonb),
      -- Read by 0.0.50 too: only legacy-safe rules with a non-empty school list.
      'scopedRules', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id::text,
          'key', s.key,
          'mode', s.mode,
          'minVersion', s.min_version,
          'maxVersion', s.max_version,
          'browsers', to_jsonb(s.browsers),
          'schoolIds', to_jsonb(s.school_ids),
          'message', s.message,
          'expiresAt', public.remote_config_iso(s.expires_at)
        ) order by s.key, s.id)
        from served s
        where not s.v2 and cardinality(s.school_ids) > 0
      ), '[]'::jsonb),
      -- 0.0.51+ only. Every rule names the capabilities it uses.
      'rules2', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id::text,
          'key', s.key,
          'mode', s.mode,
          'platform', 'extension',
          'requires', s.requires,
          'minVersion', s.min_version,
          'maxVersion', s.max_version,
          'browsers', to_jsonb(s.browsers),
          'schoolIds', to_jsonb(s.school_ids),
          'message', s.message,
          'expiresAt', public.remote_config_iso(s.expires_at)
        ) order by s.key, s.id)
        from served s
        where s.v2
      ), '[]'::jsonb),
      -- Telemetry revision (rc_rev). The count makes a deletion or an expiry
      -- change the rev even when max(updated_at) stays the same.
      'rev', coalesce(
        (select public.remote_config_iso(max(s.updated_at)) || '-' || count(*) from served s having count(*) > 0),
        '0'
      )
    )
  );
end;
$$;

revoke all on function public.get_extension_remote_config() from public;
grant execute on function public.get_extension_remote_config() to anon, authenticated;

-- ── 6. App RPC ────────────────────────────────────────────────────────────

create or replace function public.get_app_remote_config(
  p_platform text,
  p_app_version text default null
)
returns jsonb
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_platform text := lower(btrim(coalesce(p_platform, '')));
  v_version int[] := case
    when p_app_version is null or length(p_app_version) > 40 then null
    else public.extension_version_parts(btrim(p_app_version))
  end;
begin
  perform set_config('response.headers', '[{"Cache-Control": "public, max-age=30"}]', true);

  if v_platform not in ('ios', 'android') then
    return jsonb_build_object('rules', '[]'::jsonb, 'scopedRules', '[]'::jsonb, 'rules2', '[]'::jsonb, 'rev', '0');
  end if;

  return (
    with served as (
      select r.*, public.remote_config_rule_requires(r, true) as requires
      from public.extension_remote_config_rules as r
      where r.platform = v_platform
        and (r.expires_at is null or r.expires_at > v_now)
        -- A bounded rule needs a parseable app version inside the bounds;
        -- unknown version = no match (never wider).
        and (r.app_min_version is null
             or (v_version is not null and v_version >= public.extension_version_parts(r.app_min_version)))
        and (r.app_max_version is null
             or (v_version is not null and v_version <= public.extension_version_parts(r.app_max_version)))
    )
    select jsonb_build_object(
      'rules', '[]'::jsonb,
      'scopedRules', '[]'::jsonb,
      'rules2', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id::text,
          'key', s.key,
          'mode', s.mode,
          'platform', s.platform,
          'requires', s.requires,
          'minVersion', s.app_min_version,
          'maxVersion', s.app_max_version,
          'schoolIds', to_jsonb(s.school_ids),
          'message', s.message,
          'expiresAt', public.remote_config_iso(s.expires_at)
        ) order by s.key, s.id)
        from served s
      ), '[]'::jsonb),
      'rev', coalesce(
        (select public.remote_config_iso(max(s.updated_at)) || '-' || count(*) from served s having count(*) > 0),
        '0'
      )
    )
  );
end;
$$;

revoke all on function public.get_app_remote_config(text, text) from public;
grant execute on function public.get_app_remote_config(text, text) to anon, authenticated;

comment on function public.get_app_remote_config(text, text) is
  'Remote kill switch for the iOS/Android apps: only rows whose platform names the app, app version bounds evaluated server-side, served in rules2.';

-- ── 7. Narrow radar-fixer read path (C5) ──────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'radar_fixer') then
    create role radar_fixer nologin noinherit;
  end if;
end;
$$;

-- PostgREST switches to the JWT's `role` claim; authenticator must be allowed
-- to SET ROLE radar_fixer. The role itself has no table grants.
grant radar_fixer to authenticator;
grant usage on schema public to radar_fixer;

create or replace function public.radar_fixer_read(
  p_page text,
  p_alert_id bigint default null
)
returns jsonb
language plpgsql
security definer
stable
set search_path = ''
as $$
declare
  v_alert record;
  v_row public.lectio_canary_pages%rowtype;
  v_found boolean := false;
  v_alert_json jsonb := null;
  v_baseline text := null;
  v_skeletons jsonb := '[]'::jsonb;
begin
  if p_page is null or p_page !~ '^[a-z_]{1,40}$' then
    return jsonb_build_object('alert', null, 'page_row', null, 'baseline_lectio_version', null, 'skeletons', '[]'::jsonb);
  end if;

  if p_alert_id is not null then
    select a.id, a.run_id, a.pages into v_alert
    from public.lectio_radar_alerts a
    where a.id = p_alert_id;
    if found then
      v_alert_json := jsonb_build_object('id', v_alert.id, 'run_id', v_alert.run_id, 'pages', to_jsonb(v_alert.pages));
      -- Only the alert's own row, and only when the alert concerns this page.
      if v_alert.run_id is not null and p_page = any (v_alert.pages) then
        select p.* into v_row
        from public.lectio_canary_pages p
        where p.run_id = v_alert.run_id and p.page = p_page
        order by p.id desc
        limit 1;
        v_found := found;
      end if;
    end if;
  else
    select p.* into v_row
    from public.lectio_canary_pages p
    where p.page = p_page
      and p.status in ('changed', 'degraded', 'broken')
      and p.skeleton_hash is not null
      and p.baseline_hash is not null
    order by p.id desc
    limit 1;
    v_found := found;
  end if;

  if v_found then
    if v_row.baseline_hash is not null then
      select p.lectio_version into v_baseline
      from public.lectio_canary_pages p
      where p.page = p_page and p.skeleton_hash = v_row.baseline_hash
      order by p.id desc
      limit 1;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('hash', s.hash, 'skeleton', s.skeleton) order by s.hash), '[]'::jsonb)
      into v_skeletons
    from public.lectio_canary_skeletons s
    where s.page = p_page
      and s.hash in (v_row.baseline_hash, v_row.skeleton_hash);
  end if;

  return jsonb_build_object(
    'alert', v_alert_json,
    'page_row', case when v_found then jsonb_build_object(
      'id', v_row.id,
      'run_id', v_row.run_id,
      'page', v_row.page,
      'status', v_row.status,
      'skeleton_hash', v_row.skeleton_hash,
      'baseline_hash', v_row.baseline_hash,
      'counts', v_row.counts,
      'anchors', v_row.anchors,
      'failures', v_row.failures,
      'diff', v_row.diff,
      'lectio_version', v_row.lectio_version,
      'truncated', v_row.truncated,
      'created_at', v_row.created_at
    ) end,
    'baseline_lectio_version', v_baseline,
    'skeletons', v_skeletons
  );
end;
$$;

revoke all on function public.radar_fixer_read(text, bigint) from public, anon, authenticated;
grant execute on function public.radar_fixer_read(text, bigint) to radar_fixer;

comment on function public.radar_fixer_read(text, bigint) is
  'Radar fixer (C5): one alert/page row, its baseline Lectio version and at most two skeletons. Executable only by the NOLOGIN radar_fixer role.';

commit;
