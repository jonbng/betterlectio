import { afterEach, describe, expect, test } from 'bun:test';
import { fetchLectioPage } from './engine';
import { resetLectioQueue } from '../lectio-fetch';
import { extractScheduleWeek, isLoginHtml, pageElevId, parseHtml } from './parse';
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

describe('extractScheduleWeek brick times', () => {
  const cell = (date: string, tip: string, id: string) =>
    `<td data-date="${date}"><a class="s2skemabrik s2brik" data-brikid="${id}" data-tooltip="${tip}" href="/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1"></a></td>`;
  const week = (cells: string) =>
    parseHtml(`<table class="s2skema"><tr>${cells}${['2026-12-17', '2026-12-18'].map((d) => `<td data-date="${d}"></td>`).join('')}</tr></table>`);

  test('parses same-day and multi-day tooltip times', () => {
    const doc = week(
      cell('2026-12-14', 'Matematik\n14/12-2026 8:10 til 9:50\nHold: 1x MA', 'ABS1')
      + cell('2026-12-15', 'Ekskursion\n15/12-2026 08:00 til 16/12-2026 16:00\nHold: 2x', 'ABS2')
      + `<td data-date="2026-12-16"></td>`,
    );
    const result = extractScheduleWeek(doc, 'https://www.lectio.dk');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byKey = Object.fromEntries(result.items.lessons.map((l) => [l.key, l]));
    expect(byKey.ABS1).toMatchObject({ start: '08:10', end: '09:50' });
    expect(byKey.ABS2).toMatchObject({ date: '2026-12-15', start: '08:00', end: '23:59' });
  });
});
