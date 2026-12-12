import { afterEach, describe, expect, test } from 'bun:test';
import { fetchLectioPage } from './engine';
import { resetLectioQueue } from '../lectio-fetch';
import { isLoginHtml, pageElevId, parseHtml } from './parse';
import { parseHTML } from 'linkedom';
import { setHtmlParser } from './parse';

setHtmlParser((html) => parseHTML(html).document as unknown as Document);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function mockFetch(make: () => Response) {
  resetLectioQueue({ pageSettled: async () => {} }); // fresh queue: no pause/cache carried between cases
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => { calls.push(init); return make(); }) as typeof fetch;
  return calls;
}

describe('page classification', () => {
  test('login markers', () => {
    expect(isLoginHtml('<input name="m$Content$username">')).toBe(true);
    expect(isLoginHtml('<input id="m_Content_password">')).toBe(true);
    expect(isLoginHtml('<h1>Loginvælger</h1>')).toBe(true);
    expect(isLoginHtml('<form method="post" action="./login.aspx?prevurl=x">')).toBe(true);
    expect(isLoginHtml('<form method="post" action="./SkemaNy.aspx"><a href="/lectio/94/logout.aspx">')).toBe(false);
  });

  test('elevid from the start-url meta', () => {
    expect(pageElevId(parseHtml('<head><meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=123"></head>'))).toBe('123');
    expect(pageElevId(parseHtml('<p>no meta</p>'))).toBeNull();
  });
});

describe('fetchLectioPage', () => {
  test('GET with cookies, no redirect following, no cache', async () => {
    const calls = mockFetch(() => new Response('<html></html>', { status: 200 }));
    expect(await fetchLectioPage('https://www.lectio.dk/lectio/94/SkemaNy.aspx')).toEqual({ kind: 'ok', html: '<html></html>' });
    expect(calls[0]).toMatchObject({ method: 'GET', credentials: 'include', redirect: 'manual', cache: 'no-store' });
    expect(calls[0].body).toBeUndefined();
  });

  test('redirects and login pages mean logged out', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: '/lectio/94/login.aspx' } }));
    expect((await fetchLectioPage('https://x/')).kind).toBe('logged-out');
    mockFetch(() => new Response('<input name="m$Content$username">', { status: 200 }));
    expect((await fetchLectioPage('https://x/')).kind).toBe('logged-out');
  });

  test('5xx/429/network are transient; other errors are not', async () => {
    mockFetch(() => new Response('', { status: 503 }));
    expect(await fetchLectioPage('https://x/')).toEqual({ kind: 'error', reason: 'http_503', transient: true });
    mockFetch(() => new Response('', { status: 429 }));
    expect(await fetchLectioPage('https://x/')).toMatchObject({ transient: true });
    mockFetch(() => new Response('', { status: 404 }));
    expect(await fetchLectioPage('https://x/')).toEqual({ kind: 'error', reason: 'http_404', transient: false });
    resetLectioQueue({ pageSettled: async () => {} });
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    expect(await fetchLectioPage('https://x/')).toEqual({ kind: 'error', reason: 'network', transient: true });
  });
});
