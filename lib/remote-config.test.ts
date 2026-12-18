import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  EMPTY_REMOTE_CONFIG,
  REMOTE_CONFIG_MAX_STALE_MS,
  REMOTE_CONFIG_TTL_MS,
  applyFetchResult,
  compareVersions,
  fetchRemoteConfig,
  isCacheFresh,
  parseCache,
  parseRemoteConfig,
  resolveOverride,
  usableConfig,
  type RemoteConfig,
} from './remote-config';

const ctx = { version: '0.0.50', browser: 'chrome' };
const rule = (over: Record<string, unknown>) => ({
  key: 'opgaver', mode: 'native', minVersion: null, maxVersion: null, browsers: [], message: null, ...over,
});
const config = (...rules: Record<string, unknown>[]) => parseRemoteConfig({ rules: rules.map(rule) })!;

describe('parseRemoteConfig', () => {
  test('rejects non-objects and missing rules', () => {
    assert.equal(parseRemoteConfig(null), null);
    assert.equal(parseRemoteConfig({}), null);
    assert.equal(parseRemoteConfig('x'), null);
  });
  test('drops invalid rules instead of guessing', () => {
    const parsed = parseRemoteConfig({
      rules: [
        rule({ mode: 'off' }),
        rule({ key: 'bad key!' }),
        rule({ minVersion: 'latest' }),
        rule({ key: 'Fravaer', message: '  Vi kigger på det  ' }),
      ],
    });
    assert.equal(parsed?.rules.length, 1);
    assert.equal(parsed?.rules[0].key, 'fravaer');
    assert.equal(parsed?.rules[0].message, 'Vi kigger på det');
  });
});

describe('compareVersions', () => {
  test('numeric, not lexicographic', () => {
    assert.equal(compareVersions('0.0.9', '0.0.10'), -1);
    assert.equal(compareVersions('0.1', '0.0.99'), 1);
    assert.equal(compareVersions('0.0.50', '0.0.50.0'), 0);
  });
});

describe('resolveOverride', () => {
  test('no config means enabled', () => {
    assert.equal(resolveOverride(null, 'opgaver', ctx).mode, 'enabled');
  });
  test('exact native rule wins', () => {
    const r = resolveOverride(config(rule({ message: 'Hej' })), 'opgaver', ctx);
    assert.deepEqual(r, { mode: 'native', message: 'Hej', matchedKey: 'opgaver', ruleId: null });
  });
  test('enabled rows do nothing', () => {
    assert.equal(resolveOverride(config(rule({ mode: 'enabled' })), 'opgaver', ctx).mode, 'enabled');
  });
  test('version range is inclusive', () => {
    const c = config(rule({ minVersion: '0.0.48', maxVersion: '0.0.50' }));
    assert.equal(resolveOverride(c, 'opgaver', ctx).mode, 'native');
    assert.equal(resolveOverride(c, 'opgaver', { ...ctx, version: '0.0.51' }).mode, 'enabled');
    assert.equal(resolveOverride(c, 'opgaver', { ...ctx, version: '0.0.47' }).mode, 'enabled');
  });
  test('browser filter', () => {
    const c = config(rule({ browsers: ['firefox'] }));
    assert.equal(resolveOverride(c, 'opgaver', ctx).mode, 'enabled');
    assert.equal(resolveOverride(c, 'opgaver', { ...ctx, browser: 'firefox' }).mode, 'native');
  });
  test('wildcard covers pages but never the layout', () => {
    const c = config(rule({ key: '*' }));
    assert.equal(resolveOverride(c, 'karakterer', ctx).matchedKey, '*');
    assert.equal(resolveOverride(c, 'layout', ctx).mode, 'enabled');
  });
});

describe('cache', () => {
  const now = 1_000_000_000_000;
  const cfg: RemoteConfig = config(rule({}));

  test('round-trips through JSON', () => {
    const cache = { config: cfg, fetchedAt: now, checkedAt: now };
    assert.deepEqual(parseCache(JSON.stringify(cache)), cache);
    assert.equal(parseCache('{broken'), null);
  });
  test('too-old config falls back to defaults', () => {
    const cache = { config: cfg, fetchedAt: now - REMOTE_CONFIG_MAX_STALE_MS - 1, checkedAt: now };
    assert.equal(usableConfig(cache, now), null);
    assert.equal(usableConfig({ ...cache, fetchedAt: now }, now), cfg);
  });
  test('freshness follows checkedAt and the TTL', () => {
    assert.equal(isCacheFresh({ config: cfg, fetchedAt: 0, checkedAt: now }, now + 1000), true);
    assert.equal(isCacheFresh({ config: cfg, fetchedAt: 0, checkedAt: now }, now + REMOTE_CONFIG_TTL_MS), false);
    assert.equal(isCacheFresh(null, now), false);
  });
  test('errors keep the previous config, missing RPC clears it', () => {
    const prev = { config: cfg, fetchedAt: now - 5000, checkedAt: now - 5000 };
    assert.deepEqual(applyFetchResult(prev, { kind: 'error' }, now), { ...prev, checkedAt: now });
    assert.deepEqual(applyFetchResult(prev, { kind: 'missing' }, now), {
      config: EMPTY_REMOTE_CONFIG, fetchedAt: now, checkedAt: now,
    });
    assert.equal(usableConfig(applyFetchResult(null, { kind: 'error' }, now), now), null);
  });
});

describe('fetchRemoteConfig', () => {
  const fakeFetch = (status: number, body: unknown) =>
    (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

  test('parses a valid payload', async () => {
    const res = await fetchRemoteConfig('https://x.supabase.co', 'k', fakeFetch(200, { rules: [rule({})] }));
    assert.equal(res.kind, 'ok');
  });
  test('treats a missing RPC (PGRST202) as "nothing configured"', async () => {
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(404, '{"code":"PGRST202","message":"Could not find the function"}'))).kind, 'missing');
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(400, '{"code":"PGRST202"}'))).kind, 'missing');
  });
  test('a bare 404 (gateway, proxy) is an error, not "missing"', async () => {
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(404, ''))).kind, 'error');
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(404, '<html>Not Found</html>'))).kind, 'error');
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(404, '{"code":"PGRST116"}'))).kind, 'error');
  });
  test('server and network errors are errors', async () => {
    assert.equal((await fetchRemoteConfig('https://x', 'k', fakeFetch(500, 'boom'))).kind, 'error');
    const throwing = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    assert.equal((await fetchRemoteConfig('https://x', 'k', throwing)).kind, 'error');
    assert.equal((await fetchRemoteConfig('', 'k', throwing)).kind, 'error');
  });
  test('sends an anonymous GET', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    const spy = (async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return new Response('{"rules":[]}', { status: 200 });
    }) as unknown as typeof fetch;
    await fetchRemoteConfig('https://x.supabase.co/', 'pub', spy);
    assert.equal(seen!.url, 'https://x.supabase.co/rest/v1/rpc/get_extension_remote_config');
    assert.equal(seen!.init?.method, 'GET');
    assert.equal(seen!.init?.credentials, 'omit');
    assert.equal((seen!.init?.headers as Record<string, string>).apikey, 'pub');
    assert.equal(seen!.init?.cache, 'no-cache');
  });
});

describe('school targeting', () => {
  const school94 = { ...ctx, schoolId: '94' };
  test('scopedRules are read and only match listed schools', () => {
    const parsed = parseRemoteConfig({
      rules: [],
      scopedRules: [rule({ key: 'fravaer', schoolIds: [94, '52'] })],
    })!;
    assert.deepEqual(parsed.rules[0].schoolIds, ['94', '52']);
    assert.equal(resolveOverride(parsed, 'fravaer', school94).mode, 'native');
    assert.equal(resolveOverride(parsed, 'fravaer', { ...ctx, schoolId: '7' }).mode, 'enabled');
    assert.equal(resolveOverride(parsed, 'fravaer', ctx).mode, 'enabled');
  });
  test('legacy rules without schoolIds still apply everywhere', () => {
    const parsed = config(rule({ key: 'opgaver' }));
    assert.deepEqual(parsed.rules[0].schoolIds, []);
    assert.equal(resolveOverride(parsed, 'opgaver', school94).mode, 'native');
    assert.equal(resolveOverride(parsed, 'opgaver', ctx).mode, 'native');
  });
  test('a malformed school list drops the rule instead of widening it', () => {
    const parsed = parseRemoteConfig({ rules: [], scopedRules: [rule({ schoolIds: ['94', 'abc'] }), rule({ schoolIds: 'all' })] })!;
    assert.equal(parsed.rules.length, 0);
  });
  test('a scoped rule without schools is dropped, never widened to everyone', () => {
    const parsed = parseRemoteConfig({ rules: [], scopedRules: [rule({ schoolIds: [] }), rule({ key: 'fravaer' })] })!;
    assert.equal(parsed.rules.length, 0);
    assert.equal(resolveOverride(parsed, 'opgaver', school94).mode, 'enabled');
  });
  test('kill switch simulation: per-school native for one school only, via the cached mirror', () => {
    // Exactly what get_extension_remote_config returns in prod today ({rules: [], scopedRules: []}),
    // plus one admin rule: fravær native at school 94 only.
    const payload = {
      rules: [],
      scopedRules: [{ key: 'fravaer', mode: 'native', minVersion: null, maxVersion: null, browsers: [], schoolIds: [94], message: null }],
    };
    const now = 1_800_000_000_000;
    const cached = parseCache(JSON.stringify({ config: payload, fetchedAt: now - 60_000, checkedAt: now - 60_000 }));
    const usable = usableConfig(cached, now);
    assert.ok(usable);
    assert.equal(resolveOverride(usable, 'fravaer', school94).mode, 'native');
    assert.equal(resolveOverride(usable, 'fravaer', { ...ctx, schoolId: '52' }).mode, 'enabled');
    assert.equal(resolveOverride(usable, 'fravaer', { ...ctx, schoolId: null }).mode, 'enabled');
    assert.equal(resolveOverride(usable, 'opgaver', school94).mode, 'enabled');
    assert.equal(resolveOverride(usable, 'layout', school94).mode, 'enabled');
    // A client <= 0.0.50 reads only `rules`: it sees nothing, so it stays enabled everywhere.
    assert.equal(resolveOverride(parseRemoteConfig({ rules: payload.rules })!, 'fravaer', school94).mode, 'enabled');
    // The empty prod payload means everything enabled.
    assert.equal(resolveOverride(parseRemoteConfig({ rules: [], scopedRules: [] })!, 'fravaer', school94).mode, 'enabled');
  });
  test('mobile browser values never match the extension', () => {
    const parsed = config(rule({ browsers: ['ios', 'android'] }));
    assert.equal(resolveOverride(parsed, 'opgaver', school94).mode, 'enabled');
  });
  test('old payload shape (no scopedRules) parses unchanged', () => {
    assert.equal(parseRemoteConfig({ rules: [rule({})] })?.rules.length, 1);
  });
});
