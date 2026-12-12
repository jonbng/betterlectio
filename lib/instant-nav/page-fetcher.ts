/**
 * Instant navigation — credentialed GET with in-flight dedupe and a tiny
 * prefetch cache. Only ever called for URLs that `classifyInstantUrl`
 * accepted as swap targets (read-only pages), never for postbacks.
 *
 * Session safety: concurrent Lectio requests that reuse a stale
 * `autologinkeyV2` cookie can invalidate the session everywhere. So:
 * - every request made here is serialized (one at a time, FIFO);
 * - prefetch is opportunistic: skipped while anything is queued, and
 *   paused for the rest of the document as soon as any response looks like
 *   a session problem (login page, redirect, non-200), or while Lectio's
 *   own `LastAuthenticatedPageLoad2` cookie says the session may be stale.
 */

export const PREFETCH_TTL_MS = 15_000;
/** Lectio warns at ~50 min; beyond this we let session-renew act first. */
export const SESSION_STALE_MS = 40 * 60 * 1000;
const MAX_ENTRIES = 4;

export interface FetchedPage {
  ok: boolean;
  status: number;
  contentType: string | null;
  finalUrl: string;
  redirected: boolean;
  html: string;
  fetchedAt: number;
}

interface Entry {
  promise: Promise<FetchedPage>;
  startedAt: number;
  prefetch: boolean;
}

/** `lane` is honoured by lib/lectio-fetch (navigation = user, prefetch = background). */
export type FetchFn = (input: string, init: RequestInit & { lane?: 'user' | 'background' }) => Promise<Response>;

/** Parse Lectio's `LastAuthenticatedPageLoad2` cookie (ms epoch). */
export function lastAuthenticatedPageLoad(cookie: string): number | null {
  const match = cookie.match(/(?:^|;\s*)LastAuthenticatedPageLoad2=(\d+)/);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

/** True when the session may be stale and speculative requests must wait. */
export function isSessionPossiblyStale(cookie: string, now: number): boolean {
  const last = lastAuthenticatedPageLoad(cookie);
  if (last === null) return true;
  return now - last > SESSION_STALE_MS;
}

export class PageFetcher {
  private entries = new Map<string, Entry>();
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private prefetchPaused = false;

  constructor(
    private readonly fetchFn: FetchFn,
    private readonly now: () => number = Date.now,
    private readonly readCookie: () => string = () => '',
  ) {}

  /**
   * Get a page for navigation. Reuses a fresh prefetch/in-flight request for
   * the same key; otherwise queues a new request. Navigation results are not
   * kept: the next navigation always re-fetches.
   */
  get(key: string, href: string): { promise: Promise<FetchedPage>; reused: boolean } {
    const existing = this.entries.get(key);
    this.entries.delete(key);
    if (existing && this.now() - existing.startedAt <= PREFETCH_TTL_MS) {
      return { promise: existing.promise, reused: existing.prefetch };
    }
    return { promise: this.enqueue(href, false), reused: false };
  }

  /** Warm the cache on hover/press intent. Returns true if a request started. */
  prefetch(key: string, href: string): boolean {
    if (!this.canPrefetch()) return false;
    const existing = this.entries.get(key);
    if (existing && this.now() - existing.startedAt <= PREFETCH_TTL_MS) return false;
    const promise = this.enqueue(href, true);
    const entry: Entry = { promise, startedAt: this.now(), prefetch: true };
    this.entries.set(key, entry);
    promise.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  canPrefetch(): boolean {
    if (this.prefetchPaused) return false;
    if (this.pending > 0) return false;
    return !isSessionPossiblyStale(this.readCookie(), this.now());
  }

  /** Stop all speculative requests for the rest of this document. */
  pausePrefetch(): void {
    this.prefetchPaused = true;
    this.entries.clear();
  }

  get isPrefetchPaused(): boolean {
    return this.prefetchPaused;
  }

  clear(): void {
    this.entries.clear();
  }

  private enqueue(href: string, prefetch: boolean): Promise<FetchedPage> {
    this.pending++;
    const run = this.queue.then(() => this.request(href, prefetch));
    this.queue = run.catch(() => {}).finally(() => { this.pending--; });
    return run;
  }

  private async request(href: string, prefetch: boolean): Promise<FetchedPage> {
    let res: Response;
    try {
      res = await this.fetchFn(href, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        // A speculative request never follows a redirect (it would be a
        // login bounce); a real navigation does, and is then validated.
        redirect: prefetch ? 'manual' : 'follow',
        headers: { Accept: 'text/html' },
        lane: prefetch ? 'background' : 'user',
      });
    } catch (err) {
      this.pausePrefetch();
      throw err;
    }
    const html = await res.text();
    const finalUrl = res.url || href;
    // Any session-suspect response pauses speculation for this document.
    if (!res.ok || res.redirected || /\/login(_list)?\.aspx/i.test(finalUrl)) {
      this.pausePrefetch();
    }
    return {
      ok: res.ok,
      status: res.status,
      contentType: res.headers.get('content-type'),
      finalUrl,
      redirected: res.redirected,
      html,
      fetchedAt: this.now(),
    };
  }
}
