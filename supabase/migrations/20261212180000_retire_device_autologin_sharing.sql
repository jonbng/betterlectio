-- PROPOSED (not applied). Part of "Batch 2 — Stay logged in".
-- Full analysis: plan/reports/session-lifetime.md
--
-- PROBLEM
--   notification-register stores the *device's* autologinkeyV2 (iOS
--   LectioTokenUploadService uploads it after every rotation) and
--   notification-poller replays it WITHOUT an ASP.NET_SessionId, so every poll
--   is an autologin: Lectio consumes the key and returns a new one, the poller
--   keeps the new key (complete_notification_poll), and the device is left with
--   a consumed key. The next time the app's session idles out, the device
--   presents the consumed key -> Lectio's reuse detector clears autologinkeyV2
--   and revokes the login everywhere (device AND server). When the device then
--   re-logs in and uploads its new key, the cycle repeats.
--
-- CURRENT STATE (read-only check 2026-12-12)
--   lectio_tokens has 2 rows, both with next_poll_at in the past and
--   last_used_at = epoch, i.e. the poller has never polled them
--   (SCHEDULE_NOTIFICATIONS_ENABLED / canary scope keeps it off). So this is a
--   latent bug, not a cause of today's logouts. It must be fixed before the
--   poller is ever enabled.
--
-- SAFETY
--   Touches only the notification pipeline tables; additive column with a
--   default; disables 2 never-used rows. No user-visible effect today (the
--   poller is not running). The iOS branch feat/stay-logged-in already stops
--   uploading the key (LectioTokenUploadService.sharesDeviceAutologinKey=false).
--
-- FOLLOW-UP (edge functions, not in this file; see session-lifetime.md §6):
--   notification-register accepts {qrId,userId} minted on the device (same as
--   lectio-auth) instead of autologinToken; the server performs its own QR
--   login and stores ITS OWN jar with credential_source='server_qr_session';
--   the poller (or lectio-session-keepalive) touches that session at least
--   every 30 minutes so it never needs autologin; on session death the row is
--   disabled and the app silently mints a new QR on next foreground.

begin;

alter table public.lectio_tokens
  add column if not exists credential_source text not null default 'device_autologin';

alter table public.lectio_tokens
  drop constraint if exists lectio_tokens_credential_source_check;
alter table public.lectio_tokens
  add constraint lectio_tokens_credential_source_check
  check (credential_source in ('device_autologin', 'server_qr_session'));

comment on column public.lectio_tokens.credential_source is
  'device_autologin = legacy copy of the device''s rotating autologinkeyV2 (never poll: '
  'replaying it forks the credential and logs the student out); '
  'server_qr_session = a Lectio session the server minted for itself via QR login.';

-- Retire legacy rows so a future poller enablement cannot fork device credentials.
update public.lectio_tokens
   set disabled_at = coalesce(disabled_at, now()),
       last_error_code = 'device_key_sharing_retired',
       updated_at = now()
 where credential_source = 'device_autologin'
   and disabled_at is null;

-- Belt and braces: the claim function only hands out server-owned sessions.
create or replace function public.claim_due_notification_polls(
  p_batch_size integer default 20,
  p_lease_seconds integer default 120,
  p_student_ids text[] default array[]::text[]
)
returns table (
  student_id text, school_id bigint, key_version integer, ciphertext text,
  iv text, wrapped_dek text, wrap_iv text, claim_token uuid
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  with due as (
    select t.student_id
    from public.lectio_tokens t
    join public.notification_prefs p
      on p.student_id = t.student_id and p.enabled and p.cancellations
    where t.disabled_at is null
      and t.credential_source = 'server_qr_session'
      and t.school_id is not null
      and t.key_version is not null
      and t.ciphertext is not null
      and t.iv is not null
      and t.wrapped_dek is not null
      and t.wrap_iv is not null
      and t.next_poll_at <= now()
      and (t.claimed_until is null or t.claimed_until < now())
      and (p_student_ids is null or t.student_id = any(p_student_ids))
      and exists (select 1 from public.device_tokens d where d.student_id = t.student_id)
    order by t.next_poll_at, t.last_used_at
    for update of t skip locked
    limit greatest(1, least(coalesce(p_batch_size, 20), 50))
  ), claimed as (
    update public.lectio_tokens t
       set claimed_until = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 300))),
           claim_token = gen_random_uuid(), last_used_at = now(), updated_at = now()
      from due where t.student_id = due.student_id
    returning t.*
  )
  select c.student_id, c.school_id, c.key_version, c.ciphertext,
         c.iv, c.wrapped_dek, c.wrap_iv, c.claim_token
  from claimed c;
end;
$$;
revoke all on function public.claim_due_notification_polls(integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.claim_due_notification_polls(integer, integer, text[]) to service_role;

commit;
