import { describe, expect, test } from 'bun:test';
import {
  NATIVE_ONCE_KEY,
  armNativeOnce,
  consumeNativeOnce,
  landingFolder,
  routeFromUrl,
  routeUrl,
  sameRoute,
  type BeskederRoute,
} from './beskeder-route';
import { readBeskederKills } from './beskeder-killswitch';

const O = 'https://www.lectio.dk';
const B = `${O}/lectio/94/beskeder2.aspx`;

describe('canonical URL ↔ state', () => {
  const cases: Array<[string, BeskederRoute]> = [
    [B, { view: 'list', folderId: null }],
    [`${B}?mappeid=-70`, { view: 'list', folderId: '-70' }],
    [`${B}?mappeid=13371234`, { view: 'list', folderId: '13371234' }],
    [`${B}?type=visbesked&id=6543210`, { view: 'thread', threadId: '6543210' }],
    [`${B}?type=nybesked`, { view: 'compose', sendIds: null }],
    [`${B}?type=nybesked&sendids=T123`, { view: 'compose', sendIds: 'T123' }],
  ];
  for (const [url, route] of cases) {
    test(url.replace(O, ''), () => {
      expect(routeFromUrl(url)).toEqual(route);
      expect(routeUrl(O, '94', route)).toBe(url);
    });
  }
  test('unknown and malformed queries are "other"', () => {
    expect(routeFromUrl(`${B}?type=liste`).view).toBe('other');
    expect(routeFromUrl(`${B}?type=visbesked&id=<x>`).view).toBe('other');
    expect(routeFromUrl(`${B}?foo=1`).view).toBe('other');
    expect(routeFromUrl(`${B}?type=nybesked&sendids=<script>`)).toEqual({ view: 'compose', sendIds: null });
  });
  test('sameRoute', () => {
    expect(sameRoute({ view: 'list', folderId: '-70' }, { view: 'list', folderId: '-70' })).toBe(true);
    expect(sameRoute({ view: 'list', folderId: '-70' }, { view: 'list', folderId: '-80' })).toBe(false);
    expect(sameRoute({ view: 'thread', threadId: '1' }, { view: 'compose', sendIds: null })).toBe(false);
  });
  test('auto-redirect only for the bare landing URL', () => {
    expect(landingFolder({ view: 'list', folderId: null }, true)).toBe('-70');
    expect(landingFolder({ view: 'list', folderId: null }, false)).toBeNull();
    expect(landingFolder({ view: 'list', folderId: '-80' }, true)).toBeNull();
    expect(landingFolder({ view: 'thread', threadId: '1' }, true)).toBeNull();
  });
});

describe('bl-native-once', () => {
  function store() {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  }
  test('counts once, for the same canonical URL only', () => {
    const s = store();
    armNativeOnce(`${B}?type=visbesked&id=5`, s);
    expect(consumeNativeOnce(`${B}?id=5&type=visbesked`, s)).toBe(true);
    expect(consumeNativeOnce(`${B}?id=5&type=visbesked`, s)).toBe(false);
    armNativeOnce(`${B}?type=visbesked&id=5`, s);
    expect(consumeNativeOnce(`${B}?mappeid=-70`, s)).toBe(false);
    expect(s.data.has(NATIVE_ONCE_KEY)).toBe(false);
  });
  test('expires after two minutes', () => {
    const s = store();
    armNativeOnce(B, s);
    expect(consumeNativeOnce(B, s, Date.now() + 121_000)).toBe(false);
  });
});

describe('kill-switch action keys', () => {
  test('reads every key and survives a throwing checker', () => {
    const kills = readBeskederKills((key) => {
      if (key === 'beskeder-edit') throw new Error('x');
      return key === 'beskeder-send';
    });
    expect(kills['beskeder-send']).toBe(true);
    expect(kills['beskeder-edit']).toBe(false);
    expect(kills['beskeder-spa']).toBe(false);
  });
});
