import { describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomDOMParser, parseHTML } from 'linkedom';
import { OFFLINE_OWNER_KEY, OFFLINE_RETENTION_MS } from '@/lib/offline-copy/policy';
import {
  captureRenderedSnapshot,
  looksLikeLoginMarkup,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_TTL_MS,
  SnapshotCache,
  buildInertSnapshot,
  snapshotId,
  type PageSnapshot,
  type SnapshotStore,
} from './snapshot-cache';

function snap(id: string, savedAt: number, html = '<div>x</div>'): PageSnapshot {
  return { id, studentId: id.split('|')[0], html, bodyClasses: ['il-lektier-page-active'], title: 't', savedAt };
}

function memoryStore(): SnapshotStore & { rows: Map<string, PageSnapshot> } {
  const rows = new Map<string, PageSnapshot>();
  return {
    rows,
    async get(id) { return rows.get(id) ?? null; },
    async put(s) { rows.set(s.id, s); },
    async clear() { rows.clear(); },
  };
}

describe('SnapshotCache', () => {
  test('ids are per student', () => {
    expect(snapshotId('111', '/lectio/94/grade_report.aspx')).not.toBe(snapshotId('222', '/lectio/94/grade_report.aspx'));
  });

  test('memory hit within TTL, miss after', () => {
    let now = 1000;
    const cache = new SnapshotCache(null, () => now);
    cache.put(snap('111|a', now));
    expect(cache.peek('111|a')?.html).toBe('<div>x</div>');
    now += SNAPSHOT_TTL_MS + 1;
    expect(cache.peek('111|a')).toBeNull();
  });

  test('falls back to the persistent store and ignores expired rows', async () => {
    let now = 10_000_000;
    const store = memoryStore();
    store.rows.set('111|a', snap('111|a', now - 1000));
    store.rows.set('111|b', snap('111|b', now - SNAPSHOT_TTL_MS - 1));
    const cache = new SnapshotCache(store, () => now);
    expect((await cache.get('111|a'))?.id).toBe('111|a');
    expect(cache.peek('111|a')?.id).toBe('111|a'); // promoted to memory
    expect(await cache.get('111|b')).toBeNull();
  });

  test('never stores oversized or empty snapshots', () => {
    const cache = new SnapshotCache(null, () => 1);
    cache.put(snap('111|big', 1, 'x'.repeat(SNAPSHOT_MAX_BYTES + 1)));
    cache.put(snap('111|empty', 1, ''));
    expect(cache.peek('111|big')).toBeNull();
    expect(cache.peek('111|empty')).toBeNull();
  });

  test('a failing persistent store degrades to memory', async () => {
    const broken: SnapshotStore = {
      get: async () => { throw new Error('idb gone'); },
      put: async () => { throw new Error('idb gone'); },
      clear: async () => { throw new Error('idb gone'); },
    };
    const cache = new SnapshotCache(broken, () => 5);
    cache.put(snap('111|a', 5));
    expect((await cache.get('111|a'))?.id).toBe('111|a');
    expect(await cache.get('111|zzz')).toBeNull();
    cache.clear();
    expect(cache.peek('111|a')).toBeNull();
  });
});

describe('last good copy (offline)', () => {
  test('stale for SWR but still usable as a labelled last good copy', async () => {
    const now = 50_000_000_000;
    const store = memoryStore();
    store.rows.set('111|a', snap('111|a', now - 2 * 24 * 3600_000));
    const cache = new SnapshotCache(store, () => now);
    expect(await cache.get('111|a')).toBeNull();
    expect((await cache.getLastGood('111|a'))?.id).toBe('111|a');
  });

  test('older than the retention window or from the future is never shown', async () => {
    const now = 50_000_000_000;
    const store = memoryStore();
    store.rows.set('111|old', snap('111|old', now - OFFLINE_RETENTION_MS - 1));
    store.rows.set('111|future', snap('111|future', now + 60_000));
    const cache = new SnapshotCache(store, () => now);
    expect(await cache.getLastGood('111|old')).toBeNull();
    expect(await cache.getLastGood('111|future')).toBeNull();
  });

  test('never stores a login page', () => {
    const store = memoryStore();
    const cache = new SnapshotCache(store, () => 1);
    cache.put(snap('111|login', 1, '<form action="/lectio/94/login.aspx"><input type="password"></form>'));
    expect(store.rows.size).toBe(0);
    expect(looksLikeLoginMarkup('<input name="m$Content$username">')).toBe(true);
    expect(looksLikeLoginMarkup('<div>Lektier</div>')).toBe(false);
  });

  test('stores parsed schedule weeks without html, persistent only', () => {
    const store = memoryStore();
    const cache = new SnapshotCache(store, () => 1);
    cache.put({
      ...snap('111|skema', 1, ''),
      kind: 'schedule',
      schedule: { week: '2026-W50', days: ['2026-12-07'], lessons: [] },
    });
    expect(store.rows.get('111|skema')?.kind).toBe('schedule');
    cache.put({ ...snap('111|skema2', 1, ''), kind: 'schedule', schedule: { week: 'x', days: [], lessons: [] } });
    expect(store.rows.has('111|skema2')).toBe(false);
  });

  test('another student wipes the store before saving', async () => {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    const store = memoryStore();
    const cache = new SnapshotCache(store, () => 1);
    cache.claimOwner('94:111', storage);
    cache.put(snap('111|a', 1));
    cache.claimOwner('94:111', storage);
    await Promise.resolve();
    expect(store.rows.size).toBe(1);
    cache.claimOwner('94:222', storage);
    await Promise.resolve();
    expect(store.rows.size).toBe(0);
    expect(cache.peek('111|a')).toBeNull();
    expect(values.get(OFFLINE_OWNER_KEY)).toBe('94:222');
  });
});

describe('captureRenderedSnapshot', () => {
  const { document } = parseHTML('<html><body><div id="il-lectio-content"><div id="il-original-content">native</div></div></body></html>');
  const container = document.getElementById('il-lectio-content')!;
  const wrapper = document.getElementById('il-original-content')!;
  const opts = (extra = {}) => ({
    container: container as unknown as Element,
    wrapper: wrapper as unknown as Element,
    id: '111|/lectio/94/opgaverelev.aspx',
    studentId: '111',
    bodyClasses: ['il-dashboard-active', 'il-opgaver-page-active'],
    title: 'Opgaver',
    now: 7,
    ...extra,
  });

  test('captures our redesign, not the native wrapper or overlays', () => {
    container.insertAdjacentHTML('beforeend', '<div id="il-opgaver">Opgaver</div><div id="bl-offline-copy">old</div>');
    const result = captureRenderedSnapshot(opts());
    expect(result?.html).toBe('<div id="il-opgaver">Opgaver</div>');
    expect(result?.bodyClasses).toEqual(['il-opgaver-page-active']);
    expect(result?.kind).toBe('rendered');
  });

  test('never snapshots a page from another school year (Lectio session state)', () => {
    const { document: other } = parseHTML(`<html><body><form id="aspnetForm"><div class="ls-master-header">
      <select name="s$m$ChooseTerm$term" id="s_m_ChooseTerm_term"><option value="2026">2026/27</option><option selected="selected" value="2025">2025/26</option></select>
      </div></form><div id="il-lectio-content"><div id="il-original-content">native</div><div id="il-karakterer-page">Karakterer</div></div></body></html>`);
    const dec2026 = new Date(2026, 11, 12).getTime();
    const base = {
      container: other.getElementById('il-lectio-content') as unknown as Element,
      wrapper: other.getElementById('il-original-content') as unknown as Element,
      id: '111|/lectio/94/grades/grade_report.aspx', studentId: '111', bodyClasses: [], title: 'Karakterer', now: dec2026,
    };
    expect(captureRenderedSnapshot(base)).toBeNull();
    other.querySelector('option[value="2025"]')!.removeAttribute('selected');
    other.querySelector('option[value="2026"]')!.setAttribute('selected', 'selected');
    expect(captureRenderedSnapshot(base)?.html).toBe('<div id="il-karakterer-page">Karakterer</div>');
  });

  test('skips loading states', () => {
    container.insertAdjacentHTML('beforeend', '<div aria-busy="true">…</div>');
    expect(captureRenderedSnapshot(opts())).toBeNull();
  });
});

describe('buildInertSnapshot', () => {
  (globalThis as { DOMParser?: unknown }).DOMParser = LinkedomDOMParser;
  const { document } = parseHTML('<html><body></body></html>');

  function render(html: string) {
    const host = document.createElement('div');
    host.appendChild(buildInertSnapshot(html, document as unknown as Document));
    return host;
  }

  test('strips scripts, handlers, forms and script URLs', () => {
    const host = render(`
      <div id="il-lektier-page" class="p-4" onclick="steal()">
        <script>steal()</script>
        <a href="javascript:steal()">bad</a>
        <a href="/lectio/94/x.aspx" onmouseover="steal()">ok</a>
        <img src="data:text/html,x" onerror="steal()">
        <form action="/post"><input value="typed" class="inp"><button>Gem</button></form>
        <iframe src="/x"></iframe>
      </div>`);
    const html = host.innerHTML;
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onmouseover');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<iframe');
    expect(html).toContain('/lectio/94/x.aspx');
    expect(html).toContain('Gem');
  });

  test('moves ids aside so the real page can coexist', () => {
    const host = render('<div id="il-lektier-page"><span id="inner">a</span></div>');
    expect(host.querySelector('#il-lektier-page')).toBeNull();
    expect(host.querySelector('[data-bl-snapshot-id="il-lektier-page"]')).not.toBeNull();
    expect(host.querySelector('[data-bl-snapshot-id="inner"]')?.textContent).toBe('a');
  });
});
