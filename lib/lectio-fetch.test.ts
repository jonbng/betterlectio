import { describe, expect, test } from 'bun:test';
import {
  LectioBackgroundPausedError,
  LectioRequestQueue,
  isLectioHostedUrl,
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

  test('an exclusive postback clears the background cache', async () => {
    const h = harness();
    h.settle();
    const a = h.queue.fetch('/lectio/94/beskeder2.aspx?mappeid=-70', { lane: 'background' });
    await h.answer(h.html('<html>before</html>'));
    expect(await (await a).text()).toBe('<html>before</html>');
    // A hidden-iframe postback (e.g. delete a thread) changes the folder.
    await h.queue.exclusive(async () => 'answer');
    h.advance(50_000);
    const b = h.queue.fetch('/lectio/94/beskeder2.aspx?mappeid=-70', { lane: 'background' });
    await h.answer(h.html('<html>after</html>'));
    expect(await (await b).text()).toBe('<html>after</html>');
    expect(h.queue.stats.cacheHits).toBe(0);
    expect(h.log.length).toBe(2);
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

describe('session-queue holes', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const STALE = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 50 * 60_000}`;
  const FRESH = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 5 * 60_000}`;
  const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } });

  test('a timed-out request keeps the slot until its response headers arrive', async () => {
    const h = harness({ maxRequestMs: 20 });
    const slow = h.queue.fetch('/lectio/94/slow.aspx');
    const next = h.queue.fetch('/lectio/94/next.aspx');
    await expect(slow).rejects.toThrow('timed out');
    await sleep(40);
    // The caller gave up, but the request (and a possible key rotation) is
    // still in flight: the next request must not present the same key.
    expect(h.log).toEqual(['GET /lectio/94/slow.aspx']);
    expect(h.queue.stats.current).toBe(1);
    await h.answer(); // headers of the slow request arrive
    await h.tick();
    expect(h.log).toEqual(['GET /lectio/94/slow.aspx', 'GET /lectio/94/next.aspx']);
    await h.answer();
    await next;
    expect(h.queue.stats.maxConcurrent).toBe(1);
  });

  test('a request that never answers releases the slot after the hold cap', async () => {
    const h = harness({ maxRequestMs: 10, maxHeaderHoldMs: 30 });
    const hung = h.queue.fetch('/lectio/94/hung.aspx').catch((e) => e.name);
    const next = h.queue.fetch('/lectio/94/next.aspx').catch(() => undefined);
    expect(await hung).toBe('TimeoutError');
    await sleep(15);
    expect(h.log.length).toBe(1);
    await sleep(40);
    expect(h.log).toEqual(['GET /lectio/94/hung.aspx', 'GET /lectio/94/next.aspx']);
    h.pending.shift();
    await h.answer();
    await next;
  });

  test('isLectioHostedUrl', () => {
    expect(isLectioHostedUrl('/lectio/94/GetImage.aspx?pictureid=1')).toBe(true);
    expect(isLectioHostedUrl('https://www.lectio.dk/lectio/94/GetImage.aspx?pictureid=1')).toBe(true);
    expect(isLectioHostedUrl('https://abc.supabase.co/storage/v1/object/pfp.png')).toBe(false);
    expect(isLectioHostedUrl('blob:https://www.lectio.dk/1234')).toBe(false);
    expect(isLectioHostedUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isLectioHostedUrl('https://evil-lectio.dk/x.png')).toBe(false);
  });

  test('images load directly while the session is known alive, and never touch the queue', async () => {
    let cookie = FRESH;
    const h = harness({ readCookie: () => cookie });
    const url = '/lectio/94/GetImage.aspx?pictureid=1&fullsize=1';
    expect(h.queue.imageSrcNow(url)).toBe(url);
    expect(h.queue.imageSrcNow('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(await h.queue.imageSrc(url)).toBe(url);
    cookie = STALE;
    expect(h.queue.imageSrcNow(url)).toBeNull();
    // Non-Lectio images never wait.
    expect(h.queue.imageSrcNow('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(h.log).toEqual([]);
  });

  test('stale session: images wait behind an in-flight request, then load directly once it re-established the session', async () => {
    const h = harness({ readCookie: () => STALE });
    const user = h.queue.fetch('/lectio/94/forside.aspx');
    const images = [1, 2, 3, 4, 5].map((i) => h.queue.imageSrc(`/lectio/94/GetImage.aspx?pictureid=${i}`));
    await h.tick();
    // Only the user request is on the wire: no image presents the key alongside it.
    expect(h.log).toEqual(['GET /lectio/94/forside.aspx']);
    await h.answer(); // authenticated answer: Lectio rotated the key, session alive
    await user;
    const srcs = await Promise.all(images);
    expect(srcs).toEqual([1, 2, 3, 4, 5].map((i) => `/lectio/94/GetImage.aspx?pictureid=${i}`));
    expect(h.log).toEqual(['GET /lectio/94/forside.aspx']);
    expect(h.queue.stats.maxConcurrent).toBe(1);
  });

  test('stale session with nothing in flight: the first image goes through the queue as a blob, the rest load directly', async () => {
    let blobs = 0;
    const h = harness({ readCookie: () => STALE, createObjectUrl: () => `blob:test/${++blobs}` });
    const first = h.queue.imageSrc('/lectio/94/GetImage.aspx?pictureid=1');
    const again = h.queue.imageSrc('/lectio/94/GetImage.aspx?pictureid=1');
    const second = h.queue.imageSrc('/lectio/94/GetImage.aspx?pictureid=2');
    const fetchAfter = h.queue.fetch('/lectio/94/b.aspx');
    await h.tick();
    expect(h.log).toEqual(['GET /lectio/94/GetImage.aspx?pictureid=1']);
    expect(h.pending[0].init.credentials).toBe('include');
    await h.answer(png());
    expect(await first).toBe('blob:test/1');
    expect(await again).toBe('blob:test/1');
    expect(h.queue.imageSrcNow('/lectio/94/GetImage.aspx?pictureid=1')).toBe('blob:test/1');
    // Session is now verified alive: new images skip the queue entirely.
    expect(h.queue.imageSrcNow('/lectio/94/GetImage.aspx?pictureid=3')).toBe('/lectio/94/GetImage.aspx?pictureid=3');
    await h.answer(); // the user-lane fetch ran before the queued second image
    await fetchAfter;
    expect(await second).toBe('/lectio/94/GetImage.aspx?pictureid=2');
    expect(h.log).toEqual(['GET /lectio/94/GetImage.aspx?pictureid=1', 'GET /lectio/94/b.aspx']);
    expect(h.queue.stats.maxConcurrent).toBe(1);
  });

  test('an image answered with the login page yields null, and later images do not present the key again', async () => {
    const h = harness({ readCookie: () => STALE });
    const loginResp = h.html('<form action="login.aspx"></form>');
    Object.defineProperty(loginResp, 'url', { value: 'https://www.lectio.dk/lectio/94/login.aspx' });
    const first = h.queue.imageSrc('/lectio/94/GetImage.aspx?pictureid=1');
    const second = h.queue.imageSrc('/lectio/94/GetImage.aspx?pictureid=2');
    await h.answer(loginResp);
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(h.log).toEqual(['GET /lectio/94/GetImage.aspx?pictureid=1']);
  });

  test('reloadWhenIdle waits for the in-flight request and keeps the slot', async () => {
    const h = harness();
    let reloaded = 0;
    const inflight = h.queue.fetch('/lectio/94/ping.aspx');
    void h.queue.reloadWhenIdle(() => reloaded++, 50);
    const later = h.queue.fetch('/lectio/94/later.aspx');
    await h.tick();
    expect(reloaded).toBe(0);
    await h.answer();
    await inflight;
    await h.tick();
    expect(reloaded).toBe(1);
    await sleep(10);
    expect(h.log).toEqual(['GET /lectio/94/ping.aspx']);
    // Reload blocked (e.g. beforeunload "stay"): the queue recovers.
    await sleep(60);
    await h.answer();
    await later;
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
