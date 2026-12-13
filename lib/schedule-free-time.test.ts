import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  busyIntervals,
  combineDaySpanLookups,
  dayBounds,
  formatClock,
  freeGaps,
  lookupFromMap,
  nextSchoolDay,
  parseClock,
  sharedFreeTime,
  type DaySpan,
} from './schedule-free-time';

const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

const L = (from: string, to: string, extra: Partial<DaySpan> = {}): DaySpan => ({
  start: parseClock(from)!,
  end: parseClock(to)!,
  ...extra,
});

describe('busy time and gaps', () => {
  test('merges overlapping and touching lessons', () => {
    expect(busyIntervals([L('10:00', '11:00'), L('08:00', '09:30'), L('09:30', '10:15')])).toEqual([
      { start: 480, end: 660 },
    ]);
  });

  test('a gap of 30+ minutes between lessons is a free period; breaks are not', () => {
    const day = [L('08:10', '09:40'), L('09:55', '11:25'), L('12:10', '13:40'), L('14:30', '15:30')];
    expect(freeGaps(day)).toEqual([
      { start: parseClock('11:25')!, end: parseClock('12:10')! },
      { start: parseClock('13:40')!, end: parseClock('14:30')! },
    ]);
  });

  test('cancelled and hidden lessons count as free', () => {
    const day = [L('08:10', '09:40'), L('09:55', '11:25', { cancelled: true }), L('11:40', '13:10', { hidden: true }), L('13:30', '15:00')];
    expect(freeGaps(day)).toEqual([{ start: parseClock('09:40')!, end: parseClock('13:30')! }]);
    expect(dayBounds(day)).toEqual({ start: parseClock('08:10')!, end: parseClock('15:00')! });
  });

  test('time before the first and after the last lesson is not a free period', () => {
    expect(freeGaps([L('10:00', '11:00')])).toEqual([]);
    expect(dayBounds([L('10:00', '11:00', { cancelled: true })])).toBeNull();
  });

  test('ignores broken intervals', () => {
    expect(busyIntervals([{ start: 600, end: 590 }, { start: Number.NaN, end: 700 }])).toEqual([]);
  });
});

describe('sharedFreeTime', () => {
  test('free only when neither has a lesson', () => {
    const mine = [L('08:10', '09:40'), L('11:00', '12:30'), L('13:00', '14:00')];
    const theirs = [L('08:10', '09:40'), L('09:55', '10:30'), L('13:00', '15:30')];
    const shared = sharedFreeTime(mine, theirs);
    expect(shared.gaps).toEqual([
      { start: parseClock('10:30')!, end: parseClock('11:00')! },
      { start: parseClock('12:30')!, end: parseClock('13:00')! },
    ]);
    expect(shared.bothFreeFrom).toBe(parseClock('15:30'));
  });

  test('someone without lessons is free all day', () => {
    const mine = [L('08:00', '09:00'), L('10:00', '11:00')];
    expect(sharedFreeTime(mine, []).gaps).toEqual([{ start: 540, end: 600 }]);
    expect(sharedFreeTime([], []).bothFreeFrom).toBeNull();
  });
});

describe('clock helpers', () => {
  test('format and parse', () => {
    expect(formatClock(495)).toBe('08:15');
    expect(formatClock(0)).toBe('00:00');
    expect(parseClock('8:05')).toBe(485);
    expect(parseClock('24:00')).toBeNull();
    expect(parseClock('')).toBeNull();
  });
});

describe('nextSchoolDay', () => {
  const thu = new Date(2026, 11, 17, 18, 0); // Thursday 17 Dec 2026
  const fri = new Date(2026, 11, 18, 12, 0);

  test('tomorrow with first start and last end', () => {
    const days = new Map<string, DaySpan[]>([['2026-12-18', [L('08:15', '09:45'), L('14:00', '15:30'), L('16:00', '17:00', { cancelled: true })]]]);
    expect(nextSchoolDay(lookupFromMap(days), thu)).toEqual({
      date: '2026-12-18', isTomorrow: true, start: parseClock('08:15')!, end: parseClock('15:30')!,
    });
  });

  test('on Friday it reads Monday, skipping an unknown weekend', () => {
    const days = new Map<string, DaySpan[]>([['2026-12-21', [L('09:55', '13:10')]]]);
    expect(nextSchoolDay(lookupFromMap(days), fri)).toMatchObject({ date: '2026-12-21', isTomorrow: false, start: 595 });
  });

  test('a known-empty day is skipped; an unknown weekday stops the search', () => {
    const days = new Map<string, DaySpan[]>([['2026-12-18', []], ['2026-12-21', [L('08:00', '10:00')]]]);
    expect(nextSchoolDay(lookupFromMap(days), thu)?.date).toBe('2026-12-21');
    expect(nextSchoolDay(lookupFromMap(new Map([['2026-12-21', [L('08:00', '10:00')]]])), thu)).toBeNull();
  });

  test('Danish holidays we know nothing about count as free (24–26 Dec)', () => {
    const wed = new Date(2026, 11, 23, 15);
    const days = new Map<string, DaySpan[]>([['2026-12-28', [L('08:00', '12:00')]]]);
    expect(nextSchoolDay(lookupFromMap(days), wed)?.date).toBe('2026-12-28');
  });

  test('respects hidden holds', () => {
    const days = new Map<string, DaySpan[]>([['2026-12-18', [L('08:00', '09:00', { holds: ['Kor'] }), L('10:00', '12:00', { holds: ['1x Ma'] })]]]);
    const hidden = (codes: string[]) => codes.every((c) => c === 'Kor');
    expect(nextSchoolDay(lookupFromMap(days), thu, hidden)?.start).toBe(600);
  });

  test('earlier lookups win', () => {
    const a = lookupFromMap(new Map([['2026-12-18', [L('09:00', '10:00')]]]));
    const b = lookupFromMap(new Map([['2026-12-18', [L('08:00', '10:00')]]]));
    expect(nextSchoolDay(combineDaySpanLookups(a, b), thu)?.start).toBe(540);
  });
});
