import { describe, expect, test } from 'bun:test';
import { PageFetcher, PREFETCH_TTL_MS, isSessionPossiblyStale, SESSION_STALE_MS, type FetchFn } from './page-fetcher';

function makeResponse(url: string, opts: { status?: number; redirected?: boolean; finalUrl?: string } = {}): Response {
  const res = new Response(`<html>${url}</html>`, {
    status: opts.status ?? 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  Object.defineProperty(res, 'url', { value: opts.finalUrl ?? url });
  Object.defineProperty(res, 'redirected', { value: opts.redirected ?? false });
  return res;
}

const NOW = 1_800_000_000_000;
const freshCookie = () => `LastAuthenticatedPageLoad2=${NOW - 60_000}; other=1`;

function setup(opts: { cookie?: () => string; respond?: (url: string) => Response } = {}) {
  let now = NOW;
  const calls: string[] = [];
  let active = 0;
  let maxActive = 0;
  const releases: Array<() => void> = [];
  const fetchFn: FetchFn = async (url) => {
    calls.push(url);
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>((r) => releases.push(r));
    active--;
    return opts.respond ? opts.respond(url) : makeResponse(url);
  };
  const fetcher = new PageFetcher(fetchFn, () => now, opts.cookie ?? freshCookie);
  const flush = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const next = releases.shift();
      if (next) next();
    }
  };
  return { fetcher, calls, flush, maxActive: () => maxActive, advance: (ms: number) => { now += ms; } };
}

describe('PageFetcher', () => {
  test('navigation reuses a fresh prefetch of the same page', async () => {
    const { fetcher, calls, flush } = setup();
    expect(fetcher.prefetch('k', 'https://x/a')).toBe(true);
    const { promise, reused } = fetcher.get('k', 'https://x/a');
    expect(reused).toBe(true);
    await flush();
    expect((await promise).html).toContain('https://x/a');
    expect(calls.length).toBe(1);
  });

  test('stale prefetch is not reused', async () => {
    const { fetcher, calls, flush, advance } = setup();
    fetcher.prefetch('k', 'https://x/a');
    await flush();
    advance(PREFETCH_TTL_MS + 1);
    const { reused, promise } = fetcher.get('k', 'https://x/a');
    expect(reused).toBe(false);
    await flush();
    await promise;
    expect(calls.length).toBe(2);
  });

  test('requests are strictly serialized (never concurrent)', async () => {
    const { fetcher, flush, maxActive, calls } = setup();
    const a = fetcher.get('a', 'https://x/a').promise;
    const b = fetcher.get('b', 'https://x/b').promise;
    const c = fetcher.get('c', 'https://x/c').promise;
    await flush();
    await Promise.all([a, b, c]);
    expect(calls).toEqual(['https://x/a', 'https://x/b', 'https://x/c']);
    expect(maxActive()).toBe(1);
  });

  test('no prefetch while anything is queued', async () => {
    const { fetcher, flush } = setup();
    const nav = fetcher.get('a', 'https://x/a').promise;
    expect(fetcher.prefetch('b', 'https://x/b')).toBe(false);
    await flush();
    await nav;
    await flush();
    expect(fetcher.prefetch('b', 'https://x/b')).toBe(true);
  });

  test('a login redirect pauses prefetch for the rest of the document', async () => {
    const { fetcher, flush } = setup({
      respond: (url) => makeResponse(url, { redirected: true, finalUrl: 'https://x/lectio/94/login.aspx' }),
    });
    const p = fetcher.get('a', 'https://x/a').promise;
    await flush();
    await p;
    expect(fetcher.isPrefetchPaused).toBe(true);
    expect(fetcher.prefetch('b', 'https://x/b')).toBe(false);
  });

  test('HTTP errors also pause prefetch', async () => {
    const { fetcher, flush } = setup({ respond: (url) => makeResponse(url, { status: 503 }) });
    const p = fetcher.get('a', 'https://x/a').promise;
    await flush();
    await p;
    expect(fetcher.isPrefetchPaused).toBe(true);
  });

  test('no prefetch when the session cookie is missing or stale', () => {
    expect(setup({ cookie: () => '' }).fetcher.prefetch('a', 'https://x/a')).toBe(false);
    const stale = `LastAuthenticatedPageLoad2=${NOW - SESSION_STALE_MS - 1}`;
    expect(setup({ cookie: () => stale }).fetcher.prefetch('a', 'https://x/a')).toBe(false);
  });
});

describe('isSessionPossiblyStale', () => {
  test('parses LastAuthenticatedPageLoad2', () => {
    expect(isSessionPossiblyStale(`a=1; LastAuthenticatedPageLoad2=${NOW - 1000}`, NOW)).toBe(false);
    expect(isSessionPossiblyStale(`LastAuthenticatedPageLoad2=${NOW - SESSION_STALE_MS - 5}`, NOW)).toBe(true);
    expect(isSessionPossiblyStale('', NOW)).toBe(true);
    expect(isSessionPossiblyStale('XLastAuthenticatedPageLoad2=5', NOW)).toBe(true);
  });
});
