import { describe, expect, test } from 'bun:test';
import { formatLectioWeekParam, getIsoWeek, getIsoWeekKey, parseLectioWeekParam } from './iso-week';

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe('ISO week helpers', () => {
  test('2025-12-29 is week 1 of 2026', () => {
    expect(getIsoWeek(d(2025, 12, 29))).toEqual({ week: 1, year: 2026 });
    expect(formatLectioWeekParam(d(2025, 12, 29))).toBe('012026');
    expect(getIsoWeekKey(d(2025, 12, 29))).toBe('2026-W01');
  });

  test('2026-01-01 is week 1 of 2026', () => {
    expect(getIsoWeek(d(2026, 1, 1))).toEqual({ week: 1, year: 2026 });
    expect(formatLectioWeekParam(d(2026, 1, 1))).toBe('012026');
  });

  test('2027-01-04 is week 1 of 2027, and 2027-01-01 is week 53 of 2026', () => {
    expect(getIsoWeek(d(2027, 1, 4))).toEqual({ week: 1, year: 2027 });
    expect(formatLectioWeekParam(d(2027, 1, 4))).toBe('012027');
    expect(getIsoWeek(d(2027, 1, 1))).toEqual({ week: 53, year: 2026 });
    expect(getIsoWeekKey(d(2027, 1, 1))).toBe('2026-W53');
  });

  test('two-digit weeks are unchanged', () => {
    expect(formatLectioWeekParam(d(2026, 12, 10))).toBe('502026');
  });

  test('parses padded and unpadded Lectio week params', () => {
    expect(parseLectioWeekParam('012027')).toEqual({ week: 1, year: 2027 });
    expect(parseLectioWeekParam('12027')).toEqual({ week: 1, year: 2027 });
    expect(parseLectioWeekParam('502026')).toEqual({ week: 50, year: 2026 });
    expect(parseLectioWeekParam('abc')).toBeNull();
    expect(parseLectioWeekParam(null)).toBeNull();
  });
});
