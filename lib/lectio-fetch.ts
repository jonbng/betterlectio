// One serialized queue for every extension-initiated Lectio request.
//
// Why: Lectio's "stay logged in" cookie (`autologinkeyV2`) is single-use and
// rotates whenever Lectio re-establishes an idle session. Two requests that
// present the same stale key at once trip Lectio's reuse detector, which
// revokes the login everywhere (see plan/reports/session-lifetime.md). A page
// load used to fire ~6 extension requests at once (auth probe, skema
// prefetch, sidebar probes, opgaver cache, notifications, calendar sync,
// instant-nav prefetch), so all of them now go through here:
//
// - strictly serial: one Lectio request (or hidden-iframe postback, via
//   `lectioExclusive`) in flight per tab, across all isolated-world content
//   scripts (the queue is a `globalThis` singleton);
// - priority lanes: `user` (the user just asked for it) > `page` (data the
//   current page shows) > `background` (caches, sync, polling, prefetch);
// - background work starts only after the page's own load has settled, and
//   is refused while Lectio's `LastAuthenticatedPageLoad2` cookie says the
//   session may be stale;
// - identical in-flight GETs are deduped, and successful GETs land in a
//   short-TTL shared cache (notifications and calendar sync share SkemaNy
//   week fetches);
// - redirects are never followed blindly: background requests use
//   `redirect: 'manual'`, and any redirect/login answer pauses the
//   background lane until the next authenticated page load;
// - a request that was sent is never aborted (its Set-Cookie must land): a
//   caller abort or timeout only stops waiting for it.

export type LectioLane = 'user' | 'page' | 'background';

const LANE_PRIORITY: Record<LectioLane, number> = { user: 0, page: 1, background: 2 };

export interface LectioFetchInit extends RequestInit {
  /** Priority lane. Defaults to `user`. */
  lane?: LectioLane;
  /**
   * Accept a cached successful GET of the same URL up to this age. Defaults
   * to `BACKGROUND_CACHE_TTL_MS` for the background lane and 0 otherwise.
   */
  cacheTtlMs?: number;
  /**
   * Refuse the request while the session may be stale. Defaults to true for
   * the background lane only.
   */
  requireFreshSession?: boolean;
}

export const BACKGROUND_CACHE_TTL_MS = 60_000;
/** Lectio warns at ~50 min of inactivity; past this, background waits. */
export const SESSION_STALE_MS = 40 * 60 * 1000;
export const MAX_REQUEST_MS = 45_000;
export const PAGE_SETTLE_DELAY_MS = 1_500;
const MAX_CACHE_ENTRIES = 16;
const MAX_CACHE_BODY_BYTES = 2 * 1024 * 1024;

/** Background request refused: paused after a login/redirect, or stale session. */
export class LectioBackgroundPausedError extends Error {
  constructor(public readonly reason: string) {
    super(`Lectio background requests paused (${reason})`);
    this.name = 'LectioBackgroundPausedError';
  }
}

export class LectioRequestTimeoutError extends Error {
  constructor() {
    super('Lectio request timed out');
    this.name = 'TimeoutError';
  }
}

/** True for Lectio's login page HTML (any school configuration). */
export function isLoginHtml(html: string): boolean {
  return /name="m\$Content\$username"/i.test(html)
    || /id="m_Content_password"/i.test(html)
    || /Loginv[æa]lger/i.test(html)
    || /<form[^>]+action="[^"]*login(?:_list)?\.aspx/i.test(html);
}

export function isLoginUrl(url: string): boolean {
  return /\/login(?:_list)?\.aspx/i.test(url) || /broker\.unilogin\.dk/i.test(url);
}

/** Parse Lectio's `LastAuthenticatedPageLoad2` cookie (ms epoch). */
export function lastAuthenticatedPageLoad(cookie: string): number | null {
  if (typeof cookie !== 'string') return null;
  const match = cookie.match(/(?:^|;\s*)LastAuthenticatedPageLoad2=(\d+)/);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

interface Snapshot {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
  url: string;
  redirected: boolean;
  type: ResponseType;
  fetchedAt: number;
}

function snapshotToResponse(snap: Snapshot): Response {
  const nullBody = snap.status === 0 || snap.status === 204 || snap.status === 205 || snap.status === 304;
  const status = snap.status >= 200 && snap.status <= 599 ? snap.status : 200;
  const resp = new Response(nullBody ? null : snap.body.slice(0), {
    status,
    statusText: snap.statusText,
    headers: snap.headers,
  });
  const define = (key: string, value: unknown) => {
    try {
      Object.defineProperty(resp, key, { value, configurable: true });
    } catch {
      /* ignore */
    }
  };
  define('url', snap.url);
  define('redirected', snap.redirected);
  define('type', snap.type);
  if (status !== snap.status) {
    define('status', snap.status);
    define('ok', false);
  }
  return resp;
}

function abortError(): Error {
  try {
    return new DOMException('The operation was aborted.', 'AbortError');
  } catch {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
  }
}

interface Job {
  lane: LectioLane;
  priority: number;
  seq: number;
  run: () => Promise<void>;
  fail: (err: unknown) => void;
}

interface InflightEntry {
  promise: Promise<Snapshot>;
  job: Job | null;
  waiters: number;
}

export interface LectioQueueDeps {
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  /** Resolves once the page's own load has settled. */
  pageSettled: () => Promise<void>;
  readCookie: () => string;
  baseUrl: () => string;
  maxRequestMs?: number;
}

export class LectioRequestQueue {
  private jobs: Job[] = [];
  private running = false;
  private seq = 0;
  private settled = false;
  private settleWaiting = false;
  private pausedReason: string | null = null;
  private inflight = new Map<string, InflightEntry>();
  private cache = new Map<string, Snapshot>();
  /** Test/diagnostic counters. */
  readonly stats = { requests: 0, maxConcurrent: 0, current: 0, cacheHits: 0, deduped: 0 };

  constructor(private readonly deps: LectioQueueDeps) {}

  get backgroundPausedReason(): string | null {
    return this.pausedReason;
  }

  /** Stop background requests for the rest of this page (login/redirect seen). */
  pauseBackground(reason: string): void {
    if (this.pausedReason) return;
    this.pausedReason = reason;
    this.cache.clear();
    const dropped = this.jobs.filter((j) => j.lane === 'background');
    this.jobs = this.jobs.filter((j) => j.lane !== 'background');
    for (const job of dropped) job.fail(new LectioBackgroundPausedError(reason));
  }

  /** Called on an authenticated page load: background may run again. */
  resumeBackground(): void {
    this.pausedReason = null;
    this.pump();
  }

  clearCache(): void {
    this.cache.clear();
  }

  /** Serialized fetch. Same contract as `fetch`, plus lanes/dedupe/cache. */
  async fetch(input: string | URL, init: LectioFetchInit = {}): Promise<Response> {
    const { lane = 'user', cacheTtlMs, requireFreshSession, signal, ...rest } = init;
    const url = new URL(String(input), this.deps.baseUrl()).href;
    const method = (rest.method || 'GET').toUpperCase();
    const isGet = method === 'GET' && rest.body == null;
    const requestInit: RequestInit = { credentials: 'include', ...rest, method };
    if (lane === 'background' && !rest.redirect) requestInit.redirect = 'manual';

    if (signal?.aborted) throw abortError();
    if (lane === 'background') this.assertBackgroundAllowed(requireFreshSession ?? true);
    else if (requireFreshSession) this.assertFresh();

    const key = isGet ? `${requestInit.redirect || 'follow'} ${url}` : null;
    const ttl = cacheTtlMs ?? (lane === 'background' ? BACKGROUND_CACHE_TTL_MS : 0);
    if (key && ttl > 0) {
      const hit = this.cache.get(key);
      if (hit && this.deps.now() - hit.fetchedAt <= ttl) {
        this.stats.cacheHits++;
        return snapshotToResponse(hit);
      }
    }

    let entry = key ? this.inflight.get(key) : undefined;
    if (entry) {
      this.stats.deduped++;
      entry.waiters++;
      // A more urgent caller promotes the queued job.
      if (entry.job && LANE_PRIORITY[lane] < entry.job.priority) {
        entry.job.priority = LANE_PRIORITY[lane];
        entry.job.lane = lane;
      }
    } else {
      const created: InflightEntry = { promise: null as never, job: null, waiters: 1 };
      created.promise = this.enqueue<Snapshot>(
        lane,
        (job) => this.request(url, requestInit, job.lane, isGet ? key : null),
        (job) => {
          created.job = job;
        },
      );
      const forget = () => {
        if (key && this.inflight.get(key) === created) this.inflight.delete(key);
      };
      created.promise.then(forget, forget);
      if (key) this.inflight.set(key, created);
      entry = created;
    }

    const current = entry;
    return snapshotToResponse(
      await this.withCallerSignal(current.promise, signal, () => {
        // Last interested caller gone: drop the job if it has not started.
        current.waiters--;
        if (current.waiters <= 0 && current.job) this.cancelQueued(current.job);
      }),
    );
  }

  private cancelQueued(job: Job): void {
    const index = this.jobs.indexOf(job);
    if (index === -1) return; // already running: let it finish
    this.jobs.splice(index, 1);
    job.fail(abortError());
  }

  /**
   * Run `task` (e.g. a hidden-iframe postback) as one exclusive queue slot.
   * Keep it to the request itself: calling `fetch`/`exclusive` from inside
   * would wait for this very slot and deadlock.
   */
  exclusive<T>(task: () => Promise<T>, opts: { lane?: LectioLane; requireFreshSession?: boolean } = {}): Promise<T> {
    const lane = opts.lane ?? 'user';
    try {
      if (lane === 'background') this.assertBackgroundAllowed(opts.requireFreshSession ?? true);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.enqueue(lane, async () => {
      this.enter();
      try {
        return await task();
      } finally {
        this.leave();
      }
    });
  }

  // ── internals ──────────────────────────────────────────────────────

  private assertFresh(): void {
    const last = lastAuthenticatedPageLoad(this.deps.readCookie());
    if (last !== null && this.deps.now() - last > SESSION_STALE_MS) {
      throw new LectioBackgroundPausedError('stale-session');
    }
  }

  private assertBackgroundAllowed(requireFresh: boolean): void {
    if (this.pausedReason) throw new LectioBackgroundPausedError(this.pausedReason);
    if (requireFresh) this.assertFresh();
  }

  private enter() {
    this.stats.current++;
    this.stats.maxConcurrent = Math.max(this.stats.maxConcurrent, this.stats.current);
  }

  private leave() {
    this.stats.current--;
  }

  private enqueue<T>(lane: LectioLane, work: (job: Job) => Promise<T>, onJob?: (job: Job) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        lane,
        priority: LANE_PRIORITY[lane],
        seq: this.seq++,
        run: async () => {
          try {
            resolve(await work(job));
          } catch (err) {
            reject(err);
          }
        },
        fail: reject,
      };
      onJob?.(job);
      this.jobs.push(job);
      this.pump();
    });
  }

  private nextJob(): Job | null {
    let best: Job | null = null;
    for (const job of this.jobs) {
      if (job.priority === LANE_PRIORITY.background) {
        if (!this.settled || this.pausedReason) continue;
      }
      if (!best || job.priority < best.priority || (job.priority === best.priority && job.seq < best.seq)) best = job;
    }
    return best;
  }

  private pump(): void {
    if (this.running) return;
    const job = this.nextJob();
    if (!job) {
      if (!this.settled && !this.settleWaiting && this.jobs.some((j) => j.priority === LANE_PRIORITY.background)) {
        this.settleWaiting = true;
        this.deps
          .pageSettled()
          .catch(() => undefined)
          .then(() => {
            this.settled = true;
            this.settleWaiting = false;
            this.pump();
          });
      }
      return;
    }
    this.jobs.splice(this.jobs.indexOf(job), 1);
    this.running = true;
    void job.run().finally(() => {
      this.running = false;
      this.pump();
    });
  }

  private async request(url: string, init: RequestInit, lane: LectioLane, cacheKey: string | null): Promise<Snapshot> {
    // Re-check: the lane may have been paused while this job waited.
    if (lane === 'background' && this.pausedReason) throw new LectioBackgroundPausedError(this.pausedReason);
    this.stats.requests++;
    this.enter();
    const maxMs = this.deps.maxRequestMs ?? MAX_REQUEST_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const work = (async (): Promise<Snapshot> => {
        const resp = await this.deps.fetch(url, init);
        const body = resp.type === 'opaqueredirect' ? new ArrayBuffer(0) : await resp.arrayBuffer();
        return {
          status: resp.status,
          statusText: resp.statusText,
          headers: [...resp.headers.entries()],
          body,
          url: resp.url || url,
          redirected: resp.redirected,
          type: resp.type,
          fetchedAt: this.deps.now(),
        };
      })();
      // Never abort a sent request; past the limit we only stop waiting.
      const snap = maxMs > 0
        ? await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new LectioRequestTimeoutError()), maxMs);
          }),
        ])
        : await work;
      this.inspect(snap, init, cacheKey);
      return snap;
    } finally {
      if (timer) clearTimeout(timer);
      this.leave();
    }
  }

  private inspect(snap: Snapshot, init: RequestInit, cacheKey: string | null): void {
    const method = (init.method || 'GET').toUpperCase();
    if (method !== 'GET') this.cache.clear(); // a postback may change what pages show

    if (snap.type === 'opaqueredirect' || (snap.status >= 300 && snap.status < 400)) {
      this.pauseBackground('redirect');
      return;
    }
    if (isLoginUrl(snap.url)) {
      this.pauseBackground('login');
      return;
    }
    const contentType = snap.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    if (/text\/html/i.test(contentType) && snap.body.byteLength < 400_000) {
      const text = new TextDecoder().decode(snap.body);
      if (isLoginHtml(text)) {
        this.pauseBackground('login');
        return;
      }
    }
    if (cacheKey && snap.status === 200 && !snap.redirected && snap.body.byteLength <= MAX_CACHE_BODY_BYTES) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, snap);
      while (this.cache.size > MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
  }

  private withCallerSignal<T>(
    promise: Promise<T>,
    signal: AbortSignal | null | undefined,
    onCallerAbort?: () => void,
  ): Promise<T> {
    if (!signal) return promise;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        onCallerAbort?.();
        reject(abortError());
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => {
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }
}

// ── Singleton (shared by every isolated-world content script) ───────

function defaultPageSettled(): Promise<void> {
  if (typeof document === 'undefined' || typeof window === 'undefined') return Promise.resolve();
  const afterLoad = new Promise<void>((resolve) => {
    // Non-browser/mocked documents have no readyState: treat as loaded.
    if (!document.readyState || document.readyState === 'complete' || typeof window.addEventListener !== 'function') {
      resolve();
      return;
    }
    window.addEventListener('load', () => resolve(), { once: true });
    // A stuck subresource must not hold background work forever.
    setTimeout(resolve, 15_000);
  });
  return afterLoad.then(
    () =>
      new Promise<void>((resolve) => {
        if (typeof setTimeout !== 'function') return resolve();
        setTimeout(() => {
          const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void })
            .requestIdleCallback;
          if (ric) ric(() => resolve(), { timeout: 2_000 });
          else resolve();
        }, PAGE_SETTLE_DELAY_MS);
      }),
  );
}

const GLOBAL_KEY = '__betterLectioRequestQueue';

function createDefaultQueue(overrides: Partial<LectioQueueDeps> = {}): LectioRequestQueue {
  return new LectioRequestQueue({
    // Late-bound so the content-script network monitor's patch applies.
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    pageSettled: defaultPageSettled,
    readCookie: () => {
      try {
        return typeof document !== 'undefined' ? String(document.cookie ?? '') : '';
      } catch {
        return '';
      }
    },
    baseUrl: () => (typeof location !== 'undefined' && location.href ? location.href : 'https://www.lectio.dk/'),
    ...overrides,
  });
}

export function getLectioQueue(): LectioRequestQueue {
  const g = globalThis as typeof globalThis & { [GLOBAL_KEY]?: LectioRequestQueue };
  g[GLOBAL_KEY] ??= createDefaultQueue();
  return g[GLOBAL_KEY]!;
}

/** Replace the singleton (tests only: every document gets a fresh queue anyway). */
export function resetLectioQueue(overrides?: Partial<LectioQueueDeps>): void {
  (globalThis as typeof globalThis & { [GLOBAL_KEY]?: LectioRequestQueue })[GLOBAL_KEY] = createDefaultQueue(overrides);
}

/** Serialized, session-safe `fetch` for Lectio. Use for every Lectio request. */
export function lectioFetch(input: string | URL, init?: LectioFetchInit): Promise<Response> {
  return getLectioQueue().fetch(input, init);
}

/** Run a non-fetch Lectio request (hidden-iframe postback) as one queue slot. */
export function lectioExclusive<T>(
  task: () => Promise<T>,
  opts?: { lane?: LectioLane; requireFreshSession?: boolean },
): Promise<T> {
  return getLectioQueue().exclusive(task, opts);
}

export function isLectioBackgroundPaused(error: unknown): error is LectioBackgroundPausedError {
  return error instanceof LectioBackgroundPausedError
    || (error as { name?: string } | null)?.name === 'LectioBackgroundPausedError';
}

// ── MAIN-world bridge ───────────────────────────────────────────────
// MAIN-world scripts (session-renew) can't reach the isolated-world queue
// directly. They dispatch a request event; the isolated world runs it
// through the queue and answers. Only same-origin GETs under /lectio/.

export const BRIDGE_REQUEST_EVENT = 'betterlectio:lectio-fetch-request';
export const BRIDGE_RESPONSE_EVENT = 'betterlectio:lectio-fetch-response';

export interface BridgeRequest {
  id: string;
  url: string;
  lane?: LectioLane;
}

export interface BridgeResponse {
  id: string;
  ok: boolean;
  status: number;
  url: string;
  error?: string;
}

let bridgeInstalled = false;

export function installLectioFetchBridge(): void {
  if (bridgeInstalled || typeof document === 'undefined') return;
  bridgeInstalled = true;
  document.addEventListener(BRIDGE_REQUEST_EVENT, (event) => {
    let req: BridgeRequest;
    try {
      req = JSON.parse(String((event as CustomEvent).detail)) as BridgeRequest;
    } catch {
      return;
    }
    const reply = (res: BridgeResponse) =>
      document.dispatchEvent(new CustomEvent(BRIDGE_RESPONSE_EVENT, { detail: JSON.stringify(res) }));
    let url: URL;
    try {
      url = new URL(req.url, location.href);
    } catch {
      return;
    }
    if (url.origin !== location.origin || !url.pathname.toLowerCase().startsWith('/lectio/')) {
      reply({ id: req.id, ok: false, status: 0, url: req.url, error: 'rejected' });
      return;
    }
    lectioFetch(url.href, { lane: req.lane === 'background' ? 'background' : 'page', cache: 'no-store' })
      .then((resp) => reply({ id: req.id, ok: resp.ok, status: resp.status, url: resp.url }))
      .catch((err) => reply({ id: req.id, ok: false, status: 0, url: req.url, error: String((err as Error)?.name || err) }));
    // Mark handled so the MAIN world doesn't fall back to a direct fetch.
    document.documentElement.setAttribute('data-bl-lectio-bridge', '1');
  });
  document.documentElement?.setAttribute('data-bl-lectio-bridge', '1');
}
