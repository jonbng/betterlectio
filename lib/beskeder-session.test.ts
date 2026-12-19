import { describe, expect, test } from 'bun:test';
import { DOMParser } from 'linkedom';
import { BeskederSession, BeskederSessionLostError, LIST_FRESH_MS, defaultSessionDeps, type SessionDeps } from './beskeder-session';
import { resetLectioQueue } from './lectio-fetch';
import { composeHtml, listHtml, threadHtml } from './beskeder-test-pages';
import type { FormEntries } from './beskeder-form';

const O = 'https://www.lectio.dk';
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html') as unknown as Document;

function harness() {
  let now = 1_000_000;
  const gets: string[] = [];
  const posts: Array<{ action: string; fields: FormEntries }> = [];
  const pages = new Map<string, string>();
  let login = false;
  const deps: SessionDeps = {
    async get(url) {
      gets.push(url.replace(O, ''));
      if (login) return { status: 200, url: `${O}/lectio/94/login.aspx`, html: '<form action="login.aspx"></form>' };
      const q = new URL(url).search;
      const html = pages.get(q) ?? (q.includes('visbesked') ? threadHtml() : q.includes('nybesked') ? composeHtml() : listHtml());
      return { status: 200, url, html };
    },
    async post(action, fields) {
      posts.push({ action: action.replace(O, ''), fields });
      const target = fields.find(([k]) => k === '__EVENTTARGET')?.[1] ?? '';
      if (target === '__Page') return parse(threadHtml());
      return parse(listHtml());
    },
    parse,
    now: () => now,
    deadlineMs: 0,
  };
  return {
    session: new BeskederSession('94', O, deps),
    gets,
    posts,
    pages,
    tick: (ms: number) => { now += ms; },
    setLogin: (v: boolean) => { login = v; },
  };
}

describe('BeskederSession', () => {
  test('getList caches per folder and revalidates in the background when stale', async () => {
    const h = harness();
    const first = await h.session.getList('-70');
    expect(first.kind).toBe('list');
    expect(h.gets).toEqual(['/lectio/94/beskeder2.aspx?mappeid=-70']);
    await h.session.getList('-70');
    expect(h.gets).toHaveLength(1);
    let updates = 0;
    h.session.subscribe(() => { updates += 1; });
    h.tick(LIST_FRESH_MS + 1);
    const stale = await h.session.getList('-70');
    expect(stale).toBe(first); // shown at once
    await new Promise((r) => setTimeout(r, 0));
    expect(h.gets).toHaveLength(2);
    expect(updates).toBe(1);
  });

  test('concurrent getList calls share one request', async () => {
    const h = harness();
    await Promise.all([h.session.getList('-80'), h.session.getList('-80')]);
    expect(h.gets).toEqual(['/lectio/94/beskeder2.aspx?mappeid=-80']);
  });

  test('getThread from a list row is the read-only open postback; a second open uses a GET', async () => {
    const h = harness();
    const list = await h.session.getList('-70');
    const thread = await h.session.getThread('1001', { fromList: list });
    expect(thread.kind).toBe('thread');
    expect(thread.url).toBe(`${O}/lectio/94/beskeder2.aspx?type=visbesked&id=1001`);
    expect(h.posts).toHaveLength(1);
    const fields = Object.fromEntries(h.posts[0].fields);
    expect(fields.__EVENTTARGET).toBe('__Page');
    expect(fields.__EVENTARGUMENT).toBe('$LB2$_MC_$_1001');
    expect(fields.__VIEWSTATEX).toBe('vsl');
    // The list doc was used for a navigation postback: the next open is a GET.
    await h.session.getThread('1002', { fromList: list });
    expect(h.posts).toHaveLength(1);
    expect(h.gets.at(-1)).toBe('/lectio/94/beskeder2.aspx?type=visbesked&id=1002');
  });

  test('a deep-linked thread is a GET and is cached', async () => {
    const h = harness();
    await h.session.getThread('55');
    await h.session.getThread('55');
    expect(h.gets).toEqual(['/lectio/94/beskeder2.aspx?type=visbesked&id=55']);
    expect(h.posts).toHaveLength(0);
  });

  test('openCompose is always a fresh GET (with sendids)', async () => {
    const h = harness();
    await h.session.openCompose();
    await h.session.openCompose('T42');
    await h.session.openCompose();
    expect(h.gets).toEqual([
      '/lectio/94/beskeder2.aspx?type=nybesked',
      '/lectio/94/beskeder2.aspx?type=nybesked&sendids=T42',
      '/lectio/94/beskeder2.aspx?type=nybesked',
    ]);
    expect(h.posts).toHaveLength(0);
  });

  test('act posts the full form to the resolved action; the answer replaces the list cache', async () => {
    const h = harness();
    const list = await h.session.getList('-70');
    const answer = await h.session.act(list, 's$m$Content$Content$SPSearchBtn', '', { 's$m$Content$Content$SPSearchText$tb': 'srp' });
    expect(h.posts[0].action).toBe('/lectio/94/beskeder2.aspx');
    const fields = Object.fromEntries(h.posts[0].fields);
    expect(fields['s$m$Content$Content$SPSearchText$tb']).toBe('srp');
    expect(h.session.peekList('-70')).toBe(answer);
  });

  test('a login answer is a lost session', async () => {
    const h = harness();
    h.setLogin(true);
    await expect(h.session.getList('-70')).rejects.toBeInstanceOf(BeskederSessionLostError);
  });
});

describe('defaultSessionDeps', () => {
  test('a background list poll never gets the queue\'s cached copy', async () => {
    let fetches = 0;
    resetLectioQueue({
      fetch: async () => {
        fetches += 1;
        return new Response(`<html>poll ${fetches}</html>`, { status: 200, headers: { 'content-type': 'text/html' } });
      },
      pageSettled: () => Promise.resolve(),
      readCookie: () => '',
      baseUrl: () => `${O}/lectio/94/beskeder2.aspx`,
      maxRequestMs: 0,
    });
    try {
      const deps = defaultSessionDeps();
      const url = `${O}/lectio/94/beskeder2.aspx?mappeid=-70`;
      const first = await deps.get(url, 'background');
      const second = await deps.get(url, 'background');
      expect(first.html).toBe('<html>poll 1</html>');
      expect(second.html).toBe('<html>poll 2</html>');
      expect(fetches).toBe(2);
    } finally {
      resetLectioQueue();
    }
  });
});
