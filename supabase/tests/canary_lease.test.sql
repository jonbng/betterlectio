-- pgTAP coverage for the radar canary's donor-session lease
-- (20261212190000_add_lectio_canary.sql): claim_lectio_session_for_canary,
-- release_lectio_session_canary_claim and prune_lectio_canary_history.
--
-- Donor safety contract under test:
-- * Pinned grant, fail closed: the claim needs p_grant_id and never falls back
--   to another grant. Null, unknown and revoked ids claim nothing and write no
--   audit row.
-- * The canary shares the keepalive's lease: it refuses while a lease is live
--   or ended < 10 minutes ago, and while the keepalive is unhealthy; while the
--   canary holds the lease the keepalive does not pick that grant.
-- * Release clears only the lease, and only for the token holder.
-- * Only service_role may call any of it.

-- Run: `bunx supabase start && bunx supabase test db` (manual, like the other
-- supabase/tests files; see the note in .github/workflows/build.yml).

begin;
select plan(45);

-- ── Privileges ────────────────────────────────────────────────────────────

select ok(
  not has_function_privilege('anon', 'public.claim_lectio_session_for_canary(uuid,integer)', 'EXECUTE'),
  'anon cannot claim the donor lease'
);
select ok(
  not has_function_privilege('authenticated', 'public.claim_lectio_session_for_canary(uuid,integer)', 'EXECUTE'),
  'authenticated cannot claim the donor lease'
);
select ok(
  not has_function_privilege('anon', 'public.release_lectio_session_canary_claim(uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.release_lectio_session_canary_claim(uuid,uuid)', 'EXECUTE'),
  'clients cannot release the donor lease'
);
select ok(
  not has_function_privilege('anon', 'public.prune_lectio_canary_history()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.prune_lectio_canary_history()', 'EXECUTE'),
  'clients cannot prune canary history'
);
select ok(
  has_function_privilege('service_role', 'public.claim_lectio_session_for_canary(uuid,integer)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.release_lectio_session_canary_claim(uuid,uuid)', 'EXECUTE'),
  'service_role (the canary edge function) can claim and release'
);
select ok(
  not has_table_privilege('anon', 'public.lectio_canary_runs', 'SELECT')
  and not has_table_privilege('authenticated', 'public.lectio_canary_skeletons', 'SELECT')
  and not has_table_privilege('anon', 'public.lectio_radar_alerts', 'SELECT'),
  'radar tables are not client readable'
);

set local role anon;
select throws_ok(
  $$select public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300)$$,
  '42501',
  null,
  'calling the claim as anon fails with permission denied'
);
reset role;

-- ── Fixtures: two healthy consented donors ────────────────────────────────

delete from public.lectio_session_access_audit;
delete from public.lectio_session_credentials;
delete from public.lectio_session_grants;

insert into public.lectio_session_grants (id, student_id, school_id) values
  ('00000000-0000-4000-8000-0000000000a1', '1001', 94),
  ('00000000-0000-4000-8000-0000000000b2', '1002', 94);

insert into public.lectio_session_credentials
  (grant_id, key_version, ciphertext, iv, wrapped_dek, wrap_iv,
   last_success_at, next_keepalive_at, consecutive_failures, last_error_code)
values
  ('00000000-0000-4000-8000-0000000000a1', 1, 'ct-a', 'iv-a', 'dek-a', 'wiv-a',
   now() - interval '5 minutes', now() + interval '20 minutes', 0, null),
  ('00000000-0000-4000-8000-0000000000b2', 1, 'ct-b', 'iv-b', 'dek-b', 'wiv-b',
   now() - interval '5 minutes', now() + interval '20 minutes', 0, null);

-- ── Pinned grant, fail closed ─────────────────────────────────────────────

select is(
  public.claim_lectio_session_for_canary(null, 300) ->> 'status',
  'config_missing',
  'a null grant id is config_missing (no "pick a grant" fallback)'
);
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-00000000dead'::uuid, 300) ->> 'status',
  'config_missing',
  'an unknown grant id is config_missing'
);
select is(
  (select count(*)::int from public.lectio_session_credentials where claimed_until is not null or claim_token is not null),
  0,
  'refused claims lease nothing, not even another healthy grant'
);
select is(
  (select count(*)::int from public.lectio_session_access_audit),
  0,
  'refused claims write no access audit row'
);

-- ── A successful claim ────────────────────────────────────────────────────

create temporary table claim_a on commit drop as
  select public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) as r;

select is((select r ->> 'status' from claim_a), 'claimed', 'a healthy pinned grant is claimed');
select is(
  (select (r ->> 'grant_id')::uuid from claim_a),
  '00000000-0000-4000-8000-0000000000a1'::uuid,
  'the claim is for exactly the pinned grant'
);
select is(
  (select array_agg(k order by k) from claim_a, jsonb_object_keys(r) k),
  array['ciphertext', 'claim_token', 'claimed_until', 'grant_id', 'iv', 'key_version',
        'school_id', 'status', 'student_id', 'wrap_iv', 'wrapped_dek'],
  'the claim returns the encrypted jar, identity and lease, nothing else'
);
select is(
  (select claimed_until from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  now() + interval '300 seconds',
  'the lease runs for the requested 300 s'
);
select is(
  (select claim_token from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  (select (r ->> 'claim_token')::uuid from claim_a),
  'the stored claim token is the one handed to the canary'
);
select is(
  (select claimed_until from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000b2'),
  null,
  'the other donor is untouched'
);
select is(
  (select count(*)::int from public.lectio_session_access_audit
    where grant_id = '00000000-0000-4000-8000-0000000000a1' and accessor = 'lectio-canary'),
  1,
  'the claim is audited as lectio-canary'
);

-- ── Shared lease with the keepalive ───────────────────────────────────────

select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'busy',
  'a second claim while the lease is live is busy'
);

update public.lectio_session_credentials set next_keepalive_at = now() - interval '1 minute';
select is(
  (select array_agg(grant_id order by grant_id) from public.claim_due_lectio_sessions(20, 120)),
  array['00000000-0000-4000-8000-0000000000b2'::uuid],
  'while the canary holds the lease the keepalive skips that grant'
);
-- Undo the keepalive lease on B.
update public.lectio_session_credentials
   set claimed_until = null, claim_token = null, next_keepalive_at = now() + interval '20 minutes'
 where grant_id = '00000000-0000-4000-8000-0000000000b2';
update public.lectio_session_credentials
   set next_keepalive_at = now() + interval '20 minutes'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';

-- ── Release ───────────────────────────────────────────────────────────────

create temporary table before_release on commit drop as
  select key_version, ciphertext, iv, wrapped_dek, wrap_iv, last_success_at,
         next_keepalive_at, consecutive_failures, disabled_at, last_error_code
    from public.lectio_session_credentials
   where grant_id = '00000000-0000-4000-8000-0000000000a1';

select is(
  public.release_lectio_session_canary_claim('00000000-0000-4000-8000-0000000000a1'::uuid, gen_random_uuid()),
  false,
  'release with a foreign token does nothing'
);
select isnt(
  (select claimed_until from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  null,
  'the lease survives a foreign release'
);
select is(
  public.release_lectio_session_canary_claim(
    '00000000-0000-4000-8000-0000000000b2'::uuid, (select (r ->> 'claim_token')::uuid from claim_a)),
  false,
  'a valid token cannot release a different grant'
);
select is(
  public.release_lectio_session_canary_claim(
    '00000000-0000-4000-8000-0000000000a1'::uuid, (select (r ->> 'claim_token')::uuid from claim_a)),
  true,
  'the token holder can release'
);
select is(
  (select row(claimed_until, claim_token)::text from public.lectio_session_credentials
    where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  row(null::timestamptz, null::uuid)::text,
  'release clears the lease and the token'
);
select is(
  (select row(c.key_version, c.ciphertext, c.iv, c.wrapped_dek, c.wrap_iv, c.last_success_at,
              c.next_keepalive_at, c.consecutive_failures, c.disabled_at, c.last_error_code)::text
     from public.lectio_session_credentials c
    where c.grant_id = '00000000-0000-4000-8000-0000000000a1'),
  (select row(b.*)::text from before_release b),
  'release never touches the jar, keepalive schedule or failure state'
);

-- ── Cooldown after a lease ended ──────────────────────────────────────────

update public.lectio_session_credentials set claimed_until = now() - interval '5 minutes'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'busy',
  'a lease that ended 5 minutes ago still counts as busy (a crashed holder may be mid-request)'
);
update public.lectio_session_credentials set claimed_until = now() - interval '9 minutes 59 seconds'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'busy',
  'just under 10 minutes after a lease ended is still busy'
);
update public.lectio_session_credentials set claimed_until = now() - interval '11 minutes'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'claimed',
  'more than 10 minutes after a lease ended the canary may claim'
);

-- ── Lease length is clamped to 60..600 s ──────────────────────────────────

update public.lectio_session_credentials set claimed_until = null, claim_token = null
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  (public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 10) ->> 'claimed_until')::timestamptz,
  now() + interval '60 seconds',
  'a too-short lease is raised to 60 s'
);
update public.lectio_session_credentials set claimed_until = null, claim_token = null
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  (public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 99999) ->> 'claimed_until')::timestamptz,
  now() + interval '600 seconds',
  'a too-long lease is capped at 600 s'
);
update public.lectio_session_credentials set claimed_until = null, claim_token = null
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  (public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, null) ->> 'claimed_until')::timestamptz,
  now() + interval '300 seconds',
  'a null lease length means the 300 s default'
);
update public.lectio_session_credentials set claimed_until = null, claim_token = null
 where grant_id = '00000000-0000-4000-8000-0000000000a1';

-- ── Refusals while the keepalive is unhealthy ─────────────────────────────

create temporary table audit_before on commit drop as
  select count(*)::int as n from public.lectio_session_access_audit;

update public.lectio_session_credentials set consecutive_failures = 1, last_error_code = 'ping_failed'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300),
  '{"status": "keepalive_unhealthy", "error_code": "ping_failed"}'::jsonb,
  'a failing keepalive refuses, with only the error code'
);
update public.lectio_session_credentials set consecutive_failures = 0, last_error_code = null, last_success_at = null
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'keepalive_unhealthy',
  'a never-successful keepalive refuses'
);
update public.lectio_session_credentials set last_success_at = now() - interval '46 minutes'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'keepalive_unhealthy',
  'a keepalive without success in the last 45 minutes refuses'
);
update public.lectio_session_credentials
   set last_success_at = now() - interval '5 minutes', disabled_at = now(), last_error_code = 'session_dead'
 where grant_id = '00000000-0000-4000-8000-0000000000a1';
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300),
  '{"status": "credential_disabled", "error_code": "session_dead"}'::jsonb,
  'a disabled credential refuses'
);
select is(
  (select claimed_until from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  null,
  'unhealthy and disabled refusals take no lease'
);
select is(
  (select count(*)::int from public.lectio_session_access_audit) - (select n from audit_before),
  0,
  'unhealthy and disabled refusals write no audit row'
);

-- ── Revocation ────────────────────────────────────────────────────────────

update public.lectio_session_grants set enabled = false, revoked_at = now()
 where id = '00000000-0000-4000-8000-0000000000a1';
select is(
  (select count(*)::int from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000a1'),
  0,
  'revoking the grant deletes its credential'
);
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000a1'::uuid, 300) ->> 'status',
  'config_missing',
  'a revoked grant is config_missing'
);
select is(
  (select claimed_until from public.lectio_session_credentials where grant_id = '00000000-0000-4000-8000-0000000000b2'),
  null,
  'after its pinned grant was revoked the canary still never leases the other donor'
);

-- ── Callable as service_role ──────────────────────────────────────────────

set local role service_role;
select is(
  public.claim_lectio_session_for_canary('00000000-0000-4000-8000-0000000000b2'::uuid, 120) ->> 'status',
  'claimed',
  'service_role can claim its pinned grant'
);
reset role;

-- ── Retention ─────────────────────────────────────────────────────────────

insert into public.lectio_canary_runs (id, started_at, status) overriding system value values
  (900001, now() - interval '91 days', 'ok'),
  (900002, now() - interval '1 day', 'ok');
insert into public.lectio_canary_skeletons (page, hash, skeleton, first_seen_at, last_seen_at) values
  ('forside', repeat('a', 32), '{}', now() - interval '120 days', now() - interval '100 days'),
  ('forside', repeat('b', 32), '{}', now() - interval '120 days', now() - interval '100 days'),
  ('forside', repeat('c', 32), '{}', now() - interval '2 days', now() - interval '1 day');
insert into public.lectio_canary_pages (run_id, page, status, skeleton_hash) values
  (900002, 'forside', 'ok', repeat('b', 32));
insert into public.lectio_radar_alerts (run_id, severity, kind, title, created_at) values
  (null, 'warn', 'test_old', 'old', now() - interval '91 days'),
  (null, 'warn', 'test_new', 'new', now() - interval '1 day');

select public.prune_lectio_canary_history();

select is(
  (select array_agg(id order by id) from public.lectio_canary_runs where id in (900001, 900002)),
  array[900002::bigint],
  'runs older than 90 days are pruned, recent runs kept'
);
select is(
  (select array_agg(left(hash, 1) order by hash) from public.lectio_canary_skeletons where page = 'forside'),
  array['b', 'c'],
  'old unreferenced skeletons are pruned; a skeleton a kept page row still uses survives'
);
select is(
  (select array_agg(kind order by kind) from public.lectio_radar_alerts where kind like 'test_%'),
  array['test_new'],
  'alerts older than 90 days are pruned'
);

select * from finish();
rollback;
