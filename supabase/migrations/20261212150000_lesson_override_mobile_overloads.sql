-- PROPOSED (not applied). Bug: "permission denied for function
-- get_student_lesson_mappings_v2 / upsert_user_lesson_override_v2" + subject
-- names/colours not syncing.
--
-- FINDINGS (live prod, read-only, 2026-12-12)
--   * One overload of each function exists, owner postgres, SECURITY DEFINER,
--     search_path=public. ACL = {postgres, authenticated, service_role}=X.
--     has_function_privilege: anon=f, authenticated=t, service_role=t.
--     Matches 20260928091000_repair_client_rpc_grants.sql and
--     20261013090000_reconcile_auth_health_and_client_access.sql, which
--     explicitly REVOKE from anon. (20260324 only revoked from PUBLIC, so anon
--     originally had EXECUTE via the public-schema default ACL; since the
--     "repair" migrations, an anon call fails at the EXECUTE check instead of
--     returning empty/'Unauthorized'.)
--   * Therefore "permission denied for function" == the request reached
--     PostgREST with role anon, i.e. NO user JWT (publishable key only).
--     An authenticated-but-wrong user gets 'Unauthorized'/empty, an expired
--     JWT gets PGRST301. The grants are correct; the anon calls are the bug.
--   * Where anon calls come from (extension, entrypoints/background.ts):
--     - handleRpc -> ensureSessionReady() returns silently when there is no
--       session, then supabase.rpc() goes out with the publishable key.
--     - lib/supabase/session.ts forceReauthenticate() signs out FIRST
--       ('bl-sb:auth:signout'), then tries the QR flow. If fetchQrUrl / QR
--       auth fails (Lectio logged out, backoff, 'Auth in progress', cooldown)
--       the user is left with no session at all. runEnsureSupabaseSession()
--       also signs out when qrData is passed with an existing session or the
--       ownership check fails. The single background client is shared by
--       every Lectio tab, so any RPC in flight from another tab / the 40-call
--       seed loop during that window is sent as anon.
--     - lib/supabase/client.ts sendRpc treats "permission denied for function"
--       as an auth error and calls forceReauthenticate -> another signOut:
--       a self-reinforcing loop until a QR login succeeds.
--     - hold-mapping-sync.ts captureException is not suppressed for this
--       message (isNonActionableSupabaseError only matches 'unauthorized'),
--       which is why these two RPCs dominate PostHog; sync_student_week etc.
--       are also anon-revoked and fail the same way, just less visibly.
--   * SEPARATE, silent backend/client mismatch (likely bigger cause of
--     "subject colours/names not syncing" on mobile):
--     ios/BetterLectio/SupabaseSubjectService.swift and
--     android/.../feature/supabase/SupabaseSubjectService.kt call
--     upsert_user_lesson_override_v2 and reset_user_lesson_override_v2 with
--     p_mapping_id (and no p_canonical_key / p_default_name). No such
--     signature exists in prod (or in any repo migration), so PostgREST
--     answers PGRST202 "Could not find the function". Android swallows the
--     error (Timber.w); iOS throws into SettingsStore. Mobile override
--     writes have never reached the DB.
--
-- WHAT THIS MIGRATION DOES
--   1. Re-asserts the existing grants (no-op on prod today; keeps anon OUT -
--      granting anon would only turn a loud error into silent empty results
--      and would not make sync work).
--   2. Adds mobile-compatible overloads keyed by p_mapping_id. Purely
--      additive: the extension keeps resolving to the canonical-key
--      signatures because it sends p_canonical_key/p_default_name, which the
--      new overloads do not have; mobile sends p_mapping_id, which the old
--      ones do not have, so PostgREST overload resolution is unambiguous.
--   The primary fix for the permission-denied events is CLIENT-SIDE (see
--   bottom of file).
--
-- RISK: low. No table/data changes, no change to existing function bodies or
-- ACLs. New functions are SECURITY DEFINER with the same ownership guard as
-- the existing ones and are revoked from PUBLIC/anon explicitly (the public
-- schema default ACL would otherwise grant anon EXECUTE on CREATE).
-- Rollback: drop the two new overloads (signatures below).

begin;

-- 1. Re-assert grants on existing signatures (idempotent).
revoke all on function public.get_student_lesson_mappings_v2(integer, text) from public, anon;
grant execute on function public.get_student_lesson_mappings_v2(integer, text) to authenticated, service_role;

revoke all on function public.upsert_user_lesson_override_v2(
  integer, text, text, text, smallint, text, smallint, text, timestamptz, text
) from public, anon;
grant execute on function public.upsert_user_lesson_override_v2(
  integer, text, text, text, smallint, text, smallint, text, timestamptz, text
) to authenticated, service_role;

revoke all on function public.reset_user_lesson_override_v2(integer, text, text, timestamptz, text) from public, anon;
grant execute on function public.reset_user_lesson_override_v2(integer, text, text, timestamptz, text) to authenticated, service_role;

-- 2a. Mobile upsert by mapping id.
create or replace function public.upsert_user_lesson_override_v2(
  p_school_id integer,
  p_student_id text,
  p_mapping_id uuid,
  p_display_name text default null,
  p_color_hue smallint default null,
  p_icon text default null,
  p_client_updated_at timestamptz default null,
  p_last_modified_by text default null
)
returns table (
  mapping_id uuid,
  school_id integer,
  canonical_key text,
  default_name text,
  default_color_hue smallint,
  default_icon text,
  override_display_name text,
  override_color_hue smallint,
  override_icon text,
  display_name text,
  display_color_hue smallint,
  display_icon text,
  is_overridden boolean,
  override_id uuid,
  student_id text,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if not exists (
    select 1
    from public.students s
    where s.id = p_student_id
      and s.school_id = p_school_id
      and (auth.role() = 'service_role' or s.supabase_id = auth.uid())
  ) then
    raise exception 'Unauthorized';
  end if;

  if not exists (
    select 1
    from public.school_lesson_mappings m
    where m.id = p_mapping_id
      and m.school_id = p_school_id
      and m.deleted_at is null
  ) then
    raise exception 'Mapping not found' using errcode = 'P0002';
  end if;

  if p_display_name is not null or p_color_hue is not null or p_icon is not null then
    insert into public.user_lesson_overrides (
      student_id, mapping_id, display_name, color_hue, icon,
      client_updated_at, last_modified_by, deleted_at
    )
    values (
      p_student_id, p_mapping_id, nullif(trim(p_display_name), ''), p_color_hue, p_icon,
      p_client_updated_at, p_last_modified_by, null
    )
    on conflict (student_id, mapping_id) do update
      set display_name = excluded.display_name,
          color_hue = excluded.color_hue,
          icon = excluded.icon,
          client_updated_at = excluded.client_updated_at,
          last_modified_by = excluded.last_modified_by,
          deleted_at = null;
  end if;

  return query
  select *
  from public.get_student_lesson_mappings_v2(p_school_id, p_student_id) m
  where m.mapping_id = p_mapping_id;
end;
$$;

revoke all on function public.upsert_user_lesson_override_v2(
  integer, text, uuid, text, smallint, text, timestamptz, text
) from public, anon;
grant execute on function public.upsert_user_lesson_override_v2(
  integer, text, uuid, text, smallint, text, timestamptz, text
) to authenticated, service_role;

-- 2b. Mobile reset by mapping id.
create or replace function public.reset_user_lesson_override_v2(
  p_school_id integer,
  p_student_id text,
  p_mapping_id uuid,
  p_client_updated_at timestamptz default null,
  p_last_modified_by text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if not exists (
    select 1
    from public.students s
    where s.id = p_student_id
      and s.school_id = p_school_id
      and (auth.role() = 'service_role' or s.supabase_id = auth.uid())
  ) then
    raise exception 'Unauthorized';
  end if;

  update public.user_lesson_overrides u
     set deleted_at = now(),
         client_updated_at = p_client_updated_at,
         last_modified_by = p_last_modified_by,
         updated_at = now()
   where u.student_id = p_student_id
     and u.mapping_id = p_mapping_id
     and u.deleted_at is null
     and exists (
       select 1 from public.school_lesson_mappings m
       where m.id = p_mapping_id and m.school_id = p_school_id
     );
end;
$$;

revoke all on function public.reset_user_lesson_override_v2(
  integer, text, uuid, timestamptz, text
) from public, anon;
grant execute on function public.reset_user_lesson_override_v2(
  integer, text, uuid, timestamptz, text
) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- VERIFICATION (run read-only after applying; wrap in BEGIN READ ONLY; ... ROLLBACK;)
--
-- a) Exactly 2 overloads each for upsert/reset, 1 for get; all SECURITY DEFINER:
-- select p.oid::regprocedure, pg_get_userbyid(p.proowner), p.prosecdef, p.proacl, p.proconfig
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public'
--    and p.proname in ('get_student_lesson_mappings_v2','upsert_user_lesson_override_v2','reset_user_lesson_override_v2')
--  order by 1;
--
-- b) anon = false, authenticated = true, service_role = true for every row:
-- select p.oid::regprocedure, r.role, has_function_privilege(r.role, p.oid, 'EXECUTE')
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   cross join (values ('anon'),('authenticated'),('service_role')) r(role)
--  where n.nspname = 'public'
--    and p.proname in ('get_student_lesson_mappings_v2','upsert_user_lesson_override_v2','reset_user_lesson_override_v2')
--  order by 1, 2;
--
-- c) After a mobile build syncs a subject edit, rows tagged by mobile appear:
-- select last_modified_by, count(*), max(updated_at)
--   from public.user_lesson_overrides
--  where updated_at > now() - interval '1 day'
--  group by 1;
--   (expect 'ios' / 'android' rows; before this migration there are none -
--    run it now too as a baseline.)
--
-- ---------------------------------------------------------------------------
-- CLIENT FIX for the permission-denied events (extension), not SQL:
--  1. entrypoints/background.ts handleRpc: after ensureSessionReady(), if
--     getSession() has no session, return { ok:false, error:'no_session' }
--     instead of calling supabase.rpc() as anon (same for query/mutate on
--     RLS tables).
--  2. lib/supabase/session.ts forceReauthenticate: do NOT sign out before a
--     replacement session exists. Fetch the QR URL and run the QR auth first;
--     only replace the session on success (runEnsureSupabaseSession's
--     signOut-before-QR paths likewise). Never treat
--     'permission denied for function' as an ownership error (it means "no
--     JWT", so call ensureSupabaseSession, not a sign-out-first reauth).
--  3. lib/supabase-error-noise.ts: classify 'no_session' as non-actionable,
--     but keep reporting 'permission denied for function' (it would then
--     indicate a real grant regression).
--  4. iOS SupabaseSubjectService: guard on a ready session like Android's
--     awaitSessionReady() before calling the RPCs.
