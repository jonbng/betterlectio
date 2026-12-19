-- PROPOSED (not applied). Feedback 0da63f53 (school 181, extension 0.0.44):
-- "if you click a name-protected (navnebeskyttet) person under Elever you can
-- see their name".
--
-- LEAK PATH
--   Lectio withholds a navnebeskyttet student's name from other students.
--   BetterLectio does not know the concept at all (no code, column or parser
--   mentions it anywhere in extension/ios/android/supabase). It re-supplies
--   names from its own DB:
--   * lectio-auth (_shared/lectio-auth-core.ts upsertStudentForPlatform)
--     scrapes the logged-in student's OWN SkemaNy/studiekort and stores
--     lectio_first_name / lectio_last_name; onboarding stores a display
--     `name`. A protected student sees their own real name, so it is stored.
--   * RLS "Students can read own school" lets every authenticated same-school
--     student SELECT those columns; get_student_profile(s) (SECURITY DEFINER)
--     returns `name` to any same-school viewer.
--   * Extension overlays the DB name over whatever Lectio rendered:
--     - ProfilePage.tsx:217  displayName = student?.name || <Lectio title name>
--       (student = get_student_profile(entityId)) -> the reported path:
--       Elever list -> click -> profile header shows the name.
--     - PersonCard.tsx:88 / MembersPage (Elever grid), BeskederPage,
--       ForsideDashboard, HorizontalNavbar, ActivityMembersPanel via
--       getDisplayNameFromLookupId / getPreferredStudentDisplayName
--       (lib/supabase/student-lookup.ts): name -> lectio_first+last -> Lectio.
--     - FindSkemaPage.tsx:192 adds DB names as search aliases, so a protected
--       student is findable by real name.
--     - iOS/Android SupabaseStudentProfileService use get_student_profile(s)
--       the same way.
--   Only protected students who have logged into BetterLectio leak this way.
--   (Unverified: whether Lectio's own SkemaNy?type=elev title for a protected
--   student still contains the name; profile-cache.ts extractViewedEntity
--   parses that title. Need a members.aspx + SkemaNy HTML sample from the
--   reporter to confirm the placeholder markup.)
--
-- PRIMARY FIX = CLIENT (describe/ship first):
--   1. members-fetch.ts parseMembersFromDocument + lectio-navigation /
--      profile-cache: detect Lectio's withheld-name rendering (empty name
--      cells / placeholder text such as "Navnebeskyttet" - confirm against a
--      real fixture) and set member.nameWithheld = true.
--   2. student-lookup.ts: add isLectioNameWithheld(fallbackName); in
--      getPreferredStudentDisplayName / getDisplayNameFromLookupId /
--      getNameAliasesFromLookupId / getPictureUrlFromLookupId return the
--      Lectio value untouched (no DB name, no custom_pfp_url, no aliases)
--      when Lectio withheld the name. Rule: BetterLectio may restyle a name
--      Lectio shows to this viewer, never fill one in.
--   3. ProfilePage.tsx: same rule for displayName, picture and the
--      "has BetterLectio" badge; FindSkemaPage: no DB aliases for withheld.
--   4. iOS/Android directory/profile: same rule.
--   5. When withheld is detected, call report_student_name_protected() below
--      (after this migration ships) so the server stops serving the name to
--      every client, including old versions.
--
-- WHAT THIS MIGRATION DOES (defense in depth; inert until a flag is set)
--   * students.lectio_name_protected boolean not null default false (+ ts).
--   * BEFORE INSERT/UPDATE trigger: when flagged, lectio_first_name and
--     lectio_last_name are forced to NULL (they are re-scraped on the next
--     login if the flag is ever cleared, so nothing is irrecoverably lost).
--     `name` (user-chosen) is NOT deleted, only masked in the profile RPCs.
--   * get_student_profile / get_student_profiles: same signature and return
--     type; `name` is NULL for flagged students unless the viewer is that
--     student. Old clients then fall back to the Lectio-rendered value.
--   * report_student_name_protected(p_student_id): authenticated caller in
--     the same school (or service_role) can set the flag; one-way (cannot
--     clear). Abuse = hiding someone's BetterLectio display name: fail-safe,
--     reversible by admin (`update students set lectio_name_protected=false`).
--   * Backfill: none (nobody is known to be protected yet). Admin can flag
--     the affected school-181 student once identified.
--   Limits: direct table reads (useSchoolStudents selects `name`) still
--   return `name` for flagged students; masking that column needs a client
--   release or a column-level revoke, which would break current clients.
--
-- RISK: low-medium. Additive column with constant default (metadata-only in
-- PG11+, no rewrite of ~4.8k rows). New trigger on students fires on every
-- lectio-auth upsert / profile update, but is a trivial IF. Profile RPCs keep
-- identical signatures and row sets. No existing rows change until a flag is
-- set. Rollback: drop trigger/function/rpc, restore the two RPC bodies from
-- this file's header (unchanged except the CASE on name), drop the columns.

begin;

alter table public.students
  add column if not exists lectio_name_protected boolean not null default false,
  add column if not exists lectio_name_protected_at timestamptz null;

create or replace function public.students_scrub_protected_name()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.lectio_name_protected then
    new.lectio_first_name := null;
    new.lectio_last_name := null;
    if new.lectio_name_protected_at is null then
      new.lectio_name_protected_at := now();
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.students_scrub_protected_name() from public, anon, authenticated;

drop trigger if exists students_scrub_protected_name on public.students;
create trigger students_scrub_protected_name
before insert or update on public.students
for each row
execute function public.students_scrub_protected_name();

create or replace function public.get_student_profile(p_student_id text)
returns table(
  id text, name text, description text, instagram text, birthdate date,
  show_birthday boolean, custom_pfp_url text, lectio_pfp_url text,
  class_name text, last_seen_at timestamptz, extension_installed_at timestamptz,
  extension_uninstalled_at timestamptz, app_installed_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    target.id,
    case
      when target.lectio_name_protected
       and target.supabase_id is distinct from (select auth.uid())
      then null
      else target.name
    end,
    target.description,
    target.instagram,
    case when target.show_birthday then target.birthdate else null end,
    target.show_birthday,
    target.custom_pfp_url,
    target.lectio_pfp_url,
    target.class_name,
    target.last_seen_at,
    target.extension_installed_at,
    target.extension_uninstalled_at,
    target.app_installed_at
  from public.students as target
  where target.id = nullif(trim(p_student_id), '')
    and target.school_id = (
      select viewer.school_id
      from public.students as viewer
      where viewer.supabase_id = (select auth.uid())
      limit 1
    )
  limit 1;
$$;

create or replace function public.get_student_profiles(p_student_ids text[])
returns table(
  id text, name text, description text, instagram text, birthdate date,
  show_birthday boolean, custom_pfp_url text, lectio_pfp_url text,
  class_name text, last_seen_at timestamptz, extension_installed_at timestamptz,
  extension_uninstalled_at timestamptz, app_installed_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    target.id,
    case
      when target.lectio_name_protected
       and target.supabase_id is distinct from (select auth.uid())
      then null
      else target.name
    end,
    target.description,
    target.instagram,
    case when target.show_birthday then target.birthdate else null end,
    target.show_birthday,
    target.custom_pfp_url,
    target.lectio_pfp_url,
    target.class_name,
    target.last_seen_at,
    target.extension_installed_at,
    target.extension_uninstalled_at,
    target.app_installed_at
  from public.students as target
  where target.id = any(coalesce(p_student_ids[1:200], array[]::text[]))
    and target.school_id = (
      select viewer.school_id
      from public.students as viewer
      where viewer.supabase_id = (select auth.uid())
      limit 1
    )
  limit 200;
$$;

-- CREATE OR REPLACE keeps existing ACLs; re-assert anyway.
revoke all on function public.get_student_profile(text) from public, anon;
grant execute on function public.get_student_profile(text) to authenticated, service_role;
revoke all on function public.get_student_profiles(text[]) from public, anon;
grant execute on function public.get_student_profiles(text[]) to authenticated, service_role;

create or replace function public.report_student_name_protected(p_student_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) is distinct from 'service_role' and not exists (
    select 1
    from public.students viewer
    join public.students target on target.school_id = viewer.school_id
    where viewer.supabase_id = (select auth.uid())
      and target.id = nullif(trim(p_student_id), '')
  ) then
    raise exception 'Unauthorized';
  end if;

  update public.students
     set lectio_name_protected = true
   where id = nullif(trim(p_student_id), '')
     and not lectio_name_protected;
end;
$$;

revoke all on function public.report_student_name_protected(text) from public, anon;
grant execute on function public.report_student_name_protected(text) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- VERIFICATION (read-only; wrap in BEGIN READ ONLY; ... ROLLBACK;)
--
-- a) Column exists, nobody flagged yet (expect 0):
-- select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--  where table_schema='public' and table_name='students'
--    and column_name like 'lectio_name_protected%';
-- select count(*) from public.students where lectio_name_protected;
--
-- b) Trigger present and enabled ('O'):
-- select tgname, tgenabled from pg_trigger
--  where tgrelid='public.students'::regclass and not tgisinternal;
--
-- c) Function ACLs (anon=f everywhere; trigger fn not executable by clients):
-- select p.oid::regprocedure, p.prosecdef, r.role, has_function_privilege(r.role, p.oid, 'EXECUTE')
--   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--   cross join (values ('anon'),('authenticated'),('service_role')) r(role)
--  where n.nspname='public'
--    and p.proname in ('get_student_profile','get_student_profiles',
--                      'report_student_name_protected','students_scrub_protected_name')
--  order by 1,3;
--
-- d) RPC return types unchanged (compare with pre-migration output):
-- select p.oid::regprocedure, pg_get_function_result(p.oid)
--   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--  where n.nspname='public' and p.proname in ('get_student_profile','get_student_profiles');
--
-- e) Masking logic check without auth context (as postgres: auth.uid() is
--    null, so every flagged row must come back masked; expect 0 leaks):
-- select count(*) from public.students s
--  where s.lectio_name_protected
--    and (s.lectio_first_name is not null or s.lectio_last_name is not null);
