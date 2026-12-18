-- pgTAP coverage for the extension kill switch RPC get_extension_remote_config()
-- (20261212160000_add_extension_remote_config.sql + 20261212210000_remote_config_school_targeting.sql).
--
-- What this protects (lib/remote-config.ts, "Protocol"):
-- * 0.0.50 reads `rules` AND `scopedRules`, 0.0.51 reads both plus `rules2`.
--   A school-scoped rule must therefore never appear in `rules`, and a
--   `scopedRules` entry must never have an empty `schoolIds` (0.0.50 has no
--   guard against that and would apply it to every school).
-- * Malformed school data can never silently turn a scoped rule into a global
--   one (null list, null element, 0 or negative ids are all rejected).
-- * Clients only see the evaluated payload, never the table or the internal note.
--
-- Written as behavioural invariants (required fields, not exact field sets), so
-- it keeps passing once the protocol v2 proposal
-- (plan/proposed-migrations/20261218110000_remote_config_v2.sql) is applied.

-- Run: `bunx supabase start && bunx supabase test db` (manual, like the other
-- supabase/tests files; see the note in .github/workflows/build.yml).

begin;
select plan(30);

-- ── Privileges ────────────────────────────────────────────────────────────

select ok(
  has_function_privilege('anon', 'public.get_extension_remote_config()', 'EXECUTE'),
  'anon can execute get_extension_remote_config()'
);
select ok(
  has_function_privilege('authenticated', 'public.get_extension_remote_config()', 'EXECUTE'),
  'authenticated can execute get_extension_remote_config()'
);
select ok(
  not has_table_privilege('anon', 'public.extension_remote_config_rules', 'SELECT'),
  'anon cannot read the rules table directly'
);
select ok(
  not has_table_privilege('authenticated', 'public.extension_remote_config_rules', 'SELECT'),
  'authenticated cannot read the rules table directly'
);
select ok(
  not has_table_privilege('anon', 'public.extension_remote_config_rules', 'INSERT')
  and not has_table_privilege('authenticated', 'public.extension_remote_config_rules', 'UPDATE'),
  'clients cannot write rules'
);

-- ── Empty table ───────────────────────────────────────────────────────────

delete from public.extension_remote_config_rules;

select is(
  jsonb_typeof(public.get_extension_remote_config() -> 'rules'),
  'array',
  'an empty table still returns a `rules` array (0.0.50 treats a missing array as malformed)'
);
select is(
  jsonb_array_length(public.get_extension_remote_config() -> 'rules')
    + coalesce(jsonb_array_length(public.get_extension_remote_config() -> 'scopedRules'), 0),
  0,
  'an empty table serves no rules'
);

-- ── Fixtures ──────────────────────────────────────────────────────────────

insert into public.extension_remote_config_rules
  (key, mode, min_version, max_version, browsers, school_ids, message, note)
values
  ('opgaver',    'native',  '0.0.50', '0.0.51', '{chrome}', '{}',       'Opgaver er midlertidigt slået fra', 'internal-note-must-not-leak'),
  ('*',          'enabled', null,     null,     '{}',       '{}',       null, null),
  ('fravaer',    'native',  null,     null,     '{}',       '{94}',     null, null),
  ('karakterer', 'native',  null,     null,     '{edge}',   '{94,517}', null, null);

create temporary table rc on commit drop as
  select public.get_extension_remote_config() as body;

-- ── Array placement ───────────────────────────────────────────────────────

select is(
  (select array_agg(e ->> 'key' order by e ->> 'key') from rc, jsonb_array_elements(body -> 'rules') e),
  array['*', 'opgaver'],
  '`rules` holds exactly the global rules'
);
select is(
  (select array_agg(e ->> 'key' order by e ->> 'key') from rc, jsonb_array_elements(body -> 'scopedRules') e),
  array['fravaer', 'karakterer'],
  '`scopedRules` holds exactly the school-scoped rules'
);
select is(
  (select count(*)::int
     from rc, jsonb_array_elements(body -> 'rules') g, jsonb_array_elements(body -> 'scopedRules') s
    where g ->> 'key' = s ->> 'key'),
  0,
  'no rule appears in both `rules` and `scopedRules`'
);
select is(
  (select count(*)::int from rc, jsonb_array_elements(body -> 'rules') e
    where jsonb_typeof(e -> 'schoolIds') = 'array' and jsonb_array_length(e -> 'schoolIds') > 0),
  0,
  'no `rules` entry carries a school list (a scoped rule never reaches the global array)'
);
select is(
  (select count(*)::int from rc, jsonb_array_elements(body -> 'scopedRules') e
    where jsonb_typeof(e -> 'schoolIds') is distinct from 'array' or jsonb_array_length(e -> 'schoolIds') = 0),
  0,
  'every `scopedRules` entry has a non-empty schoolIds array (0.0.50 would apply an empty one globally)'
);
select is(
  (select e -> 'schoolIds' from rc, jsonb_array_elements(body -> 'scopedRules') e where e ->> 'key' = 'karakterer'),
  '[94, 517]'::jsonb,
  'school ids are served as a JSON number array, in order'
);

-- ── Rule shape (what 0.0.50 needs to parse a rule) ────────────────────────

select is(
  (select count(*)::int
     from rc, jsonb_array_elements((body -> 'rules') || coalesce(body -> 'scopedRules', '[]'::jsonb)) e
    where not (e ?& array['key', 'mode', 'minVersion', 'maxVersion', 'browsers'])),
  0,
  'every legacy-array rule carries key, mode, minVersion, maxVersion and browsers'
);
select is(
  (select count(*)::int
     from rc, jsonb_array_elements((body -> 'rules') || coalesce(body -> 'scopedRules', '[]'::jsonb)) e
    where e ->> 'mode' not in ('enabled', 'native')),
  0,
  'legacy arrays only carry modes 0.0.50 understands'
);
select is(
  (select jsonb_build_array(e -> 'minVersion', e -> 'maxVersion', e -> 'browsers', e -> 'message')
     from rc, jsonb_array_elements(body -> 'rules') e where e ->> 'key' = 'opgaver'),
  '["0.0.50", "0.0.51", ["chrome"], "Opgaver er midlertidigt slået fra"]'::jsonb,
  'version bounds, browsers and message are echoed unchanged'
);
select is(
  (select e -> 'minVersion' from rc, jsonb_array_elements(body -> 'rules') e where e ->> 'key' = '*'),
  'null'::jsonb,
  'an unbounded rule serves JSON null bounds'
);
select ok(
  (select position('internal-note-must-not-leak' in body::text) = 0 from rc),
  'the internal note never reaches clients'
);
select ok(
  coalesce(current_setting('response.headers', true), '') ~ 'Cache-Control.*max-age=',
  'the RPC sets a bounded Cache-Control header'
);

-- ── A scoped rule can never degrade into a global one ─────────────────────

select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, school_ids) values ('beskeder', 'native', null)$$,
  '23502',
  null,
  'a null school list is rejected (it can never mean "all schools")'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, school_ids) values ('beskeder', 'native', '{94,null}')$$,
  '23514',
  null,
  'a school list with a null element is rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, school_ids) values ('beskeder', 'native', '{0}')$$,
  '23514',
  null,
  'school id 0 is rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, school_ids) values ('beskeder', 'native', '{-94}')$$,
  '23514',
  null,
  'negative school ids are rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, school_ids)
    select 'beskeder', 'native', array_agg(g) from generate_series(1, 501) g$$,
  '23514',
  null,
  'more than 500 schools is rejected'
);

-- Clearing a rule's school list is an explicit admin action that makes it global;
-- it then leaves `scopedRules` (never sits there with an empty list).
update public.extension_remote_config_rules set school_ids = '{}' where key = 'fravaer';
select is(
  (select jsonb_build_array(
     (select count(*) from jsonb_array_elements(b -> 'rules') e where e ->> 'key' = 'fravaer'),
     (select count(*) from jsonb_array_elements(b -> 'scopedRules') e where e ->> 'key' = 'fravaer'))
   from (select public.get_extension_remote_config() as b) x),
  '[1, 0]'::jsonb,
  'a rule whose school list is emptied moves to `rules` and is gone from `scopedRules`'
);

-- ── Row validation ────────────────────────────────────────────────────────

select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode) values ('beskeder', 'bogus')$$,
  '23514',
  null,
  'unknown modes are rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode) values ('Bad Key', 'native')$$,
  '23514',
  null,
  'keys outside the client key grammar are rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, min_version, max_version) values ('beskeder', 'native', '0.0.51', '0.0.50')$$,
  '23514',
  null,
  'minVersion above maxVersion is rejected'
);
select throws_ok(
  $$insert into public.extension_remote_config_rules (key, mode, browsers) values ('beskeder', 'native', '{netscape}')$$,
  '23514',
  null,
  'unknown browsers are rejected'
);

-- ── Callable as the anonymous client role ─────────────────────────────────

set local role anon;
select is(
  (select jsonb_array_length(public.get_extension_remote_config() -> 'scopedRules')),
  1,
  'anon gets the evaluated payload through the security definer RPC'
);
reset role;

select * from finish();
rollback;
