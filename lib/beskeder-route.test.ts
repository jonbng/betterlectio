import { describe, expect, test } from 'bun:test';
import {
  NATIVE_FLOW_IDLE_MS,
  NATIVE_FLOW_KEY,
  armNativeFlow,
  continueNativeFlow,
  leaveNativeFlow,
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

describe('bl-native-once (native flow)', () => {
  function store() {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  }
  const T0 = 1_000_000;
  test("every postback answer stays native (it loads at the page's form action)", () => {
    const s = store();
    armNativeFlow(`${B}?type=nybesked&sendids=T1`, s, T0);
    // The armed GET, canonical URL compare.
    expect(continueNativeFlow(`${B}?sendids=T1&type=nybesked`, `${B}?mappeid=-70`, s, T0 + 1000)).toBe(true);
    // Add recipient: a postback to the form action.
    leaveNativeFlow(true, s, T0 + 2000);
    expect(continueNativeFlow(`${B}?mappeid=-70`, `${B}?mappeid=-70`, s, T0 + 3000)).toBe(true);
    leaveNativeFlow(true, s, T0 + 4000);
    expect(continueNativeFlow(`${B}?mappeid=-70`, `${B}?mappeid=-70`, s, T0 + 5000)).toBe(true);
  });
  test('leaving through a plain GET ends the flow, even to the form action URL', () => {
    const s = store();
    armNativeFlow(`${B}?type=visbesked&id=5`, s, T0);
    expect(continueNativeFlow(`${B}?type=visbesked&id=5`, `${B}?mappeid=-70`, s, T0 + 1000)).toBe(true);
    leaveNativeFlow(false, s, T0 + 2000);
    expect(s.data.has(NATIVE_FLOW_KEY)).toBe(false);
    expect(continueNativeFlow(`${B}?mappeid=-70`, null, s, T0 + 3000)).toBe(false);
  });
  test('a load at another URL ends the flow', () => {
    const s = store();
    armNativeFlow(`${B}?type=visbesked&id=5`, s, T0);
    expect(continueNativeFlow(`${B}?mappeid=-80`, null, s, T0 + 1000)).toBe(false);
    expect(s.data.has(NATIVE_FLOW_KEY)).toBe(false);
    expect(continueNativeFlow(`${B}?type=visbesked&id=5`, null, s, T0 + 2000)).toBe(false);
  });
  test('ends after the idle window; every step restarts it', () => {
    const s = store();
    armNativeFlow(B, s, T0);
    expect(continueNativeFlow(B, B, s, T0 + NATIVE_FLOW_IDLE_MS - 1)).toBe(true);
    leaveNativeFlow(true, s, T0 + 2 * NATIVE_FLOW_IDLE_MS - 2);
    expect(continueNativeFlow(B, B, s, T0 + 3 * NATIVE_FLOW_IDLE_MS - 3)).toBe(true);
    expect(continueNativeFlow(B, B, s, T0 + 5 * NATIVE_FLOW_IDLE_MS)).toBe(false);
    expect(s.data.has(NATIVE_FLOW_KEY)).toBe(false);
  });
  test('nothing armed, garbage, old format or no storage: not native', () => {
    const s = store();
    expect(continueNativeFlow(B, null, s)).toBe(false);
    s.data.set(NATIVE_FLOW_KEY, '{not json');
    expect(continueNativeFlow(B, null, s)).toBe(false);
    s.data.set(NATIVE_FLOW_KEY, JSON.stringify({ url: B, at: Date.now() }));
    expect(continueNativeFlow(B, null, s)).toBe(false);
    expect(continueNativeFlow(B, null, null)).toBe(false);
    leaveNativeFlow(true, s);
    expect(s.data.has(NATIVE_FLOW_KEY)).toBe(false);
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
