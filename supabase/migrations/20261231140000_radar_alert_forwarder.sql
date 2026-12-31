-- Radar alerts: deliver pushes that failed from the edge functions.
--
-- ntfy.sh limits anonymous senders per IP address. Edge functions share their
-- addresses with other projects, so their pushes get HTTP 429. The database
-- has its own address and is not limited. This job picks up alert rows the
-- functions tried and failed to push (webhook_status = 'failed'), sends one
-- combined push through pg_net, and marks them 'sent' once ntfy confirms.
--
-- Rows with 'skipped' were never meant to be pushed and are left alone.
-- The topic is read from Vault (secret `radar_ntfy_topic`); without it the job
-- does nothing.
--
-- Rollback:
--   select cron.unschedule('radar-alert-forwarder');
--   drop function if exists public.forward_failed_radar_alerts();
--   alter table public.lectio_radar_alerts
--     drop column if exists push_request_id, drop column if exists push_attempts;

begin;

alter table public.lectio_radar_alerts
  add column if not exists push_request_id bigint,
  add column if not exists push_attempts smallint not null default 0;

comment on column public.lectio_radar_alerts.push_request_id is
  'pg_net request of the forwarded push, while its answer is pending.';

create or replace function public.forward_failed_radar_alerts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_topic text;
  v_ids bigint[];
  v_body text;
  v_title text;
  v_rank integer;
  v_request bigint;
begin
  -- 1. Settle earlier pushes: 2xx is delivered, anything else is retried.
  update public.lectio_radar_alerts a
  set webhook_status = case when r.status_code between 200 and 299 then 'sent' else a.webhook_status end,
      push_request_id = null
  from net._http_response r
  where a.push_request_id = r.id;

  -- 2. New failures from the last 6 hours, at most 3 tries each.
  select array_agg(q.id), max(q.rank),
         (array_agg(q.title order by q.rank desc, q.id))[1],
         string_agg('• ' || q.title
           || case when cardinality(q.pages) > 0 then ' (' || array_to_string(q.pages, ', ') || ')' else '' end,
           E'\n' order by q.rank desc, q.id)
  into v_ids, v_rank, v_title, v_body
  from (
    select a.id, a.title, a.pages,
           case a.severity when 'critical' then 3 when 'warn' then 2 else 1 end as rank
    from public.lectio_radar_alerts a
    where a.webhook_status = 'failed'
      and a.push_request_id is null
      and a.push_attempts < 3
      and a.created_at > now() - interval '6 hours'
    order by rank desc, a.id
    limit 20
    for update of a skip locked
  ) q;
  if v_ids is null then return 0; end if;

  select nullif(trim(s.decrypted_secret), '') into v_topic
  from vault.decrypted_secrets s
  where s.name = 'radar_ntfy_topic'
  order by s.created_at desc
  limit 1;
  if v_topic is null or v_topic !~ '^[A-Za-z0-9_-]{1,64}$' then return 0; end if;

  v_request := net.http_post(
    url := 'https://ntfy.sh/',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object(
      'topic', v_topic,
      'title', left(case when v_rank = 1 then 'BetterLectio: ' else 'BetterLectio-alarm: ' end || v_title, 200),
      'message', left(v_body, 3000),
      'priority', v_rank + 2
    ),
    timeout_milliseconds := 10000
  );

  update public.lectio_radar_alerts
  set push_request_id = v_request, push_attempts = push_attempts + 1
  where id = any (v_ids);
  return cardinality(v_ids);
end;
$$;

revoke all on function public.forward_failed_radar_alerts() from public, anon, authenticated;
grant execute on function public.forward_failed_radar_alerts() to service_role;

select cron.schedule('radar-alert-forwarder', '*/5 * * * *', 'select public.forward_failed_radar_alerts()');

commit;
