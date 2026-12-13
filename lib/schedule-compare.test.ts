import { beforeAll, describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomParser } from 'linkedom';
import {
  buildCompareUrl,
  fetchCompareWeek,
  lessonsByDate,
  parseCompareWeek,
  targetFromDropdownId,
  type CompareTarget,
} from './schedule-compare';
import { WEEK, docFrom, weekHtml } from './schedule-extras.fixture';

beforeAll(() => {
  if (typeof (globalThis as any).DOMParser === 'undefined') {
    Object.defineProperty(globalThis, 'DOMParser', { value: LinkedomParser, configurable: true, writable: true });
  }
});

const student: CompareTarget = { kind: 'elev', id: '10000000002', name: 'Testa Elevsen' };
const teacher: CompareTarget = { kind: 'laerer', id: '30000000001', name: 'Testa Lærersen' };

const theirWeek = (owner = 'elevid=10000000002', head = '') => weekHtml([
  { date: '2026-12-14', from: '08:10', to: '09:50' },
  { date: '2026-12-14', from: '12:00', to: '13:30', cls: 's2cancelled' },
  { date: '2026-12-15', from: '10:00', to: '11:40', cls: 's2changed' },
], { ownerParam: owner, head });

describe('targets and URLs', () => {
  test('only students and teachers', () => {
    expect(targetFromDropdownId('S10000000002', ' Testa ')).toEqual({ kind: 'elev', id: '10000000002', name: 'Testa' });
    expect(targetFromDropdownId('T3', 'X')?.kind).toBe('laerer');
    expect(targetFromDropdownId('SC123', 'klasse')).toBeNull();
    expect(targetFromDropdownId('HE1', 'hold')).toBeNull();
  });

  test('SkemaNy URL for the viewed week', () => {
    expect(buildCompareUrl('https://www.lectio.dk', '999', student, '512026'))
      .toBe('https://www.lectio.dk/lectio/999/SkemaNy.aspx?type=elev&elevid=10000000002&week=512026');
    expect(buildCompareUrl('https://www.lectio.dk', '999', teacher, '012027'))
      .toBe('https://www.lectio.dk/lectio/999/SkemaNy.aspx?type=laerer&laererid=30000000001&week=012027');
  });
});

describe('parseCompareWeek', () => {
  test('parses the requested person\'s lessons with status', async () => {
    const result = await parseCompareWeek(docFrom(theirWeek()), student, WEEK);
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    const byDate = lessonsByDate(result.lessons);
    expect(byDate.get('2026-12-14')!.map((l) => [l.start, l.end, l.cancelled])).toEqual([[490, 590, false], [720, 810, true]]);
    expect(byDate.get('2026-12-15')![0]).toMatchObject({ changed: true, room: '101' });
  });

  test('teacher pages are identified by laererid', async () => {
    const result = await parseCompareWeek(docFrom(theirWeek('laererid=30000000001')), teacher, WEEK);
    expect(result.kind).toBe('ok');
  });

  test('someone else\'s page (name protection / redirect to own schedule) is rejected', async () => {
    const result = await parseCompareWeek(docFrom(theirWeek('elevid=10000000001')), student, WEEK);
    expect(result.kind).toBe('not-allowed');
  });

  test('another week is rejected', async () => {
    const other = weekHtml([], { ownerParam: 'elevid=10000000002', dates: ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'] });
    expect((await parseCompareWeek(docFrom(other), student, WEEK)).kind).toBe('wrong-week');
  });

  test('another school year selected in the session is rejected', async () => {
    const now = new Date(2026, 11, 14);
    const menu = `<select id="s_m_ChooseTerm_term"><option value="2026">2026/27</option><option selected="selected" value="2025">2025/26</option></select>`;
    expect((await parseCompareWeek(docFrom(theirWeek('elevid=10000000002', menu)), student, WEEK, now)).kind).toBe('other-year');
  });
});

describe('fetchCompareWeek', () => {
  const res = (body: string, init: ResponseInit & { url?: string } = {}) => {
    const r = new Response(body, { status: init.status ?? 200, headers: { 'content-type': 'text/html' } });
    if (init.url) Object.defineProperty(r, 'url', { value: init.url });
    return r;
  };

  test('fetches once, then serves the cached week', async () => {
    const urls: string[] = [];
    const fetcher = async (url: string) => { urls.push(url); return res(theirWeek()); };
    const target = { ...student, id: '10000000002' };
    const a = await fetchCompareWeek('998', target, '512026', WEEK, { origin: 'https://www.lectio.dk', fetcher });
    const b = await fetchCompareWeek('998', target, '512026', WEEK, { origin: 'https://www.lectio.dk', fetcher });
    expect(a.kind).toBe('ok');
    expect(b.kind).toBe('ok');
    expect(urls).toEqual(['https://www.lectio.dk/lectio/998/SkemaNy.aspx?type=elev&elevid=10000000002&week=512026']);
  });

  test('login answers and errors are never cached as a week', async () => {
    const login = await fetchCompareWeek('997', student, '512026', WEEK, {
      origin: 'https://www.lectio.dk',
      fetcher: async () => res('<form action="/lectio/997/login.aspx"><input name="m$Content$username"></form>'),
    });
    expect(login.kind).toBe('logged-out');
    const redirected = await fetchCompareWeek('997', student, '512026', WEEK, {
      origin: 'https://www.lectio.dk',
      fetcher: async () => res('', { url: 'https://www.lectio.dk/lectio/997/login.aspx' }),
    });
    expect(redirected.kind).toBe('logged-out');
    const failed = await fetchCompareWeek('997', student, '512026', WEEK, {
      origin: 'https://www.lectio.dk',
      fetcher: async () => res('oops', { status: 503 }),
    });
    expect(failed.kind).toBe('error');
    const thrown = await fetchCompareWeek('997', student, '512026', WEEK, {
      origin: 'https://www.lectio.dk',
      fetcher: async () => { throw new TypeError('network'); },
    });
    expect(thrown.kind).toBe('error');
  });
});
