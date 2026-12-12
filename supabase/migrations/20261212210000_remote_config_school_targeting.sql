-- PROPOSED (not applied). Per-school targeting for the extension kill switch,
-- plus 'ios'/'android' as allowed browser values for future mobile use.
--
-- Depends on 20261212160000_add_extension_remote_config.sql (live in prod).
--
-- What changes
--   1. extension_remote_config_rules.school_ids integer[] not null default '{}'
--      (empty = all schools). Adding a column with a constant default is a
--      metadata-only change; existing rows get '{}' and keep their meaning.
--   2. The browsers check constraint now also allows 'ios' and 'android'.
--      The table is tiny (a handful of rows), so re-validating is instant.
--   3. get_extension_remote_config() keeps returning the legacy `rules` array
--      byte-for-byte in the same shape, but ONLY with rules that have no
--      school_ids. School-scoped rules go into a NEW top-level `scopedRules`
--      array with an extra `schoolIds` field.
--
-- Why a separate array (backward compatibility)
--   Extension clients <= 0.0.50 parse only `rules` and ignore unknown keys.
--   If a school-scoped rule were put in `rules`, an old client would drop the
--   unknown `schoolIds` field and apply the rule to EVERY school. Putting it in
--   `scopedRules` means old clients simply never see it (= enabled for them).
--   To also cover old clients at one school, there is no safe way; use a
--   global rule with max_version instead.
--   A rule with browsers = {ios} or {android} never matches an extension
--   (old or new), because the extension compares against its own browser.
--
-- Safety: additive column + widened check + same-signature function replace.
-- No data is rewritten, no grants change, the RPC stays anon-readable and
-- returns the same payload for all current rows (all have school_ids = '{}').
--
-- Rollback (only after deleting school-scoped / mobile rows):
--   delete from public.extension_remote_config_rules
--     where school_ids <> '{}' or not (browsers <@ array['chrome','edge','firefox','safari']::text[]);
--   then re-run the function body from 20261212160000_add_extension_remote_config.sql,
--   restore the old browsers check, and
--   alter table public.extension_remote_config_rules drop column school_ids;

begin;

alter table public.extension_remote_config_rules
  add column if not exists school_ids integer[] not null default '{}';

alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_school_ids_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_school_ids_check
    check (
      cardinality(school_ids) <= 500
      and array_position(school_ids, null) is null
      and 0 < all(school_ids)
    );

alter table public.extension_remote_config_rules
  drop constraint if exists extension_remote_config_rules_browsers_check;
alter table public.extension_remote_config_rules
  add constraint extension_remote_config_rules_browsers_check
    check (browsers <@ array['chrome', 'edge', 'firefox', 'safari', 'ios', 'android']::text[]);

create or replace function public.get_extension_remote_config()
returns jsonb
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
begin
  perform set_config(
    'response.headers',
    '[{"Cache-Control": "public, max-age=60, stale-while-revalidate=600"}]',
    true
  );

  return jsonb_build_object(
    -- Legacy array: unchanged shape, global (non-school) rules only.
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
      where cardinality(r.school_ids) = 0
    ), '[]'::jsonb),
    -- New array, read by clients >= 0.0.51 only.
    'scopedRules',
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', r.key,
        'mode', r.mode,
        'minVersion', r.min_version,
        'maxVersion', r.max_version,
        'browsers', to_jsonb(r.browsers),
        'schoolIds', to_jsonb(r.school_ids),
        'message', r.message
      ) order by r.key, r.id)
      from public.extension_remote_config_rules as r
      where cardinality(r.school_ids) > 0
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_extension_remote_config() from public;
grant execute on function public.get_extension_remote_config() to anon, authenticated;

commit;
