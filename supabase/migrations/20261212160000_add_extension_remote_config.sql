-- PROPOSED (not applied). Remote kill switch for the browser extension.
--
-- Purely additive: one new table + one anon-readable RPC. Touches no existing
-- table, row, grant or function. Depends on public.extension_version_parts()
-- and public.set_current_timestamp_updated_at() (both already used by
-- 20261018120000_add_extension_health.sql).
--
-- Why not reuse extension_known_issues: that table is user-facing notices
-- (title/message/severity/announcement). The kill switch is per page/feature
-- mode data that the extension evaluates on every page load, so it gets its
-- own tiny table. It reuses the same version helper and browser vocabulary.
--
-- Extension contract (lib/remote-config.ts):
--   GET /rest/v1/rpc/get_extension_remote_config  (apikey only, no session)
--   -> {"rules":[{"key","mode","minVersion","maxVersion","browsers","message"}]}
-- A matching mode='native' rule renders Lectio's own page for that key.
-- Keys: page keys (forside, lektier, opgaver, beskeder, beskeder-thread,
-- beskeder-compose, fravaer, karakterer, dokumenter, profil, members,
-- findskema, modulregnskaber, lokaler, viewing-header), feature keys
-- (schedule, initPreloading, enhanceScheduleBricks, ... any safeStep name),
-- '*' (all redesigned pages) and 'layout' (the whole redesign, like bypass).
-- Until this migration is applied the extension gets 404 and treats it as
-- "everything enabled".
--
-- Rollback:
--   drop function if exists public.get_extension_remote_config();
--   drop table if exists public.extension_remote_config_rules;

begin;

create table if not exists public.extension_remote_config_rules (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  key text not null
    check (key ~ '^(\*|[a-z0-9][a-z0-9:_-]{0,63})$'),
  mode text not null default 'native'
    check (mode in ('enabled', 'native')),
  min_version text,
  max_version text,
  browsers text[] not null default '{}',
  message text check (message is null or length(trim(message)) between 1 and 200),
  -- Internal only, never returned to clients.
  note text check (note is null or length(note) <= 1000),
  constraint extension_remote_config_rules_versions_check
    check (
      (min_version is null or public.extension_version_parts(min_version) is not null)
      and (max_version is null or public.extension_version_parts(max_version) is not null)
      and (
        min_version is null or max_version is null
        or public.extension_version_parts(min_version) <= public.extension_version_parts(max_version)
      )
    ),
  constraint extension_remote_config_rules_browsers_check
    check (browsers <@ array['chrome', 'edge', 'firefox', 'safari']::text[])
);

drop trigger if exists set_extension_remote_config_rules_updated_at
  on public.extension_remote_config_rules;
create trigger set_extension_remote_config_rules_updated_at
before update on public.extension_remote_config_rules
for each row execute function public.set_current_timestamp_updated_at();

alter table public.extension_remote_config_rules enable row level security;

-- Clients only see the evaluated public payload through the RPC below.
revoke all on table public.extension_remote_config_rules from public, anon, authenticated;
revoke all on sequence public.extension_remote_config_rules_id_seq from public, anon, authenticated;

create or replace function public.get_extension_remote_config()
returns jsonb
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
begin
  -- Same payload for everyone: let browsers/CDNs cache it briefly. The
  -- extension additionally throttles itself to one fetch per 10 minutes.
  perform set_config(
    'response.headers',
    '[{"Cache-Control": "public, max-age=60, stale-while-revalidate=600"}]',
    true
  );

  return jsonb_build_object(
    'rules',
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', r.key,
        'mode', r.mode,
        'minVersion', r.min_version,
        'maxVersion', r.max_version,
        'browsers', to_jsonb(r.browsers),
        'message', r.message
      ) order by r.key, r.id)
      from public.extension_remote_config_rules as r
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_extension_remote_config() from public;
grant execute on function public.get_extension_remote_config() to anon, authenticated;

commit;
