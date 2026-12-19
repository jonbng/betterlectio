import { describe, expect, test } from 'bun:test';
import {
  LectioBackgroundPausedError,
  LectioLoggedOutError,
  LectioNetworkError,
  LectioRequestQueue,
  MIN_START_GAP_MS,
  classifyProbeResponse,
  isLectioHostedUrl,
  isLectioLoggedOut,
  isLoginHtml,
  lastAuthenticatedPageLoad,
  probeUrlFor,
  sessionProbeOutcome,
  type LectioQueueDeps,
} from './lectio-fetch';
import { createMemoryLockManager } from './session-lock';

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
    minStartGapMs: 0,
    locks: () => null,
    ...overrides,
  };
  const queue = new LectioRequestQueue(deps);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const html = (body = '<html>ok</html>', init: ResponseInit = {}) =>
    new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
  /** Reject the oldest pending request (a network error). */
  const failNetwork = async (err: unknown = new TypeError('Failed to fetch')) => {
    await tick();
    const p = pending.shift();
    if (!p) throw new Error('no pending request');
    p.reject(err);
    await tick();
    await tick();
  };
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
    failNetwork,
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

describe('session gate', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const STALE = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 50 * 60_000}`;
  const FRESH = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 5 * 60_000}`;
  /** A response whose headers are in but whose body arrives when the test says so. */
  const streamed = (contentType: string) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const resp = new Response(body, { status: 200, headers: { 'content-type': contentType } });
    return {
      resp,
      finish: (text: string) => {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    };
  };
  const opaqueRedirect = () => {
    const resp = new Response(null, { status: 200 });
    Object.defineProperty(resp, 'type', { value: 'opaqueredirect' });
    Object.defineProperty(resp, 'status', { value: 0 });
    return resp;
  };

  describe('slot released at headers', () => {
    test('a second request starts while the first body is still downloading', async () => {
      const h = harness();
      const attachment = streamed('application/pdf');
      const download = h.queue.fetch('/lectio/94/dokumenthent.aspx?documentid=1');
      const page = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(attachment.resp); // headers of the 20 MB attachment are in
      // The page load went out before the attachment body finished.
      expect(h.log).toEqual(['GET /lectio/94/dokumenthent.aspx?documentid=1', 'GET /lectio/94/forside.aspx']);
      await h.answer();
      await page;
      attachment.finish('%PDF-1.7 ...');
      expect(await (await download).text()).toBe('%PDF-1.7 ...');
      // Sends never overlapped: one request between send and headers at a time.
      expect(h.queue.stats.maxConcurrent).toBe(1);
    });

    test('a body read outside the slot is not subject to the request timeout', async () => {
      const h = harness({ maxRequestMs: 20 });
      const attachment = streamed('application/pdf');
      const download = h.queue.fetch('/lectio/94/dokumenthent.aspx?documentid=2');
      await h.answer(attachment.resp);
      await sleep(40);
      attachment.finish('slow body');
      expect(await (await download).text()).toBe('slow body');
    });

    test('background waits until a body read outside the slot was checked for the login page', async () => {
      const h = harness();
      h.settle();
      const loginPage = streamed('text/html; charset=utf-8');
      const page = h.queue.fetch('/lectio/94/x.aspx', { lane: 'page' });
      const bg = h.queue.fetch('/lectio/94/bg.aspx', { lane: 'background' }).catch((e) => e);
      await h.answer(loginPage.resp);
      await h.tick();
      // Slot is free, but background must not present the key before the
      // login check of the previous body.
      expect(h.log).toEqual(['GET /lectio/94/x.aspx']);
      loginPage.finish('<input name="m$Content$username">');
      await page;
      expect(await bg).toBeInstanceOf(LectioBackgroundPausedError);
      expect(h.queue.backgroundPausedReason).toBe('login');
      expect(h.log).toEqual(['GET /lectio/94/x.aspx']);
    });

    test('a redirect pauses background at headers, before the body is read', async () => {
      const h = harness();
      h.settle();
      const first = h.queue.fetch('/lectio/94/a.aspx', { lane: 'background' });
      const second = h.queue.fetch('/lectio/94/b.aspx', { lane: 'background' }).catch((e) => e);
      await h.answer(opaqueRedirect());
      await first;
      expect(await second).toBeInstanceOf(LectioBackgroundPausedError);
      expect(h.log).toEqual(['GET /lectio/94/a.aspx']);
    });
  });

  describe('cross-tab lock while the session may be stale', () => {
    const twoTabs = (cookie: string) => {
      const locks = createMemoryLockManager();
      let inFlight = 0;
      let maxInFlight = 0;
      const tab = () => {
        const pending: Array<{ path: string; resolve: (r: Response) => void }> = [];
        const h = harness({
          readCookie: () => cookie,
          locks: () => locks,
          fetch: (url) =>
            new Promise<Response>((resolve) => {
              inFlight++;
              maxInFlight = Math.max(maxInFlight, inFlight);
              pending.push({
                path: new URL(url).pathname,
                resolve: (r) => {
                  inFlight--;
                  resolve(r);
                },
              });
            }),
        });
        return { ...h, sends: pending };
      };
      return { a: tab(), b: tab(), locks, maxInFlight: () => maxInFlight };
    };
    const html = () => new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const unavailable = () => new Response('Service Unavailable', { status: 503, headers: { 'content-type': 'text/html' } });
    const flush = async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    };

    test('two stale tabs never have a request between send and headers at the same time', async () => {
      const { a, b, maxInFlight } = twoTabs(STALE);
      const results = [
        a.queue.fetch('/lectio/94/forside.aspx'),
        b.queue.fetch('/lectio/94/SkemaNy.aspx'),
        a.queue.fetch('/lectio/94/OpgaverElev.aspx'),
        b.queue.fetch('/lectio/94/beskeder2.aspx'),
      ];
      for (let served = 0; served < 4; served++) {
        await flush();
        const live = [...a.sends, ...b.sends];
        expect(live.length).toBe(1);
        // A 503 proves nothing about the session, so both tabs stay stale.
        (a.sends.shift() ?? b.sends.shift())!.resolve(unavailable());
      }
      await Promise.all(results);
      expect(maxInFlight()).toBe(1);
      expect(a.queue.stats.locked + b.queue.stats.locked).toBe(4);
    });

    test('a tab that got an authenticated answer stops taking the lock', async () => {
      const { a, b, maxInFlight } = twoTabs(STALE);
      const first = a.queue.fetch('/lectio/94/forside.aspx');
      await flush();
      a.sends.shift()!.resolve(html()); // authenticated 200: the session is alive again
      await first;
      expect(a.queue.isSessionKnownAlive()).toBe(true);
      const ra = a.queue.fetch('/lectio/94/SkemaNy.aspx');
      const rb = b.queue.fetch('/lectio/94/OpgaverElev.aspx');
      await flush();
      // Tab B still takes the lock; tab A no longer needs it.
      expect(a.sends.length + b.sends.length).toBe(2);
      a.sends.shift()!.resolve(html());
      b.sends.shift()!.resolve(html());
      await Promise.all([ra, rb]);
      expect(maxInFlight()).toBe(2);
      expect(a.queue.stats.locked).toBe(1);
      expect(b.queue.stats.locked).toBe(1);
    });

    test('while the session is known alive, tabs do not wait for each other', async () => {
      const { a, b, maxInFlight } = twoTabs(FRESH);
      const ra = a.queue.fetch('/lectio/94/forside.aspx');
      const rb = b.queue.fetch('/lectio/94/SkemaNy.aspx');
      await flush();
      expect(a.sends.length + b.sends.length).toBe(2);
      a.sends.shift()!.resolve(html());
      b.sends.shift()!.resolve(html());
      await Promise.all([ra, rb]);
      expect(maxInFlight()).toBe(2);
      expect(a.queue.stats.locked + b.queue.stats.locked).toBe(0);
    });

    test('a timed-out request keeps the other tab waiting until its headers arrive', async () => {
      const locks = createMemoryLockManager();
      const a = harness({ readCookie: () => STALE, locks: () => locks, maxRequestMs: 20 });
      const b = harness({ readCookie: () => STALE, locks: () => locks });
      const slow = a.queue.fetch('/lectio/94/slow.aspx').catch((e) => e.name);
      await a.tick();
      const other = b.queue.fetch('/lectio/94/forside.aspx');
      expect(await slow).toBe('TimeoutError');
      await sleep(40);
      // Tab A stopped waiting, but its request may have rotated the key:
      // tab B must not present the old one.
      expect(b.log).toEqual([]);
      expect(locks.held.has('bl-lectio-session')).toBe(true);
      await a.answer(); // headers of the slow request arrive
      await b.tick();
      expect(b.log).toEqual(['GET /lectio/94/forside.aspx']);
      await b.answer();
      await other;
    });

    test('a request that times out while waiting for the lock is never sent', async () => {
      const locks = createMemoryLockManager();
      const a = harness({ readCookie: () => STALE, locks: () => locks });
      const b = harness({ readCookie: () => STALE, locks: () => locks, maxRequestMs: 20 });
      const first = a.queue.fetch('/lectio/94/forside.aspx');
      await a.tick();
      const waiting = b.queue.fetch('/lectio/94/SkemaNy.aspx').catch((e) => e.name);
      expect(await waiting).toBe('TimeoutError');
      // B's slot is free again (nothing was sent), so B's next request queues for the lock.
      await a.answer();
      await first;
      await sleep(5);
      expect(b.log).toEqual([]);
      expect(locks.held.size).toBe(0);
    });

    test('hidden-iframe postbacks hold the lock while stale', async () => {
      const { a, b } = twoTabs(STALE);
      let release!: () => void;
      const postback = a.queue.exclusive(() => new Promise<string>((r) => (release = () => r('doc'))));
      await flush();
      const other = b.queue.fetch('/lectio/94/forside.aspx');
      await flush();
      expect(b.sends.length).toBe(0);
      release();
      expect(await postback).toBe('doc');
      await flush();
      expect(b.sends.length).toBe(1);
      b.sends.shift()!.resolve(html());
      await other;
    });
  });

  test(`at least ${MIN_START_GAP_MS} ms between two request starts`, async () => {
    const starts: number[] = [];
    const h = harness({
      minStartGapMs: MIN_START_GAP_MS,
      fetch: async () => {
        starts.push(performance.now());
        return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      },
    });
    await Promise.all([
      h.queue.fetch('/lectio/94/a.aspx'),
      h.queue.fetch('/lectio/94/b.aspx'),
      h.queue.exclusive(async () => {
        starts.push(performance.now());
      }),
      h.queue.fetch('/lectio/94/c.aspx'),
    ]);
    expect(starts.length).toBe(4);
    for (let i = 1; i < starts.length; i++) {
      // The queue stamps a start after the fetch/task call returned and
      // waits on the same clock (performance.now), so no slack is needed.
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(MIN_START_GAP_MS);
    }
  });

  test('the start gap is measured on the monotonic clock, not trusted to one timer', async () => {
    // The clock only moves when the test says so: timers that fire "on
    // time" in real terms are early on this clock, like Bun's timers under load.
    let clock = 0;
    const h = harness({ minStartGapMs: 10, monotonic: () => clock });
    const first = h.queue.fetch('/lectio/94/a.aspx');
    const second = h.queue.fetch('/lectio/94/b.aspx');
    await h.answer();
    await first;
    await sleep(40); // several timer rounds, clock still at 0
    expect(h.log).toEqual(['GET /lectio/94/a.aspx']);
    clock = 9;
    await sleep(30);
    expect(h.log).toEqual(['GET /lectio/94/a.aspx']);
    clock = 10;
    await sleep(30);
    expect(h.log).toEqual(['GET /lectio/94/a.aspx', 'GET /lectio/94/b.aspx']);
    await h.answer();
    await second;
  });

  describe('stale after a login/redirect answer', () => {
    const loginAnswer = () => {
      const resp = new Response('<form action="login.aspx"></form>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
      Object.defineProperty(resp, 'url', { value: 'https://www.lectio.dk/lectio/94/login.aspx' });
      Object.defineProperty(resp, 'redirected', { value: true });
      return resp;
    };
    const lockedHarness = (cookie = FRESH) =>
      harness({ readCookie: () => cookie, locks: () => createMemoryLockManager() });

    test('the cross-tab lock is taken after a login redirect, though the cookie is fresh', async () => {
      const h = lockedHarness();
      expect(h.queue.isSessionKnownAlive()).toBe(true);
      const first = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(loginAnswer());
      await first;
      expect(h.queue.backgroundPausedReason).toBe('login');
      expect(h.queue.isSessionKnownAlive()).toBe(false);
      expect(h.queue.stats.locked).toBe(0);
      const second = h.queue.fetch('/lectio/94/SkemaNy.aspx');
      await h.answer(loginAnswer());
      await second;
      expect(h.queue.stats.locked).toBe(1);
    });

    test('a login page body (200 HTML) marks the session stale too', async () => {
      const h = lockedHarness();
      const first = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(h.html('<input name="m$Content$username">'));
      await first;
      expect(h.queue.backgroundPausedReason).toBe('login');
      expect(h.queue.isSessionKnownAlive()).toBe(false);
      expect(h.queue.imageSrcNow('https://www.lectio.dk/lectio/94/GetImage.aspx?pictureid=1')).toBeNull();
    });

    test('a redirect answer marks the session stale', async () => {
      const h = lockedHarness();
      h.settle();
      const bg = h.queue.fetch('/lectio/94/bg.aspx', { lane: 'background' });
      await h.answer(opaqueRedirect());
      await bg;
      expect(h.queue.backgroundPausedReason).toBe('redirect');
      expect(h.queue.isSessionKnownAlive()).toBe(false);
      const next = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer();
      await next;
      expect(h.queue.stats.locked).toBe(1);
    });

    test('a logged_out probe marks the session stale', async () => {
      const h = lockedHarness();
      const req = h.queue.fetch('/lectio/94/forside.aspx').catch((e) => e);
      await h.failNetwork();
      await h.answer(opaqueRedirect()); // the probe
      expect(isLectioLoggedOut(await req)).toBe(true);
      expect(h.queue.isSessionKnownAlive()).toBe(false);
    });

    test('an authenticated answer to a request sent afterwards makes it alive again', async () => {
      const h = lockedHarness();
      const first = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(loginAnswer());
      await first;
      const second = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(); // re-established (key rotated) under the lock
      await second;
      expect(h.queue.stats.locked).toBe(1);
      expect(h.queue.isSessionKnownAlive()).toBe(true);
      const third = h.queue.fetch('/lectio/94/SkemaNy.aspx');
      await h.answer();
      await third;
      expect(h.queue.stats.locked).toBe(1);
    });

    test('an older body that finishes after the login answer does not make it alive', async () => {
      const h = lockedHarness();
      const slow = streamed('text/html; charset=utf-8');
      const older = h.queue.fetch('/lectio/94/a.aspx');
      const login = h.queue.fetch('/lectio/94/b.aspx');
      await h.answer(slow.resp); // headers of the older request
      await h.answer(loginAnswer());
      await login;
      slow.finish('<html>ok</html>');
      await older;
      expect(h.queue.isSessionKnownAlive()).toBe(false);
    });

    test('a changed LastAuthenticatedPageLoad2 cookie (another tab logged in) counts', async () => {
      let cookie = FRESH;
      const h = harness({ readCookie: () => cookie, locks: () => createMemoryLockManager() });
      const first = h.queue.fetch('/lectio/94/forside.aspx');
      await h.answer(loginAnswer());
      await first;
      expect(h.queue.isSessionKnownAlive()).toBe(false);
      cookie = `LastAuthenticatedPageLoad2=${1_700_000_000_000 - 1_000}`;
      expect(h.queue.isSessionKnownAlive()).toBe(true);
    });
  });

  describe('no stale cache after a write', () => {
    const POST = { method: 'POST', body: 'x=1' } as const;

    test('a GET body that finishes after a POST is not cached', async () => {
      const h = harness();
      const slow = streamed('text/html; charset=utf-8');
      const get = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(slow.resp); // GET headers in, body still downloading
      const post = h.queue.fetch('/lectio/94/x.aspx', POST);
      await h.answer(h.html('<html>after</html>'));
      await post;
      slow.finish('<html>before</html>');
      expect(await (await get).text()).toBe('<html>before</html>');
      const again = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(h.html('<html>after</html>'));
      expect(await (await again).text()).toBe('<html>after</html>');
      expect(h.queue.stats.cacheHits).toBe(0);
      expect(h.log).toEqual(['GET /lectio/94/x.aspx', 'POST /lectio/94/x.aspx', 'GET /lectio/94/x.aspx']);
    });

    test('a GET whose headers predate a POST is not shared with later callers', async () => {
      const h = harness();
      const slow = streamed('text/html; charset=utf-8');
      const get = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(slow.resp);
      const post = h.queue.fetch('/lectio/94/x.aspx', POST);
      await h.answer();
      await post;
      const later = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(h.html('<html>after</html>'));
      expect(await (await later).text()).toBe('<html>after</html>');
      expect(h.queue.stats.deduped).toBe(0);
      slow.finish('<html>before</html>');
      await get;
      // The fresh answer is the one in the cache.
      const cached = await h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      expect(await cached.text()).toBe('<html>after</html>');
      expect(h.queue.stats.cacheHits).toBe(1);
    });

    test('a body that finishes after a pause cleared the cache is not cached', async () => {
      const h = harness();
      const slow = streamed('text/html; charset=utf-8');
      const get = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(slow.resp);
      h.queue.pauseBackground('school-year-switch');
      slow.finish('<html>before</html>');
      await get;
      const again = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer();
      await again;
      expect(h.queue.stats.cacheHits).toBe(0);
    });

    test('a GET answered entirely after the POST is cached as before', async () => {
      const h = harness();
      const post = h.queue.fetch('/lectio/94/x.aspx', POST);
      await h.answer();
      await post;
      const get = h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      await h.answer(h.html('<html>after</html>'));
      await get;
      const cached = await h.queue.fetch('/lectio/94/x.aspx', { cacheTtlMs: 60_000 });
      expect(await cached.text()).toBe('<html>after</html>');
      expect(h.queue.stats.cacheHits).toBe(1);
    });
  });

  describe('logged out vs offline', () => {
    test('a network error answered by a redirecting forside probe is LectioLoggedOutError', async () => {
      const h = harness({ isOnline: () => true });
      h.settle();
      const page = h.queue.fetch('/lectio/94/OpgaverElev.aspx').catch((e) => e);
      await h.failNetwork();
      // One queued forside GET that does not follow redirects.
      expect(h.log).toEqual(['GET /lectio/94/OpgaverElev.aspx', 'GET /lectio/94/forside.aspx']);
      expect(h.pending[0].init.redirect).toBe('manual');
      await h.answer(opaqueRedirect());
      const err = await page;
      expect(err).toBeInstanceOf(LectioLoggedOutError);
      expect(isLectioLoggedOut(err)).toBe(true);
      expect(sessionProbeOutcome(err)).toBe('logged_out');
      expect(h.queue.backgroundPausedReason).toBe('login');
      await expect(h.queue.fetch('/lectio/94/bg.aspx', { lane: 'background' })).rejects.toBeInstanceOf(
        LectioBackgroundPausedError,
      );
      // Known logged out: the next network error needs no second probe.
      const again = h.queue.fetch('/lectio/94/Lektier.aspx').catch((e) => e);
      await h.failNetwork();
      expect(sessionProbeOutcome(await again)).toBe('known_logged_out');
      expect(h.queue.stats.probes).toBe(1);
    });

    test('a network error with a reachable forside stays a network error (offline)', async () => {
      const h = harness({ isOnline: () => true });
      const page = h.queue.fetch('/lectio/94/OpgaverElev.aspx', { lane: 'page' }).catch((e) => e);
      await h.failNetwork();
      await h.answer(); // forside: 200
      const err = await page;
      expect(err).toBeInstanceOf(TypeError);
      expect(err).toBeInstanceOf(LectioNetworkError);
      expect(err.message).toBe('Failed to fetch');
      expect(sessionProbeOutcome(err)).toBe('reachable');
      expect(h.queue.backgroundPausedReason).toBeNull();
    });

    test('browser offline: no probe at all', async () => {
      const h = harness({ isOnline: () => false });
      const page = h.queue.fetch('/lectio/94/OpgaverElev.aspx').catch((e) => e);
      await h.failNetwork();
      const err = await page;
      expect(err).toBeInstanceOf(TypeError);
      expect(sessionProbeOutcome(err)).toBe('browser_offline');
      expect(h.log).toEqual(['GET /lectio/94/OpgaverElev.aspx']);
      expect(h.queue.stats.probes).toBe(0);
    });

    test('the probe failing too means offline', async () => {
      const h = harness({ isOnline: () => true });
      const page = h.queue.fetch('/lectio/94/OpgaverElev.aspx').catch((e) => e);
      await h.failNetwork();
      await h.failNetwork();
      expect(sessionProbeOutcome(await page)).toBe('network_error');
      expect(h.queue.backgroundPausedReason).toBeNull();
    });

    test('concurrent network errors share one probe', async () => {
      const h = harness({ isOnline: () => true });
      const a = h.queue.fetch('/lectio/94/a.aspx').catch((e) => e);
      const b = h.queue.fetch('/lectio/94/b.aspx', { lane: 'page' }).catch((e) => e);
      await h.failNetwork();
      await h.failNetwork();
      await h.answer(opaqueRedirect());
      expect(await a).toBeInstanceOf(LectioLoggedOutError);
      expect(await b).toBeInstanceOf(LectioLoggedOutError);
      expect(h.queue.stats.probes).toBe(1);
      expect(h.log.filter((l) => l.includes('forside'))).toEqual(['GET /lectio/94/forside.aspx']);
    });

    test('background lane: the raw network error, no probe', async () => {
      const h = harness({ isOnline: () => true });
      h.settle();
      const bg = h.queue.fetch('/lectio/94/bg.aspx', { lane: 'background' }).catch((e) => e);
      await h.failNetwork();
      const err = await bg;
      expect(err).toBeInstanceOf(TypeError);
      expect(err).not.toBeInstanceOf(LectioNetworkError);
      expect(h.queue.stats.probes).toBe(0);
    });

    test('a TypeError from our own code is not a network error', async () => {
      const h = harness({ isOnline: () => true });
      const page = h.queue.fetch('/lectio/94/a.aspx').catch((e) => e);
      const broken = h.html();
      Object.defineProperty(broken, 'arrayBuffer', { value: () => Promise.reject(new TypeError('body used')) });
      await h.answer(broken);
      expect((await page).message).toBe('body used');
      expect(h.queue.stats.probes).toBe(0);
    });

    test('classifyProbeResponse', () => {
      expect(classifyProbeResponse({ type: 'opaqueredirect', status: 0 })).toBe('logged_out');
      expect(classifyProbeResponse({ type: 'basic', status: 302 })).toBe('logged_out');
      expect(classifyProbeResponse({ status: 200, url: 'https://www.lectio.dk/lectio/94/login.aspx' })).toBe('logged_out');
      expect(classifyProbeResponse({ status: 200, html: '<input name="m$Content$username">' })).toBe('logged_out');
      expect(classifyProbeResponse({ type: 'basic', status: 200, html: '<div>Forside</div>' })).toBe('reachable');
      expect(classifyProbeResponse({ type: 'basic', status: 503 })).toBe('http_error');
    });

    test('probeUrlFor', () => {
      expect(probeUrlFor('https://www.lectio.dk/lectio/94/SkemaNy.aspx?week=012027')).toBe(
        'https://www.lectio.dk/lectio/94/forside.aspx',
      );
      expect(probeUrlFor('https://www.lectio.dk/lectio/login_list.aspx')).toBeNull();
      expect(probeUrlFor('https://example.com/lectio/94/x.aspx')).toBeNull();
    });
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
