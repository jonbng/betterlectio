import { describe, expect, test } from 'bun:test';
import {
  LectioBackgroundPausedError,
  LectioRequestQueue,
  isLoginHtml,
  lastAuthenticatedPageLoad,
  type LectioQueueDeps,
} from './lectio-fetch';

const BASE = 'https://www.lectio.dk/lectio/94/forside.aspx';

interface Pending {
  url: string;
  init: RequestInit;
  resolve: (r: Response) => void;
  reject: (e: unknown) => void;
}

function harness(overrides: Partial<LectioQueueDeps> = {}) {
  const pending: Pending[] = [];
  const log: string[] = [];
  let settle!: () => void;
  const settled = new Promise<void>((r) => (settle = r));
  let now = 1_700_000_000_000;
  const deps: LectioQueueDeps = {
    fetch: (url, init) =>
      new Promise<Response>((resolve, reject) => {
        log.push(`${init.method ?? 'GET'} ${new URL(url).pathname}${new URL(url).search}`);
        pending.push({ url, init, resolve, reject });
      }),
    now: () => now,
    pageSettled: () => settled,
    readCookie: () => '',
    baseUrl: () => BASE,
    maxRequestMs: 0,
    ...overrides,
  };
  const queue = new LectioRequestQueue(deps);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const html = (body = '<html>ok</html>', init: ResponseInit = {}) =>
    new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
  /** Resolve the oldest pending request. */
  const answer = async (resp: Response = html()) => {
    await tick();
    const p = pending.shift();
    if (!p) throw new Error('no pending request');
    p.resolve(resp);
    await tick();
    await tick();
  };
  return {
    queue,
    pending,
    log,
    settle,
    tick,
    html,
    answer,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('LectioRequestQueue', () => {
  test('strictly serial: one request in flight at a time', async () => {
    const h = harness();
    const results = [
      h.queue.fetch('/lectio/94/a.aspx'),
      h.queue.fetch('/lectio/94/b.aspx'),
      h.queue.fetch('/lectio/94/c.aspx', { method: 'POST', body: 'x=1' }),
    ];
    await h.tick();
    expect(h.pending.length).toBe(1);
    await h.answer();
    expect(h.pending.length).toBe(1);
    await h.answer();
    await h.answer();
    await Promise.all(results);
    expect(h.queue.stats.maxConcurrent).toBe(1);
    expect(h.log).toEqual(['GET /lectio/94/a.aspx', 'GET /lectio/94/b.aspx', 'POST /lectio/94/c.aspx']);
  });

  test('priority lanes: user before page before background; background waits for settle', async () => {
    const h = harness();
    const first = h.queue.fetch('/lectio/94/first.aspx', { lane: 'page' });
    const bg = h.queue.fetch('/lectio/94/bg.aspx', { lane: 'background' });
    const page = h.queue.fetch('/lectio/94/page.aspx', { lane: 'page' });
    const user = h.queue.fetch('/lectio/94/user.aspx', { lane: 'user' });
    await h.answer(); // first (already running)
    await h.answer(); // user jumps ahead
    await h.answer(); // page
    await h.tick();
    // Background must not start before the page's own load settled.
    expect(h.pending.length).toBe(0);
    h.settle();
    await h.tick();
    await h.answer();
    await Promise.all([first, bg, page, user]);
    expect(h.log).toEqual([
      'GET /lectio/94/first.aspx',
      'GET /lectio/94/user.aspx',
      'GET /lectio/94/page.aspx',
      'GET /lectio/94/bg.aspx',
    ]);
  });

  test('background requests never follow redirects', async () => {
    const h = harness();
    h.settle();
    const p = h.queue.fetch('/lectio/94/SkemaNy.aspx', { lane: 'background' });
    await h.tick();
    await h.tick();
    expect(h.pending[0].init.redirect).toBe('manual');
    await h.answer();
    await p;
    const q = h.queue.fetch('/lectio/94/x.aspx', { lane: 'user' });
    await h.tick();
    expect(h.pending[0].init.redirect).toBeUndefined();
    await h.answer();
    await q;
  });

  test('dedupes identical in-flight GETs and shares a short-TTL cache', async () => {
    const h = harness();
    h.settle();
    const a = h.queue.fetch('/lectio/94/SkemaNy.aspx?week=502026', { lane: 'background' });
    const b = h.queue.fetch('https://www.lectio.dk/lectio/94/SkemaNy.aspx?week=502026', { lane: 'background' });
    await h.answer(h.html('<html>week 50</html>'));
    const [ra, rb] = await Promise.all([a, b]);
    expect(await ra.text()).toBe('<html>week 50</html>');
    expect(await rb.text()).toBe('<html>week 50</html>');
    expect(h.log.length).toBe(1);
    expect(h.queue.stats.deduped).toBe(1);

    // Calendar sync 30 s later reuses the notification poll's fetch.
    h.advance(30_000);
    const c = await h.queue.fetch('/lectio/94/SkemaNy.aspx?week=502026', { lane: 'background' });
    expect(await c.text()).toBe('<html>week 50</html>');
    expect(h.log.length).toBe(1);
    expect(h.queue.stats.cacheHits).toBe(1);

    // Past the TTL it fetches again.
    h.advance(61_000);
    const d = h.queue.fetch('/lectio/94/SkemaNy.aspx?week=502026', { lane: 'background' });
    await h.answer();
    await d;
    expect(h.log.length).toBe(2);
  });

  test('a POST clears the shared cache', async () => {
    const h = harness();
    h.settle();
    const a = h.queue.fetch('/lectio/94/a.aspx', { lane: 'background' });
    await h.answer();
    await a;
    const post = h.queue.fetch('/lectio/94/a.aspx', { method: 'POST', body: 'x' });
    await h.answer();
    await post;
    const again = h.queue.fetch('/lectio/94/a.aspx', { lane: 'background' });
    await h.answer();
    await again;
    expect(h.log.length).toBe(3);
  });

  test('a login redirect pauses the background lane until resumed', async () => {
    const h = harness();
    h.settle();
    const bgQueued = h.queue.fetch('/lectio/94/bg1.aspx', { lane: 'background' });
    const bgQueued2 = h.queue.fetch('/lectio/94/bg2.aspx', { lane: 'background' });
    const bgQueued2Error = bgQueued2.catch((e) => e);
    const loginResp = h.html('<form action="login.aspx"></form>');
    Object.defineProperty(loginResp, 'url', { value: 'https://www.lectio.dk/lectio/94/login.aspx' });
    Object.defineProperty(loginResp, 'redirected', { value: true });
    await h.answer(loginResp);
    await bgQueued;
    expect(await bgQueued2Error).toBeInstanceOf(LectioBackgroundPausedError);
    expect(h.queue.backgroundPausedReason).toBe('login');
    await expect(h.queue.fetch('/lectio/94/bg3.aspx', { lane: 'background' })).rejects.toBeInstanceOf(
      LectioBackgroundPausedError,
    );
    await expect(h.queue.exclusive(async () => 1, { lane: 'background' })).rejects.toBeInstanceOf(
      LectioBackgroundPausedError,
    );
    // User-visible requests still work (their callers handle the login page).
    const user = h.queue.fetch('/lectio/94/user.aspx');
    await h.answer();
    await user;
    h.queue.resumeBackground();
    const bg4 = h.queue.fetch('/lectio/94/bg4.aspx', { lane: 'background' });
    await h.answer();
    await bg4;
    expect(h.log.filter((l) => l.includes('bg'))).toEqual(['GET /lectio/94/bg1.aspx', 'GET /lectio/94/bg4.aspx']);
  });

  test('an opaque (manual) redirect pauses background and is surfaced to the caller', async () => {
    const h = harness();
    h.settle();
    const redirect = new Response(null, { status: 200 });
    Object.defineProperty(redirect, 'type', { value: 'opaqueredirect' });
    Object.defineProperty(redirect, 'status', { value: 0 });
    const p = h.queue.fetch('/lectio/94/SkemaNy.aspx', { lane: 'background' });
    await h.answer(redirect);
    const resp = await p;
    expect(resp.type).toBe('opaqueredirect');
    expect(resp.status).toBe(0);
    expect(resp.ok).toBe(false);
    expect(h.queue.backgroundPausedReason).toBe('redirect');
  });

  test('login page HTML pauses background', async () => {
    const h = harness();
    const p = h.queue.fetch('/lectio/94/x.aspx', { lane: 'page' });
    await h.answer(h.html('<input name="m$Content$username">'));
    await p;
    expect(h.queue.backgroundPausedReason).toBe('login');
  });

  test('background refuses while the session may be stale', async () => {
    let cookie = '';
    const h = harness({ readCookie: () => cookie });
    cookie = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 41 * 60_000}`;
    await expect(h.queue.fetch('/lectio/94/a.aspx', { lane: 'background' })).rejects.toThrow('stale-session');
    // Explicit opt-out (keepalive ping) and foreground lanes are allowed.
    const ping = h.queue.fetch('/lectio/94/ping.aspx', { lane: 'background', requireFreshSession: false });
    const user = h.queue.fetch('/lectio/94/b.aspx');
    h.settle();
    await h.answer();
    await h.answer();
    await Promise.all([ping, user]);
  });

  test('exclusive tasks hold the slot', async () => {
    const h = harness();
    let release!: () => void;
    const order: string[] = [];
    const task = h.queue.exclusive(async () => {
      order.push('iframe-start');
      await new Promise<void>((r) => (release = r));
      order.push('iframe-end');
      return 'doc';
    });
    const after = h.queue.fetch('/lectio/94/after.aspx');
    await h.tick();
    expect(h.pending.length).toBe(0);
    release();
    expect(await task).toBe('doc');
    await h.answer();
    await after;
    expect(order).toEqual(['iframe-start', 'iframe-end']);
    expect(h.queue.stats.maxConcurrent).toBe(1);
  });

  test('a caller abort while queued removes nothing in flight; in flight it only stops waiting', async () => {
    const h = harness();
    const ctrl = new AbortController();
    const first = h.queue.fetch('/lectio/94/a.aspx', { signal: ctrl.signal });
    await h.tick();
    expect(h.pending[0].init.signal).toBeUndefined(); // never passed to the network
    ctrl.abort();
    await expect(first).rejects.toThrow();
    const next = h.queue.fetch('/lectio/94/b.aspx');
    await h.tick();
    // The aborted request is still in flight and still holds the slot.
    expect(h.pending.length).toBe(1);
    await h.answer();
    await h.answer();
    await next;
    expect(h.log).toEqual(['GET /lectio/94/a.aspx', 'GET /lectio/94/b.aspx']);
  });

  test('aborting a queued request drops it (hover tooltips never pile up)', async () => {
    const h = harness();
    const blocker = h.queue.fetch('/lectio/94/blocker.aspx');
    const ctrls = [1, 2, 3].map(() => new AbortController());
    const hovers = ctrls.map((c, i) =>
      h.queue.fetch(`/lectio/94/aktivitet${i}.aspx`, { lane: 'page', signal: c.signal }).catch((e) => e.name),
    );
    ctrls.forEach((c) => c.abort());
    expect(await Promise.all(hovers)).toEqual(['AbortError', 'AbortError', 'AbortError']);
    await h.answer();
    await blocker;
    await h.tick();
    expect(h.pending.length).toBe(0);
    expect(h.log).toEqual(['GET /lectio/94/blocker.aspx']);
  });

  test('a shared GET survives one of two callers aborting', async () => {
    const h = harness();
    const blocker = h.queue.fetch('/lectio/94/blocker.aspx');
    const ctrl = new AbortController();
    const a = h.queue.fetch('/lectio/94/x.aspx', { signal: ctrl.signal }).catch((e) => e.name);
    const b = h.queue.fetch('/lectio/94/x.aspx');
    ctrl.abort();
    await h.answer();
    await h.answer(h.html('shared'));
    await blocker;
    expect(await a).toBe('AbortError');
    expect(await (await b).text()).toBe('shared');
  });

  test('a promoted dedupe moves a queued background GET ahead', async () => {
    const h = harness();
    h.settle();
    const blocker = h.queue.fetch('/lectio/94/blocker.aspx');
    const bg = h.queue.fetch('/lectio/94/opg.aspx', { lane: 'background', redirect: 'follow' });
    const page = h.queue.fetch('/lectio/94/page.aspx', { lane: 'page' });
    const userSame = h.queue.fetch('/lectio/94/opg.aspx', { lane: 'user', redirect: 'follow' });
    await h.answer();
    await h.answer();
    await h.answer();
    await Promise.all([blocker, bg, page, userSame]);
    expect(h.log).toEqual(['GET /lectio/94/blocker.aspx', 'GET /lectio/94/opg.aspx', 'GET /lectio/94/page.aspx']);
  });

  test('responses keep url/redirected', async () => {
    const h = harness();
    const resp = h.html('x');
    Object.defineProperty(resp, 'url', { value: 'https://www.lectio.dk/lectio/94/final.aspx' });
    Object.defineProperty(resp, 'redirected', { value: true });
    const p = h.queue.fetch('/lectio/94/start.aspx');
    await h.answer(resp);
    const r = await p;
    expect(r.url).toBe('https://www.lectio.dk/lectio/94/final.aspx');
    expect(r.redirected).toBe(true);
  });
});

describe('helpers', () => {
  test('isLoginHtml', () => {
    expect(isLoginHtml('<form action="/lectio/94/login.aspx">')).toBe(true);
    expect(isLoginHtml('<div>Skema</div>')).toBe(false);
  });
  test('lastAuthenticatedPageLoad', () => {
    expect(lastAuthenticatedPageLoad('a=1; LastAuthenticatedPageLoad2=123')).toBe(123);
    expect(lastAuthenticatedPageLoad('a=1')).toBeNull();
  });
});
