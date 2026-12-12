import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { toLocalISODate } from '@/lib/local-date';
import {
  addDays,
  calendarDaysBetween,
  countdownDays,
  danishSchoolHolidays,
  describeTargetDay,
  easterSunday,
  findNextSchoolDay,
  getTonightBaseDay,
  isCountdownExpired,
  isDeadlineForTonight,
  isEveningMode,
  parseLocalISODate,
  type DayKnowledgeLookup,
} from './dates';

// Pin the zone so DST cases are real regardless of the CI machine.
const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

const iso = (d: Date) => toLocalISODate(d);
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const next = (now: Date, k?: DayKnowledgeLookup) => iso(findNextSchoolDay(now, k));

describe('getTonightBaseDay', () => {
  test('before 05:00 the night still belongs to today', () => {
    expect(iso(getTonightBaseDay(at(2026, 12, 15, 0, 30)))).toBe('2026-12-15');
    expect(iso(getTonightBaseDay(at(2026, 12, 15, 4, 59)))).toBe('2026-12-15');
  });
  test('from 05:00 the list targets tomorrow', () => {
    expect(iso(getTonightBaseDay(at(2026, 12, 15, 5, 0)))).toBe('2026-12-16');
    expect(iso(getTonightBaseDay(at(2026, 12, 15, 22)))).toBe('2026-12-16');
  });
});

describe('findNextSchoolDay', () => {
  test('weekday evening targets the next day', () => {
    expect(next(at(2026, 12, 14, 19))).toBe('2026-12-15'); // Mon → Tue
    expect(next(at(2026, 12, 17, 19))).toBe('2026-12-18'); // Thu → Fri
  });

  test('Friday and Saturday evenings target Monday (week rollover)', () => {
    expect(next(at(2026, 12, 11, 18))).toBe('2026-12-14'); // Fri
    expect(next(at(2026, 12, 12, 18))).toBe('2026-12-14'); // Sat
    expect(next(at(2026, 12, 13, 10))).toBe('2026-12-14'); // Sun morning
    expect(next(at(2026, 12, 13, 23, 30))).toBe('2026-12-14'); // Sun night
  });

  test('after midnight on a school day the target is that same day', () => {
    expect(next(at(2026, 12, 15, 1))).toBe('2026-12-15'); // Tue 01:00
    expect(next(at(2026, 12, 14, 3))).toBe('2026-12-14'); // Mon 03:00
  });

  test('after midnight on Saturday the target is still Monday', () => {
    expect(next(at(2026, 12, 12, 2))).toBe('2026-12-14');
  });

  test('skips Christmas public holidays', () => {
    // Wed 23/12 evening: 24 (Thu) and 25 (Fri) are holidays, then weekend.
    expect(next(at(2026, 12, 23, 20))).toBe('2026-12-28');
  });

  test('rolls over the year and skips New Year’s Day', () => {
    // Wed 30/12 → 31/12 (closed) → 1/1 (holiday) → weekend → Mon 4/1.
    expect(next(at(2026, 12, 30, 20))).toBe('2027-01-04');
  });

  test('skips the Easter block', () => {
    expect(iso(easterSunday(2027))).toBe('2027-03-28');
    // Wed 24/3 → Skærtorsdag, Langfredag, weekend, 2. påskedag → Tue 30/3.
    expect(next(at(2027, 3, 24, 20))).toBe('2027-03-30');
  });

  test('skips Kristi himmelfart and 2. pinsedag', () => {
    expect(iso(easterSunday(2026))).toBe('2026-04-05');
    expect(next(at(2026, 5, 13, 20))).toBe('2026-05-15'); // Himmelfart Thu 14/5
    expect(next(at(2026, 5, 22, 20))).toBe('2026-05-26'); // 2. pinsedag Mon 25/5
  });

  test('Store bededag is no longer a holiday', () => {
    expect(danishSchoolHolidays(2023).has('2023-05-05')).toBe(true);
    expect(danishSchoolHolidays(2026).has('2026-05-01')).toBe(false);
  });

  test('schedule knowledge skips empty days (school holidays, all cancelled)', () => {
    const knowledge: DayKnowledgeLookup = (d) =>
      d >= '2027-02-15' && d <= '2027-02-19' ? 'empty' : undefined; // vinterferie
    expect(next(at(2027, 2, 12, 18), knowledge)).toBe('2027-02-22');
  });

  test('schedule knowledge accepts a day with lessons even on a weekend', () => {
    const knowledge: DayKnowledgeLookup = (d) => (d === '2026-12-12' ? 'lessons' : undefined);
    expect(next(at(2026, 12, 11, 18), knowledge)).toBe('2026-12-12');
  });

  test('schedule knowledge overrides the holiday table', () => {
    const knowledge: DayKnowledgeLookup = (d) => (d === '2026-12-31' ? 'lessons' : undefined);
    expect(next(at(2026, 12, 30, 18), knowledge)).toBe('2026-12-31');
  });

  test('a month of known-empty days falls back to the next weekday', () => {
    expect(next(at(2026, 7, 3, 18), () => 'empty')).toBe('2026-07-06');
  });
});

describe('DST', () => {
  test('spring forward weekend (29/3 2026) still lands on Monday', () => {
    expect(next(at(2026, 3, 27, 18))).toBe('2026-03-30');
    expect(next(at(2026, 3, 29, 23, 30))).toBe('2026-03-30');
  });

  test('fall back weekend (25/10 2026) still lands on Monday', () => {
    expect(next(at(2026, 10, 23, 18))).toBe('2026-10-26');
    expect(next(at(2026, 10, 25, 23, 30))).toBe('2026-10-26');
  });

  test('calendar day maths ignores the 23 h / 25 h days', () => {
    expect(calendarDaysBetween(at(2026, 3, 28, 23, 30), at(2026, 3, 30, 0, 15))).toBe(2);
    expect(calendarDaysBetween(at(2026, 10, 24, 23, 30), at(2026, 10, 26, 0, 15))).toBe(2);
    expect(iso(addDays(at(2026, 3, 28, 0, 0), 1))).toBe('2026-03-29');
    expect(iso(addDays(at(2026, 10, 25, 0, 0), 1))).toBe('2026-10-26');
  });

  test('countdown across a DST switch counts calendar days', () => {
    expect(countdownDays(at(2026, 10, 20, 22), at(2026, 10, 27, 8))).toBe(7);
    expect(countdownDays(at(2026, 3, 25, 1), at(2026, 4, 1, 23))).toBe(7);
  });
});

describe('isEveningMode', () => {
  test('evening from 15:00 until the 05:00 rollover', () => {
    expect(isEveningMode(at(2026, 12, 14, 14, 59))).toBe(false);
    expect(isEveningMode(at(2026, 12, 14, 15, 0))).toBe(true);
    expect(isEveningMode(at(2026, 12, 14, 23, 59))).toBe(true);
    expect(isEveningMode(at(2026, 12, 15, 4, 59))).toBe(true);
    expect(isEveningMode(at(2026, 12, 15, 5, 0))).toBe(false);
  });
});

describe('describeTargetDay', () => {
  test('names the target relative to now', () => {
    expect(describeTargetDay(at(2026, 12, 15, 1), at(2026, 12, 15, 0)).kind).toBe('today');
    expect(describeTargetDay(at(2026, 12, 14, 19), at(2026, 12, 15, 0)).kind).toBe('tomorrow');
    expect(describeTargetDay(at(2026, 12, 11, 19), at(2026, 12, 14, 0)).kind).toBe('weekday');
    expect(describeTargetDay(at(2026, 12, 23, 19), at(2027, 1, 4, 0)).kind).toBe('date');
  });
});

describe('isDeadlineForTonight', () => {
  const friday = at(2026, 12, 11, 18);
  const monday = at(2026, 12, 14, 0);

  test('includes deadlines within 48 h', () => {
    expect(isDeadlineForTonight(at(2026, 12, 13, 17), friday, monday)).toBe(true);
  });
  test('includes a Sunday-night deadline on Friday when the target is Monday', () => {
    expect(isDeadlineForTonight(at(2026, 12, 13, 23, 59), friday, monday)).toBe(true);
  });
  test('includes deadlines before the target day ends, even beyond 48 h', () => {
    expect(isDeadlineForTonight(at(2026, 12, 14, 20), friday, monday)).toBe(true);
  });
  test('excludes later deadlines and passed ones', () => {
    expect(isDeadlineForTonight(at(2026, 12, 15, 8), friday, monday)).toBe(false);
    expect(isDeadlineForTonight(at(2026, 12, 11, 17), friday, monday)).toBe(false);
    expect(isDeadlineForTonight(new Date(Number.NaN), friday, monday)).toBe(false);
  });
});

describe('countdowns', () => {
  test('counts down and expires the day after', () => {
    const date = at(2027, 3, 5, 0);
    expect(countdownDays(at(2027, 3, 4, 23), date)).toBe(1);
    expect(countdownDays(at(2027, 3, 5, 23, 59), date)).toBe(0);
    expect(isCountdownExpired(at(2027, 3, 5, 23, 59), date)).toBe(false);
    expect(isCountdownExpired(at(2027, 3, 6, 0, 1), date)).toBe(true);
  });
  test('counts across the year boundary', () => {
    expect(countdownDays(at(2026, 12, 12), at(2027, 1, 4))).toBe(23);
  });
});

describe('parseLocalISODate', () => {
  test('parses local dates and rejects invalid ones', () => {
    expect(iso(parseLocalISODate('2026-12-14')!)).toBe('2026-12-14');
    expect(parseLocalISODate('2026-02-30')).toBeNull();
    expect(parseLocalISODate('14/12-2026')).toBeNull();
  });
});
