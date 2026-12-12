import { describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomDOMParser, parseHTML } from 'linkedom';
import {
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
