// Remote config protocol v2: `lenient` contract rules, `rules2` with
// `requires`/`platform`/`expiresAt`, rule ids and `rev`, the PGRST202-only
// "missing" rule, monotonic mirror writes, the hide-flash layout stamp, and
// the guarantee that none of it widens what a 0.0.50 client does.
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EMPTY_REMOTE_CONFIG,
  REMOTE_CAPABILITIES,
  REMOTE_CONFIG_STORAGE_KEY,
  applyFetchResult,
  configAgeBucket,
  fetchRemoteConfig,
  isContractKey,
  parseCache,
  parseRemoteConfig,
  refreshRemoteConfigMirror,
  remoteConfigTelemetry,
  resolveLayoutOverride,
  resolveLenient,
  resolveOverride,
  shouldReplaceCache,
  writeRemoteConfigMirror,
  readRemoteConfigMirror,
  type RemoteConfigCache,
  type RemoteOverride,
} from './remote-config';
import * as v050 from './__compat__/remote-config-v0.0.50';

const ctx = { version: '0.0.51', browser: 'chrome', schoolId: '94', now: Date.parse('2026-12-18T12:00:00Z') };
const rule = (over: Record<string, unknown>) => ({
  key: 'opgaver', mode: 'native', minVersion: null, maxVersion: null, browsers: [], message: null, ...over,
});

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

describe('lenient mode (contract:<page>[:<reason>])', () => {
  test('accepted only on contract keys, never on layout, * or feature keys', () => {
    const parsed = parseRemoteConfig({
      rules: [
        rule({ key: 'contract:fravaer', mode: 'lenient' }),
        rule({ key: 'contract:fravaer:fravaer_records_partial', mode: 'lenient' }),
        rule({ key: 'layout', mode: 'lenient' }),
        rule({ key: '*', mode: 'lenient' }),
        rule({ key: 'schedule', mode: 'lenient' }),
      ],
    })!;
    expect(parsed.rules.map((r) => r.key)).toEqual(['contract:fravaer', 'contract:fravaer:fravaer_records_partial']);
  });

  test('contract keys can be enabled (switched off) but never native; malformed ones are dropped', () => {
    const parsed = parseRemoteConfig({
      rules: [
        rule({ key: 'contract:fravaer', mode: 'native' }),
        rule({ key: 'contract:fravaer', mode: 'enabled' }),
        rule({ key: 'contract:', mode: 'lenient' }),
        rule({ key: 'contract:fravaer:a:b', mode: 'lenient' }),
        rule({ key: 'contract:fravaer:Bad-Reason', mode: 'lenient' }),
      ],
    })!;
    expect(parsed.rules.map((r) => `${r.key}/${r.mode}`)).toEqual(['contract:fravaer/enabled']);
    expect(isContractKey('contract:fravaer:fravaer_records_partial')).toBe(true);
    expect(isContractKey('fravaer')).toBe(false);
  });

  test('matches reason, then check, then page; most specific first', () => {
    const config = parseRemoteConfig({
      rules: [
        rule({ key: 'contract:fravaer', mode: 'lenient', id: 'page-rule' }),
        rule({ key: 'contract:fravaer:fravaer_records', mode: 'lenient', id: 'check-rule' }),
        rule({ key: 'contract:fravaer:fravaer_records_partial', mode: 'lenient', id: 'reason-rule' }),
      ],
    })!;
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_records_partial', check: 'fravaer_records' }, ctx))
      .toEqual({ matchedKey: 'contract:fravaer:fravaer_records_partial', ruleId: 'reason-rule' });
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_records_empty', check: 'fravaer_records' }, ctx)?.ruleId)
      .toBe('check-rule');
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_holds_empty', check: 'fravaer_holds' }, ctx)?.ruleId)
      .toBe('page-rule');
    expect(resolveLenient(config, 'karakterer', { reason: 'karakterer_empty' }, ctx)).toBeNull();
    expect(resolveLenient(null, 'fravaer', { reason: 'fravaer_records_partial' }, ctx)).toBeNull();
  });

  test('honours school, version and browser narrowing', () => {
    const config = parseRemoteConfig({
      rules: [],
      scopedRules: [rule({ key: 'contract:fravaer', mode: 'lenient', schoolIds: [52] })],
    })!;
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_records_partial' }, ctx)).toBeNull();
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_records_partial' }, { ...ctx, schoolId: '52' })).not.toBeNull();
    const versioned = parseRemoteConfig({ rules: [rule({ key: 'contract:fravaer', mode: 'lenient', maxVersion: '0.0.50' })] })!;
    expect(resolveLenient(versioned, 'fravaer', { reason: 'x_empty' }, ctx)).toBeNull();
  });

  test('a lenient rule never makes a page native, and * never covers contract keys', () => {
    const config = parseRemoteConfig({
      rules: [rule({ key: 'contract:fravaer', mode: 'lenient' }), rule({ key: '*', mode: 'native' })],
    })!;
    expect(resolveOverride(config, 'contract:fravaer', ctx).mode).toBe('enabled');
    expect(resolveLenient(config, 'fravaer', { reason: 'fravaer_records_partial' }, ctx)).not.toBeNull();
    // The wildcard still sends the page itself to native (native beats lenient upstream).
    expect(resolveOverride(config, 'fravaer', ctx).mode).toBe('native');
  });
});

describe('rules2', () => {
  test('is parsed separately from rules and applies like a rule', () => {
    const config = parseRemoteConfig({ rules: [], rules2: [rule({ key: 'karakterer', id: 7 })] })!;
    expect(config.rules).toEqual([]);
    expect(config.rules2).toHaveLength(1);
    expect(resolveOverride(config, 'karakterer', ctx)).toEqual({
      mode: 'native', message: null, matchedKey: 'karakterer', ruleId: '7',
    });
  });

  test('a rule naming an unknown capability is dropped; known ones are kept', () => {
    const config = parseRemoteConfig({
      rules: [],
      rules2: [
        rule({ key: 'a', requires: ['lectio-versions'] }),
        rule({ key: 'b', requires: ['schools', 'LENIENT'] }),
        rule({ key: 'c', requires: 'schools' }),
        rule({ key: 'd', requires: [42] }),
        rule({ key: 'e', requires: [] }),
      ],
    })!;
    expect(config.rules2.map((r) => r.key)).toEqual(['b', 'e']);
    expect(config.rules2[0].requires).toEqual(['schools', 'lenient']);
    for (const cap of config.rules2[0].requires) expect(REMOTE_CAPABILITIES).toContain(cap);
  });

  test('requires is honoured in the legacy arrays too (stricter, never wider)', () => {
    const config = parseRemoteConfig({ rules: [rule({ requires: ['future-thing'] })] })!;
    expect(config.rules).toEqual([]);
  });

  test('rules for other platforms are ignored; absent platform means extension', () => {
    const config = parseRemoteConfig({
      rules: [],
      rules2: [
        rule({ key: 'ios-only', platform: 'ios' }),
        rule({ key: 'android-only', platform: 'android' }),
        rule({ key: 'ext', platform: 'Extension' }),
        rule({ key: 'implicit' }),
        rule({ key: 'broken', platform: 3 }),
      ],
    })!;
    expect(config.rules2.map((r) => r.key)).toEqual(['ext', 'implicit']);
    expect(config.rules2[0].platform).toBe('extension');
  });

  test('expiresAt ends a rule on its own; a malformed expiry drops it', () => {
    const config = parseRemoteConfig({
      rules: [],
      rules2: [
        rule({ key: 'fravaer', expiresAt: '2026-12-19T00:00:00Z' }),
        rule({ key: 'opgaver', expiresAt: 'next tuesday' }),
      ],
    })!;
    expect(config.rules2.map((r) => r.key)).toEqual(['fravaer']);
    expect(resolveOverride(config, 'fravaer', ctx).mode).toBe('native');
    expect(resolveOverride(config, 'fravaer', { ...ctx, now: Date.parse('2026-12-19T00:00:01Z') }).mode).toBe('enabled');
  });

  test('platform and expiresAt are rules2-only: ignored in the legacy arrays', () => {
    // 0.0.50 would ignore them there and apply the rule; we must not pretend otherwise.
    const config = parseRemoteConfig({ rules: [rule({ platform: 'ios', expiresAt: '2000-01-01T00:00:00Z' })] })!;
    expect(config.rules[0].platform).toBeNull();
    expect(config.rules[0].expiresAt).toBeNull();
  });
});

describe('rule ids and rev', () => {
  test('are kept when well-formed and dropped (not the rule) otherwise', () => {
    const config = parseRemoteConfig({
      rev: '2026-12-18T10:00:00.123+00:00',
      rules: [rule({ id: 'a1b2-c3' }), rule({ key: 'lektier', id: 'x y<script>' }), rule({ key: 'karakterer', id: 12 })],
    })!;
    expect(config.rev).toBe('2026-12-18T10:00:00.123+00:00');
    expect(config.rules.map((r) => r.id)).toEqual(['a1b2-c3', null, '12']);
    expect(parseRemoteConfig({ rules: [], rev: 'bad rev with spaces' })!.rev).toBeNull();
  });
});

describe('serialized cache round-trip', () => {
  test('parse(serialize(parse(x))) == parse(x) for every array and field', () => {
    const payload = {
      rev: '42',
      rules: [rule({ id: 1 }), rule({ key: 'contract:fravaer', mode: 'lenient' })],
      scopedRules: [rule({ key: 'karakterer', schoolIds: [94] })],
      rules2: [rule({ key: 'lektier', requires: ['expires'], expiresAt: '2027-01-01T00:00:00Z', platform: 'extension' })],
    };
    const once = parseRemoteConfig(payload)!;
    const twice = parseRemoteConfig(JSON.parse(JSON.stringify(once)))!;
    expect(twice).toEqual(once);
    const cache: RemoteConfigCache = { config: once, fetchedAt: 5, checkedAt: 6 };
    expect(parseCache(JSON.stringify(cache))).toEqual(cache);
  });
});

describe('old-client simulation (0.0.50 parser from v0.0.50)', () => {
  const legacy = [rule({ key: 'opgaver', id: 'r1' })];
  const legacyScoped = [rule({ key: 'karakterer', schoolIds: [94] })];
  const newStuff = {
    rules: [...legacy, rule({ key: 'contract:fravaer', mode: 'lenient' })],
    scopedRules: [...legacyScoped, rule({ key: 'contract:fravaer:fravaer_records_partial', mode: 'lenient', schoolIds: [94] })],
    rules2: [
      rule({ key: 'fravaer', requires: ['platform'], platform: 'extension' }),
      rule({ key: '*', platform: 'ios' }),
      rule({ key: 'layout', requires: ['lectio-versions'], lectioVersions: ['24.096'] }),
      rule({ key: 'contract:fravaer', mode: 'lenient' }),
    ],
    rev: '99',
  };

  test('a payload with lenient and rules2 entries yields no new rules for 0.0.50', () => {
    const before = v050.parseRemoteConfig({ rules: legacy, scopedRules: legacyScoped })!;
    const after = v050.parseRemoteConfig(newStuff)!;
    expect(after.rules).toEqual(before.rules);
    expect(after.rules.every((r) => r.mode === 'native' || r.mode === 'enabled')).toBe(true);
    const old = { version: '0.0.50', browser: 'chrome', schoolId: '94' };
    for (const key of ['fravaer', 'layout', 'lektier', 'contract:fravaer', 'beskeder']) {
      expect(v050.resolveOverride(after, key, old)).toEqual(v050.resolveOverride(before, key, old));
    }
  });

  test('a cache written by this client reads back no wider in 0.0.50', () => {
    const cache = { config: parseRemoteConfig(newStuff)!, fetchedAt: 1, checkedAt: 1 };
    const oldView = v050.parseCache(JSON.stringify(cache))!;
    expect(oldView.config.rules.map((r) => r.key).sort()).toEqual(['karakterer', 'opgaver']);
    expect(oldView.config.rules.find((r) => r.key === 'karakterer')?.schoolIds).toEqual(['94']);
  });

  test('the vendored copy is byte-identical to the v0.0.50 tag (when git has it)', () => {
    let shipped: string;
    try {
      shipped = execFileSync('git', ['show', 'v0.0.50:lib/remote-config.ts'], {
        cwd: join(import.meta.dir, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return; // Shallow CI clone without tags: the vendored copy stands alone.
    }
    const vendored = readFileSync(join(import.meta.dir, '__compat__', 'remote-config-v0.0.50.ts'), 'utf8');
    expect(vendored.split('\n').slice(3).join('\n')).toBe(shipped);
  });
});

describe('F9: only PGRST202 means "missing"', () => {
  const now = 1_000_000;
  const prev: RemoteConfigCache = {
    config: parseRemoteConfig({ rules: [rule({ key: 'fravaer' })] })!, fetchedAt: now - 60_000, checkedAt: now - 60_000,
  };
  const respond = (status: number, body: string) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  test('a non-PGRST202 404 keeps the previous config (and its kills)', async () => {
    const result = await fetchRemoteConfig('https://x', 'k', respond(404, 'Not Found'));
    const next = applyFetchResult(prev, result, now);
    expect(next.config).toEqual(prev.config);
    expect(next.fetchedAt).toBe(prev.fetchedAt);
    expect(resolveOverride(next.config, 'fravaer', ctx).mode).toBe('native');
  });

  test('a PGRST202 404 clears it', async () => {
    const result = await fetchRemoteConfig('https://x', 'k', respond(404, '{"code":"PGRST202"}'));
    expect(applyFetchResult(prev, result, now).config).toEqual(EMPTY_REMOTE_CONFIG);
  });
});

describe('monotonic mirror', () => {
  const cfg = (key: string) => parseRemoteConfig({ rules: [rule({ key })] })!;
  const now = Date.parse('2026-12-18T12:00:00Z');

  test('an older reply never overwrites a newer mirror', () => {
    const storage = memoryStorage();
    expect(writeRemoteConfigMirror({ config: cfg('new'), fetchedAt: now - 1000, checkedAt: now - 1000 }, storage, now)).toBe(true);
    expect(writeRemoteConfigMirror({ config: cfg('old'), fetchedAt: now - 5000, checkedAt: now }, storage, now)).toBe(false);
    expect(readRemoteConfigMirror(now, storage)?.rules[0].key).toBe('new');
  });

  test('same fetchedAt: only a later or equal checkedAt replaces', () => {
    const storage = memoryStorage();
    writeRemoteConfigMirror({ config: cfg('a'), fetchedAt: now - 9000, checkedAt: now - 1000 }, storage, now);
    expect(writeRemoteConfigMirror({ config: cfg('a'), fetchedAt: now - 9000, checkedAt: now - 2000 }, storage, now)).toBe(false);
    expect(writeRemoteConfigMirror({ config: cfg('a'), fetchedAt: now - 9000, checkedAt: now }, storage, now)).toBe(true);
  });

  test('a newer config replaces, a corrupt or future-dated mirror is overwritten', () => {
    const storage = memoryStorage({ [REMOTE_CONFIG_STORAGE_KEY]: '{broken' });
    expect(writeRemoteConfigMirror({ config: cfg('a'), fetchedAt: now - 9000, checkedAt: now - 9000 }, storage, now)).toBe(true);
    expect(writeRemoteConfigMirror({ config: cfg('b'), fetchedAt: now, checkedAt: now }, storage, now)).toBe(true);
    const future = { config: cfg('future'), fetchedAt: now + 7 * 86_400_000, checkedAt: now + 7 * 86_400_000 };
    storage.setItem(REMOTE_CONFIG_STORAGE_KEY, JSON.stringify(future));
    expect(writeRemoteConfigMirror({ config: cfg('c'), fetchedAt: now, checkedAt: now }, storage, now)).toBe(true);
    expect(readRemoteConfigMirror(now, storage)?.rules[0].key).toBe('c');
  });

  test('shouldReplaceCache is a total order on (fetchedAt, checkedAt)', () => {
    const c = (f: number, k: number) => ({ config: EMPTY_REMOTE_CONFIG, fetchedAt: f, checkedAt: k });
    expect(shouldReplaceCache(null, c(1, 1), 10)).toBe(true);
    expect(shouldReplaceCache(c(2, 2), c(1, 9), 10)).toBe(false);
    expect(shouldReplaceCache(c(1, 1), c(2, 2), 10)).toBe(true);
    expect(shouldReplaceCache(c(1, 5), c(1, 5), 10)).toBe(true);
  });
});

describe('telemetry helpers', () => {
  const now = 10 * 86_400_000;
  test('configAgeBucket', () => {
    const at = (age: number) => ({ config: EMPTY_REMOTE_CONFIG, fetchedAt: now - age, checkedAt: now });
    expect(configAgeBucket(null, now)).toBe('none');
    expect(configAgeBucket({ config: EMPTY_REMOTE_CONFIG, fetchedAt: 0, checkedAt: now }, now)).toBe('none');
    expect(configAgeBucket(at(60_000), now)).toBe('<10m');
    expect(configAgeBucket(at(30 * 60_000), now)).toBe('<1h');
    expect(configAgeBucket(at(5 * 3_600_000), now)).toBe('<1d');
    expect(configAgeBucket(at(2 * 86_400_000), now)).toBe('stale');
  });
  test('remoteConfigTelemetry reads rev and age from the mirror', () => {
    const storage = memoryStorage();
    expect(remoteConfigTelemetry(now, storage)).toEqual({ rcRev: null, rcAgeBucket: 'none' });
    writeRemoteConfigMirror({ config: parseRemoteConfig({ rules: [], rev: 'r-17' })!, fetchedAt: now - 1000, checkedAt: now }, storage, now);
    expect(remoteConfigTelemetry(now, storage)).toEqual({ rcRev: 'r-17', rcAgeBucket: '<10m' });
  });
});

describe('F10: layout stamp from hide-flash', () => {
  const native: RemoteOverride = { mode: 'native', message: 'Hej', matchedKey: 'layout', ruleId: '3' };
  const enabled: RemoteOverride = { mode: 'enabled', message: null, matchedKey: null, ruleId: null };
  test('content follows the stamp even when the mirror changed in between', () => {
    expect(resolveLayoutOverride('on', () => native).mode).toBe('enabled');
    expect(resolveLayoutOverride('native', () => enabled).mode).toBe('native');
    expect(resolveLayoutOverride('native', () => native)).toEqual(native);
  });
  test('without a stamp the mirror decides', () => {
    expect(resolveLayoutOverride(undefined, () => native)).toEqual(native);
    expect(resolveLayoutOverride(undefined, () => enabled)).toEqual(enabled);
    expect(resolveLayoutOverride('garbage', () => enabled)).toEqual(enabled);
  });
});

describe('F8: refreshRemoteConfigMirror', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { browser: g.browser, localStorage: g.localStorage };
  afterEach(() => {
    g.browser = saved.browser;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: saved.localStorage });
  });

  test('one message per page view even when hide-flash and content both ask; writes the mirror', async () => {
    const storage = memoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
    let calls = 0;
    const cache: RemoteConfigCache = {
      config: parseRemoteConfig({ rules: [rule({ key: 'layout' })], rev: '5' })!, fetchedAt: Date.now(), checkedAt: Date.now(),
    };
    g.browser = { runtime: { sendMessage: async () => { calls++; await Promise.resolve(); return cache; } } };
    const [a, b] = await Promise.all([refreshRemoteConfigMirror(), refreshRemoteConfigMirror()]);
    expect(calls).toBe(1);
    expect(a).toEqual(cache.config);
    expect(b).toEqual(cache.config);
    expect(parseCache(storage.getItem(REMOTE_CONFIG_STORAGE_KEY))).toEqual(cache);
    // The slot is released afterwards: a later page view asks again.
    await refreshRemoteConfigMirror();
    expect(calls).toBe(2);
  });

  test('a missing runtime resolves to null and does not wedge later refreshes', async () => {
    g.browser = undefined;
    expect(await refreshRemoteConfigMirror()).toBeNull();
    let calls = 0;
    g.browser = { runtime: { sendMessage: async () => { calls++; return null; } } };
    expect(await refreshRemoteConfigMirror()).toBeNull();
    expect(calls).toBe(1);
  });
});
