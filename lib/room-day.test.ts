import { beforeEach, describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomParser } from 'linkedom';
import {
  freeLongestRank,
  hourTicks,
  markerPercent,
  mergeBookings,
  roomStatusAt,
  snapToStep,
  stepSchoolDay,
  stripSegments,
  stripWindow,
  timeOptions,
  type Booking,
} from './room-day';
import {
  buildRoomWeekUrl,
  clearRoomWeekCache,
  fetchRoomWeek,
  getCachedRoomWeek,
  isRoomSchedulePage,
  parseRoomWeek,
} from './lokaler-occupancy';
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
const b = (from: string, to: string, extra: Partial<Booking> = {}): Booking => ({ start: t(from), end: t(to), ...extra });

describe('mergeBookings', () => {
  test('bookings less than 10 min apart become one busy stretch', () => {
    const stretches = mergeBookings([b('10:00', '11:40'), b('08:10', '09:50'), b('12:10', '13:00')]);
    // 09:50 → 10:00 is a 10-minute break: not merged (< 10 only).
    expect(stretches.map((s) => [s.start, s.end])).toEqual([[t('08:10'), t('09:50')], [t('10:00'), t('11:40')], [t('12:10'), t('13:00')]]);
    const tight = mergeBookings([b('08:10', '09:50'), b('09:55', '11:35'), b('11:35', '12:00')]);
    expect(tight.map((s) => [s.start, s.end, s.bookings.length])).toEqual([[t('08:10'), t('12:00'), 3]]);
  });

  test('overlaps merge, cancelled and broken bookings are dropped', () => {
    const stretches = mergeBookings([
      b('08:00', '10:00'),
      b('09:00', '09:30'),
      b('10:30', '11:00', { cancelled: true }),
      { start: 700, end: 690 },
      { start: Number.NaN, end: 800 },
    ]);
    expect(stretches.map((s) => [s.start, s.end])).toEqual([[t('08:00'), t('10:00')]]);
  });
});

describe('roomStatusAt', () => {
  const stretches = mergeBookings([b('08:10', '09:50'), b('09:55', '11:35'), b('12:30', '14:00')]);

  test('busy until the end of the merged stretch', () => {
    expect(roomStatusAt(stretches, t('09:52'))).toMatchObject({ kind: 'busy', until: t('11:35') });
    expect(roomStatusAt(stretches, t('08:10'))).toMatchObject({ kind: 'busy', until: t('11:35') });
  });

  test('free until the next booking', () => {
    expect(roomStatusAt(stretches, t('07:30'))).toEqual({ kind: 'free', until: t('08:10') });
    expect(roomStatusAt(stretches, t('11:35'))).toEqual({ kind: 'free', until: t('12:30') });
  });

  test('free for the rest of the day after the last booking, and on an empty day', () => {
    expect(roomStatusAt(stretches, t('14:00'))).toEqual({ kind: 'free-rest' });
    expect(roomStatusAt([], t('10:00'))).toEqual({ kind: 'free-rest' });
  });

  test('"Ledig længst" ranks rest-of-day, then longest free, then soonest free busy rooms', () => {
    const at = t('10:00');
    const ranks = [
      freeLongestRank({ kind: 'busy', until: t('12:00'), stretch: stretches[0] }, at),
      freeLongestRank({ kind: 'free', until: t('10:30') }, at),
      freeLongestRank({ kind: 'free-rest' }, at),
      freeLongestRank({ kind: 'busy', until: t('10:20'), stretch: stretches[0] }, at),
      freeLongestRank({ kind: 'free', until: t('13:00') }, at),
    ];
    const order = ranks.map((r, i) => [r, i] as const).sort((x, y) => y[0] - x[0]).map(([, i]) => i);
    expect(order).toEqual([2, 4, 1, 3, 0]);
  });
});

describe('strip geometry', () => {
  test('08–17 by default, widened to whole hours for early/late bookings', () => {
    expect(stripWindow([])).toEqual({ start: t('08:00'), end: t('17:00') });
    expect(stripWindow(mergeBookings([b('07:45', '08:30'), b('18:10', '19:20')]))).toEqual({ start: t('07:00'), end: t('20:00') });
  });

  test('segments are clipped percentages, the marker is null outside the window', () => {
    const window = { start: t('08:00'), end: t('17:00') };
    const segs = stripSegments(mergeBookings([b('08:00', '12:30'), b('16:00', '18:00')]), window);
    expect(segs[0].left).toBe(0);
    expect(segs[0].width).toBeCloseTo(50, 5);
    expect(segs[1].left + segs[1].width).toBeCloseTo(100, 5);
    expect(markerPercent(t('12:30'), window)).toBeCloseTo(50, 5);
    expect(markerPercent(t('07:00'), window)).toBeNull();
    expect(hourTicks(window)).toHaveLength(8);
  });

  test('time picker steps and snapping', () => {
    const options = timeOptions();
    expect(options[0]).toBe(t('07:00'));
    expect(options[1] - options[0]).toBe(15);
    expect(options[options.length - 1]).toBe(t('18:00'));
    expect(snapToStep(t('10:01'))).toBe(t('10:15'));
    expect(snapToStep(t('10:15'))).toBe(t('10:15'));
    expect(snapToStep(t('05:00'))).toBe(t('07:00'));
    expect(snapToStep(t('22:00'))).toBe(t('18:00'));
  });

  test('day stepping skips weekends', () => {
    const friday = new Date(2026, 11, 18);
    expect(stepSchoolDay(friday, 1).getDate()).toBe(21);
    expect(stepSchoolDay(new Date(2026, 11, 21), -1).getDate()).toBe(18);
    expect(stepSchoolDay(new Date(2026, 11, 19), 1).getDay()).toBe(1);
  });
});

// ── Room week parsing (synthetic SkemaNy, no real data) ─────────────────

const ROOM = 'type=lokale&amp;nosubnav=1&amp;id=555';
const roomWeek = (owner = ROOM, cancelled = false) => weekHtml([
  { date: WEEK[0], from: '08:10', to: '09:50' },
  { date: WEEK[0], from: '09:55', to: '11:35', cls: cancelled ? 's2cancelled' : '' },
  { date: WEEK[2], from: '12:00', to: '13:30' },
], { ownerParam: owner });

describe('room week', () => {
  beforeEach(() => {
    session.clear();
    clearRoomWeekCache();
  });

  test('url and identity guard', () => {
    expect(buildRoomWeekUrl('https://www.lectio.dk', '999', '555', '512026'))
      .toBe('https://www.lectio.dk/lectio/999/SkemaNy.aspx?type=lokale&nosubnav=1&id=555&week=512026');
    expect(isRoomSchedulePage(roomWeek(), '555')).toBe(true);
    expect(isRoomSchedulePage(roomWeek(), '55')).toBe(false);
    expect(isRoomSchedulePage(roomWeek('elevid=555'), '555')).toBe(false);
    expect(isRoomSchedulePage(roomWeek(), '5 5')).toBe(false);
  });

  test('parses bookings per day, keeps cancelled flags', async () => {
    const result = await parseRoomWeek(docFrom(roomWeek(ROOM, true)), '555', WEEK[0]);
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.days[WEEK[0]].map((x) => [x.start, x.end, !!x.cancelled])).toEqual([[t('08:10'), t('09:50'), false], [t('09:55'), t('11:35'), true]]);
    expect(result.days[WEEK[2]]).toHaveLength(1);
    expect(result.days[WEEK[1]]).toBeUndefined();
  });

  test('another page or week is refused', async () => {
    expect((await parseRoomWeek(docFrom(roomWeek('elevid=10000000001')), '555', WEEK[0])).kind).toBe('not-allowed');
    expect((await parseRoomWeek(docFrom(roomWeek()), '555', '2027-01-06')).kind).toBe('wrong-week');
    // Saturday of the same week still counts (Lectio hides empty weekends).
    expect((await parseRoomWeek(docFrom(roomWeek()), '555', '2026-12-19')).kind).toBe('ok');
  });

  test('fetch goes through the injected queue once, then the session cache', async () => {
    const calls: Array<[string, string]> = [];
    const fetcher = async (url: string, lane: string) => {
      calls.push([url, lane]);
      return new Response(roomWeek(), { status: 200 });
    };
    const date = new Date(2026, 11, 14, 10, 0);
    const first = await fetchRoomWeek('999', '555', date, { fetcher, origin: 'https://www.lectio.dk', now: date });
    expect(first.kind).toBe('ok');
    expect(calls).toEqual([['https://www.lectio.dk/lectio/999/SkemaNy.aspx?type=lokale&nosubnav=1&id=555&week=512026', 'background']]);
    await fetchRoomWeek('999', '555', new Date(2026, 11, 16), { fetcher, origin: 'https://www.lectio.dk', now: date });
    expect(calls).toHaveLength(1);
    expect(getCachedRoomWeek('999', '555', date)?.[WEEK[0]]).toHaveLength(2);
  });

  test('redirects and login pages pause instead of caching an empty room', async () => {
    const date = new Date(2026, 11, 14);
    const redirect = await fetchRoomWeek('999', '555', date, {
      origin: 'https://www.lectio.dk',
      fetcher: async () => new Response('', { status: 302 }),
    });
    expect(redirect.kind).toBe('paused');
    expect(getCachedRoomWeek('999', '555', date)).toBeNull();
  });
});
