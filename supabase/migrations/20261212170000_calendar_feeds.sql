-- PROPOSED (not applied). Personal iCal subscription feed ("Kalender-abonnement").
-- Branch: feat/calendar-feed (worktree ../wt-calendar). Edge function:
-- supabase/functions/calendar-feed. Target repo path once approved:
-- extension/supabase/migrations/20261212170000_calendar_feeds.sql
--
-- WHAT
--   * public.calendar_feeds: one row per student who opted in. Holds only the
--     SHA-256 (hex) of a 32-byte random URL token, the user's homework
--     preference, and two small client-supplied blobs the feed cannot derive
--     server-side: hold-code -> display-name map (the extension's canonical
--     subject resolution is client-only logic) and upcoming assignment
--     deadlines (no assignments table exists).
--   * Owner RPCs (authenticated, ownership-checked like sync_student_week):
--     create_calendar_feed_token (create or rotate; returns the raw token
--     exactly once), get_calendar_feed_status, update_calendar_feed_extras,
--     revoke_calendar_feed.
--   * get_calendar_feed(p_token_hash): service-role only, used by the public
--     edge function. Returns the owner's synced lessons in a -14/+42 day
--     Copenhagen window plus assignments and last sync time; null if unknown.
--
-- SAFETY (prod)
--   * Purely additive: one new empty table, five new functions. No existing
--     table, function, grant, trigger or row is touched. No locks on hot
--     tables (only a FK to students/schools, validated on an empty table).
--   * RLS on with no policies; table privileges revoked from anon and
--     authenticated, so the only access paths are the RPCs below.
--   * Rollback: drop the five functions and the table (see bottom).
--
-- DATA SOURCE NOTE
--   Lessons come from the existing lessons/student_lessons/week_sync rows that
--   iOS/Android (and, with this branch, the extension) already write through
--   sync_student_week. The feed itself never contacts Lectio.

begin;

create table if not exists public.calendar_feeds (
  student_id text primary key
    references public.students(id) on delete cascade,
  school_id bigint not null
    references public.schools(id) on update cascade on delete cascade,
  token_hash text not null unique
    check (token_hash ~ '^[0-9a-f]{64}$'),
  include_homework boolean not null default true,
  subject_names jsonb not null default '{}'::jsonb
    check (jsonb_typeof(subject_names) = 'object'),
  assignments jsonb not null default '[]'::jsonb
    check (jsonb_typeof(assignments) = 'array'),
  extras_updated_at timestamptz,
  created_at timestamptz not null default now(),
  rotated_at timestamptz not null default now(),
  last_fetched_at timestamptz
);

comment on table public.calendar_feeds is
  'Opt-in personal iCal feeds. token_hash = sha256(hex token); the raw token is only ever returned once by create_calendar_feed_token.';

alter table public.calendar_feeds enable row level security;
revoke all on table public.calendar_feeds from public, anon, authenticated;
grant select, insert, update, delete on table public.calendar_feeds to service_role;

-- ── Owner RPCs ──────────────────────────────────────────────────────────

create or replace function public.create_calendar_feed_token(
  p_student_id text,
  p_school_id bigint
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_school_id bigint;
  v_token text;
  v_last_rotation timestamptz;
begin
  select s.school_id into v_school_id
  from public.students s
  where s.id = p_student_id
    and s.school_id = p_school_id
    and s.supabase_id = (select auth.uid());
  if v_school_id is null then
    raise exception 'Unauthorized';
  end if;

  select f.rotated_at into v_last_rotation
  from public.calendar_feeds f
  where f.student_id = p_student_id;
  if v_last_rotation is not null and v_last_rotation > now() - interval '5 seconds' then
    raise exception 'Too many requests';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.calendar_feeds (student_id, school_id, token_hash)
  values (p_student_id, v_school_id, encode(extensions.digest(v_token, 'sha256'), 'hex'))
  on conflict (student_id) do update
  set token_hash = excluded.token_hash,
      school_id = excluded.school_id,
      rotated_at = now(),
      last_fetched_at = null;

  return v_token;
end;
$$;

create or replace function public.get_calendar_feed_status(
  p_student_id text,
  p_school_id bigint
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not exists (
    select 1 from public.students s
    where s.id = p_student_id
      and s.school_id = p_school_id
      and s.supabase_id = (select auth.uid())
  ) then
    raise exception 'Unauthorized';
  end if;

  select jsonb_build_object(
    'enabled', true,
    'include_homework', f.include_homework,
    'created_at', f.created_at,
    'rotated_at', f.rotated_at,
    'last_fetched_at', f.last_fetched_at,
    'extras_updated_at', f.extras_updated_at,
    'last_synced_at', (
      select max(w.last_synced_at) from public.week_sync w where w.student_id = f.student_id
    )
  )
  into v_result
  from public.calendar_feeds f
  where f.student_id = p_student_id;

  return coalesce(v_result, jsonb_build_object('enabled', false));
end;
$$;

-- Null arguments keep the stored value. Returns false when the feed is not
-- enabled (the client then simply stops uploading).
create or replace function public.update_calendar_feed_extras(
  p_student_id text,
  p_school_id bigint,
  p_subject_names jsonb default null,
  p_assignments jsonb default null,
  p_include_homework boolean default null
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignments jsonb;
  v_subject_names jsonb;
begin
  if not exists (
    select 1 from public.students s
    where s.id = p_student_id
      and s.school_id = p_school_id
      and s.supabase_id = (select auth.uid())
  ) then
    raise exception 'Unauthorized';
  end if;

  if p_subject_names is not null then
    if jsonb_typeof(p_subject_names) <> 'object'
       or (select count(*) from jsonb_object_keys(p_subject_names)) > 300
       or octet_length(p_subject_names::text) > 32768
       or exists (
         select 1 from jsonb_each(p_subject_names) e
         where jsonb_typeof(e.value) <> 'string'
           or length(e.key) > 200
           or length(e.value #>> '{}') > 200
       ) then
      raise exception 'Invalid subject names payload';
    end if;
    v_subject_names := p_subject_names;
  end if;

  if p_assignments is not null then
    if jsonb_typeof(p_assignments) <> 'array'
       or jsonb_array_length(p_assignments) > 500
       or octet_length(p_assignments::text) > 131072
       or exists (
         select 1 from jsonb_array_elements(p_assignments) a
         where jsonb_typeof(a) <> 'object'
       ) then
      raise exception 'Invalid assignments payload';
    end if;
    begin
      -- Keep only known fields; a bad timestamp aborts the whole upload.
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id,
               'title', left(coalesce(x.title, ''), 500),
               'hold', left(x.hold, 200),
               'deadline', x.deadline::timestamptz,
               'status', left(x.status, 32)
             ) order by x.deadline::timestamptz), '[]'::jsonb)
      into v_assignments
      from jsonb_to_recordset(p_assignments) as x(
        id text, title text, hold text, deadline text, status text
      )
      where x.id is not null and btrim(x.id) <> '' and length(x.id) <= 64
        and x.deadline is not null;
    exception when others then
      raise exception 'Invalid assignments payload';
    end;
  end if;

  update public.calendar_feeds f
  set subject_names = coalesce(v_subject_names, f.subject_names),
      assignments = coalesce(v_assignments, f.assignments),
      include_homework = coalesce(p_include_homework, f.include_homework),
      extras_updated_at = case
        when v_subject_names is not null or v_assignments is not null then now()
        else f.extras_updated_at
      end
  where f.student_id = p_student_id;

  return found;
end;
$$;

create or replace function public.revoke_calendar_feed(
  p_student_id text,
  p_school_id bigint
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.students s
    where s.id = p_student_id
      and s.school_id = p_school_id
      and s.supabase_id = (select auth.uid())
  ) then
    raise exception 'Unauthorized';
  end if;

  delete from public.calendar_feeds f where f.student_id = p_student_id;
  return found;
end;
$$;

-- ── Feed read (service role only) ───────────────────────────────────────

create or replace function public.get_calendar_feed(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_feed public.calendar_feeds%rowtype;
  v_today date := (now() at time zone 'Europe/Copenhagen')::date;
  v_lessons jsonb;
  v_assignments jsonb;
  v_last_synced timestamptz;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_feed
  from public.calendar_feeds f
  where f.token_hash = p_token_hash;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'lesson_key', l.lesson_key,
           'lesson_date', l.lesson_date,
           'start_time', l.start_time,
           'end_time', l.end_time,
           'title', l.title,
           'teacher', l.teacher,
           'room', l.room,
           'status', l.status,
           'notes', case when v_feed.include_homework then l.notes end,
           'homework', case when v_feed.include_homework then l.homework end,
           'updated_at', l.updated_at
         ) order by l.lesson_date, l.start_time, l.lesson_key), '[]'::jsonb)
  into v_lessons
  from (
    select l.*
    from public.student_lessons sl
    join public.lessons l on l.id = sl.lesson_id
    where sl.student_id = v_feed.student_id
      and l.school_id = v_feed.school_id
      and l.lesson_date between v_today - 14 and v_today + 42
    order by l.lesson_date, l.start_time
    limit 1500
  ) l;

  select coalesce(jsonb_agg(a order by a ->> 'deadline'), '[]'::jsonb)
  into v_assignments
  from jsonb_array_elements(v_feed.assignments) a
  where (a ->> 'deadline')::timestamptz between now() - interval '14 days' and now() + interval '180 days';

  select max(w.last_synced_at) into v_last_synced
  from public.week_sync w
  where w.student_id = v_feed.student_id;

  -- At most one write per feed per hour, however often calendars poll.
  update public.calendar_feeds f
  set last_fetched_at = now()
  where f.student_id = v_feed.student_id
    and (f.last_fetched_at is null or f.last_fetched_at < now() - interval '1 hour');

  return jsonb_build_object(
    'student_id', v_feed.student_id,
    'school_id', v_feed.school_id,
    'include_homework', v_feed.include_homework,
    'subject_names', v_feed.subject_names,
    'assignments', v_assignments,
    'last_synced_at', v_last_synced,
    'lessons', v_lessons
  );
end;
$$;

-- ── Grants ──────────────────────────────────────────────────────────────

revoke all on function public.create_calendar_feed_token(text, bigint) from public, anon;
revoke all on function public.get_calendar_feed_status(text, bigint) from public, anon;
revoke all on function public.update_calendar_feed_extras(text, bigint, jsonb, jsonb, boolean) from public, anon;
revoke all on function public.revoke_calendar_feed(text, bigint) from public, anon;
revoke all on function public.get_calendar_feed(text) from public, anon, authenticated;

grant execute on function public.create_calendar_feed_token(text, bigint) to authenticated, service_role;
grant execute on function public.get_calendar_feed_status(text, bigint) to authenticated, service_role;
grant execute on function public.update_calendar_feed_extras(text, bigint, jsonb, jsonb, boolean) to authenticated, service_role;
grant execute on function public.revoke_calendar_feed(text, bigint) to authenticated, service_role;
grant execute on function public.get_calendar_feed(text) to service_role;

commit;

-- ROLLBACK
-- begin;
-- drop function if exists public.get_calendar_feed(text);
-- drop function if exists public.revoke_calendar_feed(text, bigint);
-- drop function if exists public.update_calendar_feed_extras(text, bigint, jsonb, jsonb, boolean);
-- drop function if exists public.get_calendar_feed_status(text, bigint);
-- drop function if exists public.create_calendar_feed_token(text, bigint);
-- drop table if exists public.calendar_feeds;
-- commit;
