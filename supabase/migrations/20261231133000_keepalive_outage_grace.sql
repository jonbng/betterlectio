-- Donor-session keepalive: a Lectio outage must not disable the credential.
--
-- On 2026-12-18 Lectio answered 503 for about two hours. Five failures in a row
-- disabled every donor session for good, and the radar canary was blind until a
-- donor logged in again.
--
-- lectio_http_5xx, lectio_http_429 and lectio_unreachable now keep retrying (at
-- most every 30 minutes, as before) until the session has gone 72 hours without
-- a success or a new capture. Terminal errors still disable at once, and every
-- other error still disables after five in a row.
--
-- Safe on prod: replaces one function body; same signature, owner and grants.
-- It changes no rows, and credentials that are already disabled stay disabled.
--
-- Rollback: re-run fail_lectio_session_keepalive from
-- 20260826233000_add_consent_gated_lectio_sessions.sql.

create or replace function public.fail_lectio_session_keepalive(
  p_grant_id uuid,
  p_claim_token uuid,
  p_error_code text,
  p_terminal boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lectio_down boolean := coalesce(p_error_code, '') ~ '^lectio_(http_(429|5[0-9]{2})|unreachable)$';
begin
  update public.lectio_session_credentials
  set consecutive_failures = consecutive_failures + 1,
      next_keepalive_at = now() + least(
        interval '30 minutes',
        make_interval(secs => (60 * power(2, least(consecutive_failures, 5)))::integer)
      ),
      claimed_until = null,
      claim_token = null,
      disabled_at = case
        when p_terminal then now()
        when v_lectio_down then
          case when greatest(last_success_at, captured_at) < now() - interval '72 hours' then now() end
        when consecutive_failures + 1 >= 5 then now()
        else null
      end,
      last_error_code = left(coalesce(p_error_code, 'unknown'), 100),
      updated_at = now()
  where grant_id = p_grant_id and claim_token = p_claim_token;
  return found;
end;
$$;

revoke all on function public.fail_lectio_session_keepalive(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.fail_lectio_session_keepalive(uuid, uuid, text, boolean) to service_role;
