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
// - strictly serial sends: one Lectio request (or hidden-iframe postback, via
//   `lectioExclusive`) between "sent" and "response headers arrived" per tab,
//   across all isolated-world content scripts (the queue is a `globalThis`
//   singleton), with at least `MIN_START_GAP_MS` between two starts;
// - the slot is released as soon as the headers are in (the rotated key is a
//   Set-Cookie header, so the browser has stored it by then); the body is
//   read outside the slot, so a large attachment never blocks page loads;
// - while the session may be stale (`isSessionKnownAlive()` is false, which
//   includes every moment after a login/redirect answer until a request sent
//   later gets an authenticated answer), the send-until-headers step also
//   holds the cross-tab Web Lock from `lib/session-lock.ts`, so two stale
//   tabs never present the same key;
// - priority lanes: `user` (the user just asked for it) > `page` (data the
//   current page shows) > `background` (caches, sync, polling, prefetch);
// - background work starts only after the page's own load has settled, only
//   once every earlier body has been checked for a login page, and is
//   refused while Lectio's `LastAuthenticatedPageLoad2` cookie says the
//   session may be stale;
// - identical in-flight GETs are deduped, and successful GETs land in a
//   short-TTL shared cache (notifications and calendar sync share SkemaNy
//   week fetches); a body that arrives after a POST or a pause cleared the
//   cache is never cached or shared (cache generation taken at headers);
// - redirects are never followed blindly: background requests use
//   `redirect: 'manual'`, and any redirect/login answer pauses the
//   background lane until the next authenticated page load;
// - a request that was sent is never aborted (its Set-Cookie must land): a
//   caller abort or timeout only stops waiting for it, and the slot (and the
//   cross-tab lock) stays held until the response headers arrived;
// - a network error (`TypeError`) on the user/page lane is told apart from
//   being logged out: with the browser online, one queued forside GET with
//   `redirect: 'manual'` decides. A redirect there means logged out
//   (`LectioLoggedOutError`, background paused); anything else is offline
//   (`LectioNetworkError`, still a `TypeError`);
// - Lectio-hosted images our UI renders go through `lectioImageSrc`: loaded
//   directly only while the session is known alive (no autologin can
//   happen), otherwise fetched through the queue as blob URLs, one at a time.

import { getNavigatorLocks, withSessionLock, type LockManagerLike } from './session-lock';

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
/**
 * After a caller timeout the slot stays held until the response headers
 * arrive, up to this cap (a hung connection must not wedge the tab forever).
 */
export const MAX_HEADER_HOLD_MS = 120_000;
/** Minimum time between two request starts in one tab. */
export const MIN_START_GAP_MS = 60;
/** A logged-out/offline probe answer is reused for this long. */
export const PROBE_REUSE_MS = 5_000;
const MAX_LOGIN_SNIFF_BYTES = 400_000;
const MAX_IMAGE_BLOBS = 300;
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

/**
 * What the logged-out/offline probe found after a network error:
 * - `logged_out`: the forside GET answered with a redirect (or the login page);
 * - `known_logged_out`: no probe, Lectio already answered with its login page
 *   on this page (another request would only present the key again);
 * - `browser_offline`: no probe, `navigator.onLine` is false;
 * - `reachable`: forside answered normally, so the failure was transient;
 * - `http_error`: forside answered with another status (e.g. 5xx);
 * - `network_error` / `timeout`: the probe failed too;
 * - `no_probe`: no school id in the page URL, so nothing to probe.
 */
export type SessionProbeOutcome =
  | 'logged_out'
  | 'known_logged_out'
  | 'browser_offline'
  | 'reachable'
  | 'http_error'
  | 'network_error'
  | 'timeout'
  | 'no_probe';

/**
 * The user's Lectio session is logged out. Thrown by `lectioFetch` on the
 * user/page lane when a network error turned out to be a login bounce (a
 * cross-origin login redirect fails as a `TypeError`), and by the QR mint
 * (`lib/profil-parser.ts`) when its page is the login page. Callers treat it
 * like a login answer: stop, and let a real navigation show Lectio's login.
 */
export class LectioLoggedOutError extends Error {
  constructor(public readonly probeOutcome?: SessionProbeOutcome) {
    super('Lectio session is logged out');
    this.name = 'LectioLoggedOutError';
  }
}

/**
 * A network error that the probe classified as offline/transient. It is a
 * `TypeError` with the browser's original message, so every existing
 * network-error check (offline copy, telemetry noise filters) still matches.
 */
export class LectioNetworkError extends TypeError {
  constructor(
    public readonly original: unknown,
    public readonly probeOutcome: SessionProbeOutcome,
  ) {
    super(original instanceof Error ? original.message : 'Failed to fetch');
    this.name = 'TypeError';
  }
}

export function isLectioLoggedOut(error: unknown): error is LectioLoggedOutError {
  return error instanceof LectioLoggedOutError
    || (error as { name?: string } | null)?.name === 'LectioLoggedOutError';
}

/** The probe outcome carried by a `lectioFetch` error, if it ran one. */
export function sessionProbeOutcome(error: unknown): SessionProbeOutcome | undefined {
  if (error instanceof LectioLoggedOutError || error instanceof LectioNetworkError) return error.probeOutcome;
  const outcome = (error as { probeOutcome?: unknown } | null)?.probeOutcome;
  return typeof outcome === 'string' ? (outcome as SessionProbeOutcome) : undefined;
}

/** True for the probe outcomes that mean the session is logged out. */
export function isLoggedOutProbeOutcome(outcome: SessionProbeOutcome | undefined): boolean {
  return outcome === 'logged_out' || outcome === 'known_logged_out';
}

/**
 * Classify the answer to the probe's forside GET (sent with
 * `redirect: 'manual'`). Lectio redirects an unauthenticated forside request
 * to its login page, so an opaque redirect or a 3xx means logged out.
 */
export function classifyProbeResponse(resp: {
  type?: ResponseType | string;
  status: number;
  url?: string;
  html?: string | null;
}): SessionProbeOutcome {
  if (resp.type === 'opaqueredirect' || (resp.status >= 300 && resp.status < 400)) return 'logged_out';
  if (resp.url && isLoginUrl(resp.url)) return 'logged_out';
  if (resp.status === 200) return resp.html && isLoginHtml(resp.html) ? 'logged_out' : 'reachable';
  return 'http_error';
}

/** Forside of the school in `pageUrl` (`/lectio/<id>/…`), or null. */
export function probeUrlFor(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    const match = url.pathname.match(/^\/lectio\/(\d+)\//i);
    if (!match || !isLectioHostedUrl(url.href)) return null;
    return `${url.origin}/lectio/${match[1]}/forside.aspx`;
  } catch {
    return null;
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

/** Decoded HTML body when it is small enough to check for a login page. */
function sniffHtml(snap: Snapshot): string | null {
  const contentType = snap.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  if (!/text\/html/i.test(contentType) || snap.body.byteLength >= MAX_LOGIN_SNIFF_BYTES) return null;
  return new TextDecoder().decode(snap.body);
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
  /** Keep the slot until this settles, even after the caller got its answer. */
  hold?: Promise<void>;
  /** Ends the slot early (response headers are in; the body is read outside). */
  releaseSlot?: () => void;
}

interface InflightEntry {
  promise: Promise<Snapshot>;
  job: Job | null;
  waiters: number;
  /** Cache generation when this GET's headers arrived (null = not yet). */
  headersGen: number | null;
}

/** Response headers plus the bookkeeping taken at that moment. */
interface HeadersResult {
  resp: Response;
  /** Send sequence number of this request. */
  seq: number;
  /** Cache generation right after the headers were inspected. */
  cacheGen: number;
}

/** Pause reasons that mean Lectio may have dropped the session. */
const STALE_PAUSE_REASONS = new Set(['login', 'redirect']);

export interface LectioQueueDeps {
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  /** Resolves once the page's own load has settled. */
  pageSettled: () => Promise<void>;
  readCookie: () => string;
  baseUrl: () => string;
  maxRequestMs?: number;
  /** Cap on holding the slot for headers after a timeout. */
  maxHeaderHoldMs?: number;
  /**
   * When the current (authenticated) document was loaded, used as the
   * session-alive timestamp when Lectio's `LastAuthenticatedPageLoad2`
   * cookie is missing.
   */
  pageLoadedAt?: () => number | null;
  createObjectUrl?: (blob: Blob) => string;
  /**
   * Cross-tab lock manager (`navigator.locks`), taken from send until headers
   * while the session may be stale. Null = per-tab serialization only.
   */
  locks?: () => LockManagerLike | null;
  /** Minimum gap between two request starts. Defaults to `MIN_START_GAP_MS`. */
  minStartGapMs?: number;
  /** Monotonic clock (ms) for the start gap. Defaults to `performance.now()`. */
  monotonic?: () => number;
  /** `navigator.onLine`; false skips the logged-out probe. */
  isOnline?: () => boolean;
  /** URL of the logged-out probe (the school's forside), or null. */
  probeUrl?: () => string | null;
}

/** True for URLs served by Lectio (they carry the session + autologin cookies). */
export function isLectioHostedUrl(url: string, base = 'https://www.lectio.dk/'): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, base);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'lectio.dk' || host.endsWith('.lectio.dk');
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
  /** Last time a queued request got an authenticated (non-login) answer. */
  private lastVerifiedAt = 0;
  private imageJobs = new Map<string, Promise<string | null>>();
  private imageBlobs = new Map<string, string>();
  /** Monotonic time of the last request start (start gap). */
  private lastStartAt: number | null = null;
  /** Bodies being read outside the slot; background waits for their login check. */
  private bodiesInFlight = 0;
  /** `TypeError`s thrown by the network itself (not by our own code). */
  private fetchFailures = new WeakSet<object>();
  private probe: { promise: Promise<SessionProbeOutcome>; settledAt: number | null } | null = null;
  /** Bumped by every cache clear; a body read under an older one is not cached. */
  private cacheGen = 0;
  /** Sequence number of the last request sent (fetch or exclusive slot). */
  private sendSeq = 0;
  /** Highest send sequence number that got an authenticated answer. */
  private verifiedSeq = 0;
  /**
   * Set by a login/redirect answer: from then on the session counts as stale
   * until a request sent after it gets an authenticated answer, or Lectio's
   * `LastAuthenticatedPageLoad2` cookie changes (another tab re-established
   * it). `seq` is the last send at that moment, `cookie` the cookie value.
   */
  private staleMark: { seq: number; cookie: number | null } | null = null;
  /** Test/diagnostic counters. */
  readonly stats = { requests: 0, maxConcurrent: 0, current: 0, cacheHits: 0, deduped: 0, probes: 0, locked: 0 };

  constructor(private readonly deps: LectioQueueDeps) {}

  get backgroundPausedReason(): string | null {
    return this.pausedReason;
  }

  /** Stop background requests for the rest of this page (login/redirect seen). */
  pauseBackground(reason: string): void {
    // Checked before the early return: a login answer after a 'redirect'
    // pause (or after the session came back) must mark it stale again.
    if (STALE_PAUSE_REASONS.has(reason)) this.markSessionStale();
    if (this.pausedReason) return;
    this.pausedReason = reason;
    this.dropCache();
    const dropped = this.jobs.filter((j) => j.lane === 'background');
    this.jobs = this.jobs.filter((j) => j.lane !== 'background');
    for (const job of dropped) job.fail(new LectioBackgroundPausedError(reason));
  }

  /** Called on an authenticated page load: background may run again. */
  resumeBackground(): void {
    this.pausedReason = null;
    this.staleMark = null;
    this.pump();
  }

  clearCache(): void {
    this.dropCache();
  }

  /** Clear the cache and invalidate every body still being read. */
  private dropCache(): void {
    this.cacheGen++;
    this.cache.clear();
  }

  private markSessionStale(): void {
    this.staleMark = { seq: this.sendSeq, cookie: lastAuthenticatedPageLoad(this.deps.readCookie()) };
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
    // Its headers arrived before a POST/pause cleared the cache: that answer
    // may predate the write, so do not share it.
    if (entry && entry.headersGen !== null && entry.headersGen !== this.cacheGen) entry = undefined;
    if (entry) {
      this.stats.deduped++;
      entry.waiters++;
      // A more urgent caller promotes the queued job.
      if (entry.job && LANE_PRIORITY[lane] < entry.job.priority) {
        entry.job.priority = LANE_PRIORITY[lane];
        entry.job.lane = lane;
      }
    } else {
      const created: InflightEntry = { promise: null as never, job: null, waiters: 1, headersGen: null };
      created.promise = this.enqueue<Snapshot>(
        lane,
        (job) =>
          this.request(url, requestInit, job.lane, isGet ? key : null, job, (gen) => {
            created.headersGen = gen;
          }),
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
    let snap: Snapshot;
    try {
      snap = await this.withCallerSignal(current.promise, signal, () => {
        // Last interested caller gone: drop the job if it has not started.
        current.waiters--;
        if (current.waiters <= 0 && current.job) this.cancelQueued(current.job);
      });
    } catch (err) {
      // A network error where someone is waiting: logged out, or offline?
      if (lane !== 'background' && this.isFetchFailure(err)) throw await this.explainNetworkError(err);
      throw err;
    }
    return snapshotToResponse(snap);
  }

  /**
   * Turn a network `TypeError` into `LectioLoggedOutError` (and pause the
   * background lane) or a `LectioNetworkError` (offline), using at most one
   * shared probe.
   */
  private async explainNetworkError(err: TypeError): Promise<Error> {
    const outcome: SessionProbeOutcome = this.pausedReason === 'login' ? 'known_logged_out' : await this.probeSession();
    if (isLoggedOutProbeOutcome(outcome)) {
      this.markLoggedOut();
      return new LectioLoggedOutError(outcome);
    }
    return new LectioNetworkError(err, outcome);
  }

  /**
   * One queued forside GET with `redirect: 'manual'` (shared by concurrent
   * callers, answer reused for `PROBE_REUSE_MS`). Skipped while the browser
   * says it is offline.
   */
  probeSession(): Promise<SessionProbeOutcome> {
    const online = this.deps.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    if (!online()) return Promise.resolve('browser_offline');
    const reusable = this.probe
      && (this.probe.settledAt === null || this.monotonic() - this.probe.settledAt <= PROBE_REUSE_MS);
    if (reusable) return this.probe!.promise;
    const url = (this.deps.probeUrl ?? (() => probeUrlFor(this.deps.baseUrl())))();
    if (!url) return Promise.resolve('no_probe');
    this.stats.probes++;
    const entry: { promise: Promise<SessionProbeOutcome>; settledAt: number | null } = {
      promise: null as never,
      settledAt: null,
    };
    entry.promise = this.enqueue<SessionProbeOutcome>('user', async (job) => {
      const snap = await this.request(
        url,
        { credentials: 'include', method: 'GET', redirect: 'manual', cache: 'no-store' },
        'user',
        null,
        job,
      );
      return classifyProbeResponse({ type: snap.type, status: snap.status, url: snap.url, html: sniffHtml(snap) });
    })
      .catch((e): SessionProbeOutcome => (e instanceof LectioRequestTimeoutError ? 'timeout' : 'network_error'))
      .then((outcome) => {
        entry.settledAt = this.monotonic();
        return outcome;
      });
    this.probe = entry;
    return entry.promise;
  }

  /** Lectio bounced us to its login: background stops for this document. */
  private markLoggedOut(): void {
    if (this.pausedReason === 'login') return;
    // Upgrade a plain 'redirect' pause: images stop presenting the key too.
    this.pausedReason = null;
    this.pauseBackground('login');
  }

  private isFetchFailure(err: unknown): err is TypeError {
    return typeof err === 'object' && err !== null && this.fetchFailures.has(err);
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
      await this.waitStartGap();
      const run = async () => {
        this.sendSeq++;
        this.enter();
        try {
          // Stamped once the task's synchronous part (the submit) has run, so
          // the next start is at least the gap after the real one.
          const pending = (() => {
            try {
              return task();
            } finally {
              this.lastStartAt = this.monotonic();
            }
          })();
          return await pending;
        } finally {
          this.leave();
          // An iframe postback may change what pages show, like a fetched POST.
          this.dropCache();
        }
      };
      // A postback presents the autologin key like a fetch: while the
      // session may be stale, no other tab may send until it is done.
      const locks = this.staleLocks();
      if (locks) this.stats.locked++;
      return withSessionLock(locks, run);
    });
  }

  /**
   * True while the ASP.NET session is known to be alive, so a request
   * cannot make Lectio fall back to (and rotate) the autologin key.
   * Sources: Lectio's `LastAuthenticatedPageLoad2` cookie (set on every
   * authenticated answer, shared by all tabs), the document load, and our
   * own last authenticated answer.
   *
   * After a login/redirect answer none of those count any more (they all
   * predate it): only an authenticated answer to a request sent after it,
   * or a changed `LastAuthenticatedPageLoad2` cookie, makes the session
   * known alive again.
   */
  isSessionKnownAlive(): boolean {
    const now = this.deps.now();
    const fresh = (t: number | null) => t !== null && t > 0 && now - t <= SESSION_STALE_MS;
    const cookie = lastAuthenticatedPageLoad(this.deps.readCookie());
    const mark = this.staleMark;
    if (mark) {
      if (this.verifiedSeq > mark.seq && fresh(this.lastVerifiedAt)) return true;
      return cookie !== mark.cookie && fresh(cookie);
    }
    const pageLoad = cookie === null ? this.deps.pageLoadedAt?.() ?? null : null;
    return fresh(Math.max(cookie ?? 0, pageLoad ?? 0, this.lastVerifiedAt));
  }

  /**
   * Synchronous image source for `url`: the URL itself when it is not
   * Lectio-hosted or the session is known alive, an already fetched blob
   * URL, or null when it must wait for `imageSrc`.
   */
  imageSrcNow(url: string): string | null {
    if (!isLectioHostedUrl(url, this.deps.baseUrl())) return url;
    const abs = new URL(url, this.deps.baseUrl()).href;
    const blob = this.imageBlobs.get(abs);
    if (blob) return blob;
    return this.isSessionKnownAlive() ? url : null;
  }

  /**
   * Image source that is safe to hand to an `<img>`. While the session may
   * be stale, a browser image load would present the autologin key in
   * parallel with our queued requests (and with other images), so the
   * image is fetched as one queue slot instead and returned as a blob URL.
   * The first such fetch re-establishes the session; images queued behind
   * it then load directly. Resolves null when the image is unavailable.
   */
  imageSrc(url: string): Promise<string | null> {
    const now = this.imageSrcNow(url);
    if (now !== null) return Promise.resolve(now);
    const abs = new URL(url, this.deps.baseUrl()).href;
    const pending = this.imageJobs.get(abs);
    if (pending) return pending;
    const job = this.enqueue<string | null>('page', async (j) => {
      if (this.isSessionKnownAlive()) return url;
      // Lectio already answered with its login page: the key is gone, and
      // another request would only present it again.
      if (this.pausedReason === 'login') return null;
      const snap = await this.request(abs, { credentials: 'include', method: 'GET' }, 'page', null, j);
      const contentType = snap.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
      if (snap.status !== 200 || isLoginUrl(snap.url) || /text\/html/i.test(contentType)) return null;
      const create = this.deps.createObjectUrl ?? ((b: Blob) => URL.createObjectURL(b));
      const blobUrl = create(new Blob([snap.body], contentType ? { type: contentType } : {}));
      this.imageBlobs.set(abs, blobUrl);
      // Blob URLs may still be on screen, so evicted ones are not revoked.
      while (this.imageBlobs.size > MAX_IMAGE_BLOBS) {
        const oldest = this.imageBlobs.keys().next().value;
        if (oldest === undefined) break;
        this.imageBlobs.delete(oldest);
      }
      return blobUrl;
    }).catch(() => null);
    this.imageJobs.set(abs, job);
    const forget = () => {
      if (this.imageJobs.get(abs) === job) this.imageJobs.delete(abs);
    };
    job.then(forget, forget);
    return job;
  }

  /**
   * Reload the page once no queued request is in flight (a request cut off
   * by unload could lose a rotated key, and the reload itself presents the
   * key). The slot is never released unless the reload did not happen.
   */
  reloadWhenIdle(reload: () => void, fallbackMs = 10_000): Promise<void> {
    return this.exclusive(
      () =>
        new Promise<void>((resolve) => {
          reload();
          // Still here (reload blocked or cancelled): give the queue back.
          setTimeout(resolve, fallbackMs);
        }),
      { lane: 'user' },
    );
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
          let release!: () => void;
          const released = new Promise<void>((r) => (release = r));
          job.releaseSlot = release;
          const settled = (async () => {
            try {
              resolve(await work(job));
            } catch (err) {
              reject(err);
            }
          })();
          // The slot ends when the work settles or, for a fetch, as soon as
          // its response headers are in (the body is read outside).
          await Promise.race([settled, released]);
          if (job.hold) await job.hold;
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
        // Background also waits until every body read outside the slot was
        // checked for a login page (which pauses it).
        if (!this.settled || this.pausedReason || this.bodiesInFlight > 0) continue;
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

  private monotonic(): number {
    if (this.deps.monotonic) return this.deps.monotonic();
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  }

  /**
   * Wait until `MIN_START_GAP_MS` passed since the previous start. Loops on
   * the monotonic clock: timers may fire a few ms early under load.
   */
  private async waitStartGap(): Promise<void> {
    const gap = this.deps.minStartGapMs ?? MIN_START_GAP_MS;
    if (gap <= 0 || this.lastStartAt === null) return;
    for (;;) {
      const wait = this.lastStartAt + gap - this.monotonic();
      if (wait <= 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, Math.ceil(wait))));
    }
  }

  /** The cross-tab lock manager while the session may be stale, else null. */
  private staleLocks(): LockManagerLike | null {
    if (this.isSessionKnownAlive()) return null;
    return (this.deps.locks ?? getNavigatorLocks)();
  }

  private async request(
    url: string,
    init: RequestInit,
    lane: LectioLane,
    cacheKey: string | null,
    job?: Job,
    onHeaders?: (cacheGen: number) => void,
  ): Promise<Snapshot> {
    // Re-check: the lane may have been paused while this job waited.
    if (lane === 'background' && this.pausedReason) throw new LectioBackgroundPausedError(this.pausedReason);
    const { resp, seq, cacheGen } = await this.sendUntilHeaders(url, init, job);
    onHeaders?.(cacheGen);
    // The slot is free now; read the body outside it.
    this.bodiesInFlight++;
    try {
      const body = resp.type === 'opaqueredirect' ? new ArrayBuffer(0) : await resp.arrayBuffer();
      const snap: Snapshot = {
        status: resp.status,
        statusText: resp.statusText,
        headers: [...resp.headers.entries()],
        body,
        url: resp.url || url,
        redirected: resp.redirected,
        type: resp.type,
        fetchedAt: this.deps.now(),
      };
      this.inspectBody(snap, cacheKey, seq, cacheGen);
      return snap;
    } finally {
      this.bodiesInFlight--;
      if (this.bodiesInFlight === 0) this.pump();
    }
  }

  /**
   * Send one request and resolve with its response once the headers are in
   * (the browser has stored any rotated autologin key by then). Holds the
   * queue slot, and while the session may be stale the cross-tab session
   * lock, from send until headers. Never aborts a sent request: on a timeout
   * the caller stops waiting, but slot and lock stay held until the headers
   * arrive (capped by `maxHeaderHoldMs`). A request still waiting for the
   * lock when the timeout fires is never sent.
   */
  private sendUntilHeaders(url: string, init: RequestInit, job?: Job): Promise<HeadersResult> {
    const maxMs = this.deps.maxRequestMs ?? MAX_REQUEST_MS;
    const capMs = this.deps.maxHeaderHoldMs ?? MAX_HEADER_HOLD_MS;
    return (async () => {
      await this.waitStartGap();
      this.enter();
      let freed = false;
      let freeLock!: () => void;
      const lockFreed = new Promise<void>((resolve) => (freeLock = resolve));
      const free = () => {
        if (freed) return;
        freed = true;
        this.leave();
        freeLock();
        job?.releaseSlot?.();
      };

      let sent: Promise<Response> | null = null;
      let abandoned = false;
      let seq = 0;
      // Called with the lock held (or without a lock while the session is alive).
      const send = (): Promise<Response> | null => {
        if (abandoned) return null;
        seq = ++this.sendSeq;
        this.stats.requests++;
        // Stamped right after `fetch` was called (it starts the request
        // synchronously), so the next start is at least the gap after the
        // real one; the executor turns a synchronous throw into a rejection.
        sent = new Promise<Response>((resolve) => {
          try {
            resolve(this.deps.fetch(url, init));
          } finally {
            this.lastStartAt = this.monotonic();
          }
        });
        return sent;
      };

      const locks = this.staleLocks();
      const started = new Promise<{ resp: Promise<Response> } | null>((resolveStarted) => {
        if (!locks) {
          const resp = send();
          resolveStarted(resp ? { resp } : null);
          return;
        }
        this.stats.locked++;
        void withSessionLock(locks, async () => {
          const resp = send();
          resolveStarted(resp ? { resp } : null);
          if (resp) await lockFreed;
        }).catch(() => resolveStarted(null));
      });

      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = maxMs > 0
        ? new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new LectioRequestTimeoutError()), maxMs);
        })
        : null;
      const raced = <T>(p: Promise<T>): Promise<T> => (timeout ? Promise.race([p, timeout]) : p);
      try {
        const box = await raced(started);
        if (!box) throw new LectioRequestTimeoutError();
        const resp = await raced(box.resp);
        // Headers are in: pause background on a redirect/login answer before
        // anything else may start, then free the slot and the lock.
        this.inspectHeaders(resp, url, init);
        // Taken before the slot is freed: a POST sent after this point
        // bumps it, so this GET's body is then not cached.
        const cacheGen = this.cacheGen;
        free();
        return { resp, seq, cacheGen };
      } catch (err) {
        const inFlight = sent as Promise<Response> | null;
        if (err instanceof LectioRequestTimeoutError && inFlight) {
          // The caller stops waiting, but nothing else may go out before
          // this request's headers: it may have consumed the autologin key.
          let capTimer: ReturnType<typeof setTimeout> | null = null;
          const hold = Promise.race([
            inFlight.then(
              (late) => this.inspectHeaders(late, url, init),
              () => undefined,
            ),
            new Promise<void>((resolve) => {
              capTimer = setTimeout(resolve, capMs);
            }),
          ]).finally(() => {
            if (capTimer) clearTimeout(capTimer);
            free();
          });
          if (job) job.hold = hold;
          throw err;
        }
        if (!inFlight) abandoned = true; // never sent: nothing to wait for
        else if (err instanceof TypeError) this.fetchFailures.add(err);
        free();
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
  }

  /** Checks that need only the status line and headers. */
  private inspectHeaders(resp: Response, requestUrl: string, init: RequestInit): void {
    const method = (init.method || 'GET').toUpperCase();
    if (method !== 'GET') this.dropCache(); // a postback may change what pages show
    if (resp.type === 'opaqueredirect' || (resp.status >= 300 && resp.status < 400)) {
      this.pauseBackground('redirect');
    } else if (isLoginUrl(resp.url || requestUrl)) {
      this.pauseBackground('login');
    }
  }

  private inspectBody(snap: Snapshot, cacheKey: string | null, seq: number, cacheGen: number): void {
    if (snap.type === 'opaqueredirect' || (snap.status >= 300 && snap.status < 400) || isLoginUrl(snap.url)) return;
    const html = sniffHtml(snap);
    if (html !== null && isLoginHtml(html)) {
      this.pauseBackground('login');
      return;
    }
    if (snap.status === 200) {
      this.lastVerifiedAt = this.deps.now();
      this.verifiedSeq = Math.max(this.verifiedSeq, seq);
    }
    // Skip when a POST or a pause cleared the cache after these headers:
    // this body may predate that write.
    if (
      cacheKey
      && cacheGen === this.cacheGen
      && snap.status === 200
      && !snap.redirected
      && snap.body.byteLength <= MAX_CACHE_BODY_BYTES
    ) {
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

/** Navigation start of an authenticated (non-login) Lectio document. */
function defaultPageLoadedAt(): number | null {
  try {
    if (typeof location === 'undefined' || typeof performance === 'undefined') return null;
    if (isLoginUrl(location.href)) return null;
    const origin = performance.timeOrigin;
    return Number.isFinite(origin) && origin > 0 ? Math.floor(origin) : null;
  } catch {
    return null;
  }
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
    pageLoadedAt: defaultPageLoadedAt,
    locks: getNavigatorLocks,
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

/** See `LectioRequestQueue.imageSrcNow`. */
export function lectioImageSrcNow(url: string): string | null {
  return getLectioQueue().imageSrcNow(url);
}

/** See `LectioRequestQueue.imageSrc`. Use for every Lectio-hosted image. */
export function lectioImageSrc(url: string): Promise<string | null> {
  return getLectioQueue().imageSrc(url);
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
  /** `reload`: reload the page once the queue is idle (url is ignored). */
  kind?: 'get' | 'reload';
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
    if (req.kind === 'reload') {
      reply({ id: req.id, ok: true, status: 0, url: location.href });
      void getLectioQueue().reloadWhenIdle(() => location.reload());
      return;
    }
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
