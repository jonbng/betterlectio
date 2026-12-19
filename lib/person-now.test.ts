import { beforeEach, describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomParser } from 'linkedom';
import {
  buildPersonWeekUrl,
  clearPersonNowCache,
  fetchPersonDay,
  getCachedPersonDay,
  parsePersonWeek,
  personDayFromWeek,
  personNowAt,
  personTargetFromCardId,
  stripLessons,
  type NowLesson,
  type PersonDay,
} from './person-now';
import { WEEK, docFrom, weekHtml } from './schedule-extras.fixture';

if (typeof (globalThis as any).DOMParser === 'undefined') {
  Object.defineProperty(globalThis, 'DOMParser', { value: LinkedomParser, configurable: true, writable: true });
}
const session = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  writable: true,
  value: {
    get length() { return session.size; },
    key: (i: number) => Array.from(session.keys())[i] ?? null,
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => { session.set(k, v); },
    removeItem: (k: string) => { session.delete(k); },
  },
});

const t = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const lesson = (from: string, to: string, title = 'Ma', extra: Partial<NowLesson> = {}): NowLesson =>
  ({ start: t(from), end: t(to), title, room: '204', cancelled: false, ...extra });
const day = (lessons: NowLesson[], weekHasLessons = true): PersonDay => ({ date: '2026-12-16', lessons, weekHasLessons });

describe('personNowAt', () => {
  const d = day([lesson('08:10', '09:50', 'Da', { room: '101' }), lesson('10:00', '11:10'), lesson('12:15', '13:45', 'En')]);

  test('in a lesson: subject, room and end time', () => {
    expect(personNowAt(d, t('10:30'), true)).toMatchObject({ kind: 'in-lesson', until: t('11:10'), lesson: { title: 'Ma', room: '204' } });
  });

  test('between lessons: free until the next one', () => {
    expect(personNowAt(d, t('11:30'), true)).toMatchObject({ kind: 'free-until', until: t('12:15') });
    // The 10-minute break at 09:50 is also "free until".
    expect(personNowAt(d, t('09:55'), true)).toMatchObject({ kind: 'free-until', until: t('10:00') });
  });

  test('before the first lesson and after the last', () => {
    expect(personNowAt(d, t('07:30'), true)).toMatchObject({ kind: 'before-school', from: t('08:10') });
    expect(personNowAt(d, t('13:45'), true)).toEqual({ kind: 'done' });
  });

  test('a double lesson of the same subject reads as one block', () => {
    const dbl = day([lesson('08:10', '09:00'), lesson('09:05', '09:55'), lesson('10:30', '11:00', 'Fy')]);
    expect(personNowAt(dbl, t('08:30'), true)).toMatchObject({ kind: 'in-lesson', until: t('09:55') });
  });

  test('cancelled lessons are free time', () => {
    const c = day([lesson('08:10', '09:50', 'Da', { cancelled: true }), lesson('10:00', '11:00')]);
    expect(personNowAt(c, t('08:30'), true)).toMatchObject({ kind: 'before-school', from: t('10:00') });
    expect(stripLessons(c)).toHaveLength(1);
  });

  test('no lessons today but some this week: not at school; weekend: nothing', () => {
    expect(personNowAt(day([]), t('10:00'), true)).toEqual({ kind: 'not-at-school' });
    expect(personNowAt(day([lesson('08:00', '09:00', 'Ma', { cancelled: true })]), t('10:00'), true)).toEqual({ kind: 'not-at-school' });
    expect(personNowAt(day([]), t('10:00'), false)).toBeNull();
  });

  test('blocked or empty week shows nothing', () => {
    expect(personNowAt(null, t('10:00'), true)).toBeNull();
    expect(personNowAt(day([], false), t('10:00'), true)).toBeNull();
  });
});

describe('identity and week parsing', () => {
  beforeEach(() => {
    session.clear();
    clearPersonNowCache();
  });

  test('card ids map to students and teachers only', () => {
    expect(personTargetFromCardId('S123')).toEqual({ param: 'elevid', id: '123' });
    expect(personTargetFromCardId('T45')).toEqual({ param: 'laererid', id: '45' });
    expect(personTargetFromCardId('SC123')).toBeNull();
    expect(personTargetFromCardId('L5')).toBeNull();
    expect(buildPersonWeekUrl('https://www.lectio.dk', '999', { param: 'laererid', id: '45' }, new Date(2026, 11, 16)))
      .toBe('https://www.lectio.dk/lectio/999/SkemaNy.aspx?type=laerer&laererid=45&week=512026');
  });

  const theirWeek = (owner = 'elevid=10000000002') => weekHtml([
    { date: WEEK[2], from: '08:10', to: '09:50' },
    { date: WEEK[3], from: '10:00', to: '11:40' },
  ], { ownerParam: owner });

  test('keeps only the requested day and the week flag', async () => {
    const result = await parsePersonWeek(docFrom(theirWeek()), { param: 'elevid', id: '10000000002' }, WEEK[2]);
    expect(result).toMatchObject({ kind: 'ok', day: { date: WEEK[2], weekHasLessons: true } });
    if (result.kind === 'ok') expect(result.day.lessons).toEqual([{ start: t('08:10'), end: t('09:50'), title: '1a Ma', room: '101', cancelled: false }]);
    const monday = await parsePersonWeek(docFrom(theirWeek()), { param: 'elevid', id: '10000000002' }, WEEK[0]);
    expect(monday).toMatchObject({ kind: 'ok', day: { lessons: [], weekHasLessons: true } });
  });

  test('name protection: a page that is not their schedule is hidden', async () => {
    // Lectio showed the viewer's own week (or a redirect) instead.
    const own = await parsePersonWeek(docFrom(theirWeek('elevid=10000000001')), { param: 'elevid', id: '10000000002' }, WEEK[2]);
    expect(own.kind).toBe('hidden');
    const noTable = await parsePersonWeek(docFrom('<html><body><a href="?elevid=10000000002&amp;x=1">x</a>Skemaet er ikke tilgængeligt</body></html>'), { param: 'elevid', id: '10000000002' }, WEEK[2]);
    expect(noTable.kind).toBe('hidden');
  });

  test('an empty week parses to weekHasLessons=false (UI shows nothing)', async () => {
    const empty = await parsePersonWeek(docFrom(weekHtml([], { ownerParam: 'elevid=10000000002' })), { param: 'elevid', id: '10000000002' }, WEEK[2]);
    expect(empty).toMatchObject({ kind: 'ok', day: { weekHasLessons: false } });
    if (empty.kind === 'ok') expect(personNowAt(empty.day, t('10:00'), true)).toBeNull();
  });

  test('one request per person, then cached for the session (hidden too)', async () => {
    const now = new Date(2026, 11, 16, 9, 0);
    let calls = 0;
    const fetcher = async () => { calls++; return new Response(theirWeek(), { status: 200 }); };
    const a = await fetchPersonDay('999', 'S10000000002', { fetcher, now, origin: 'https://www.lectio.dk' });
    expect(a.kind).toBe('ok');
    await fetchPersonDay('999', 'S10000000002', { fetcher, now, origin: 'https://www.lectio.dk' });
    expect(calls).toBe(1);
    expect(getCachedPersonDay('999', 'S10000000002', now)).toMatchObject({ date: '2026-12-16' });

    const blocked = await fetchPersonDay('999', 'S10000000003', { fetcher, now, origin: 'https://www.lectio.dk' });
    expect(blocked.kind).toBe('hidden');
    await fetchPersonDay('999', 'S10000000003', { fetcher, now, origin: 'https://www.lectio.dk' });
    expect(calls).toBe(2);
    expect(getCachedPersonDay('999', 'S10000000003', now)).toBe('hidden');
  });

  test('classes and rooms never fetch', async () => {
    let calls = 0;
    const fetcher = async () => { calls++; return new Response('', { status: 200 }); };
    expect((await fetchPersonDay('999', 'SC1', { fetcher })).kind).toBe('hidden');
    expect(calls).toBe(0);
  });

  test('personDayFromWeek ignores all-day rows', () => {
    const d = personDayFromWeek([
      { lesson_key: 'a', lesson_date: '2026-12-16', start_time: '', end_time: '', title: 'Ekskursion', teacher: null, room: null, status: 'normal', notes: null, homework: null },
    ], '2026-12-16');
    expect(d).toEqual({ date: '2026-12-16', lessons: [], weekHasLessons: false });
  });
});
