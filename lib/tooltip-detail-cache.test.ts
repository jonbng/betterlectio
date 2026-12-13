import { describe, expect, test } from 'bun:test';
import { createDetailCache, tooltipDetailKey } from './tooltip-detail-cache';

describe('createDetailCache', () => {
  test('second hover is served from cache: one load only', async () => {
    const cache = createDetailCache<string>({ ttlMs: 1000, now: () => 0 });
    let calls = 0;
    const loader = async () => { calls++; return 'detail'; };
    expect(await cache.load('k', loader)).toBe('detail');
    expect(await cache.load('k', loader)).toBe('detail');
    expect(cache.get('k')).toBe('detail');
    expect(calls).toBe(1);
  });

  test('concurrent loads share one promise', async () => {
    const cache = createDetailCache<number>();
    let calls = 0;
    let release!: (v: number) => void;
    const loader = () => { calls++; return new Promise<number>((r) => { release = r; }); };
    const a = cache.load('k', loader);
    const b = cache.load('k', loader);
    release(7);
    expect(await a).toBe(7);
    expect(await b).toBe(7);
    expect(calls).toBe(1);
  });

  test('entries expire after the TTL', async () => {
    let t = 0;
    const cache = createDetailCache<string>({ ttlMs: 100, now: () => t });
    await cache.load('k', async () => 'old');
    t = 101;
    expect(cache.get('k')).toBeUndefined();
    expect(await cache.load('k', async () => 'new')).toBe('new');
  });

  test('failures (aborts, session expiry) are not cached', async () => {
    const cache = createDetailCache<string>();
    await expect(cache.load('k', async () => { throw new Error('AbortError'); })).rejects.toThrow();
    expect(cache.get('k')).toBeUndefined();
    expect(await cache.load('k', async () => 'ok')).toBe('ok');
  });

  test('LRU cap evicts the least recently used entry', () => {
    const cache = createDetailCache<number>({ maxEntries: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // a is now most recent
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
  });
});

describe('tooltipDetailKey', () => {
  test('same activity from different pages shares a key', () => {
    const a = tooltipDetailKey('/lectio/94/aktivitet/aktivitetforside2.aspx?absid=123&prevurl=SkemaNy.aspx&elevid=1');
    const b = tooltipDetailKey('https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=123&prevurl=forside.aspx');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  test('school and activity both separate keys', () => {
    const base = '/aktivitet/aktivitetforside2.aspx?absid=';
    expect(tooltipDetailKey(`/lectio/94${base}1`)).not.toBe(tooltipDetailKey(`/lectio/95${base}1`));
    expect(tooltipDetailKey(`/lectio/94${base}1`)).not.toBe(tooltipDetailKey(`/lectio/94${base}2`));
  });

  test('no school in the path: no key (never cached across schools)', () => {
    expect(tooltipDetailKey('/aktivitetforside2.aspx?absid=1')).toBeNull();
  });
});
