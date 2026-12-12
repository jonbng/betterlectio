import { describe, expect, test } from 'bun:test';
import { inferYearForDayMonth, toLocalISODate } from './local-date';

describe('toLocalISODate', () => {
  test('keeps the local calendar day at local midnight', () => {
    expect(toLocalISODate(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(toLocalISODate(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });
});

describe('inferYearForDayMonth', () => {
  test('January date seen in December belongs to next year', () => {
    expect(inferYearForDayMonth(1, 5, new Date(2026, 11, 20))).toBe(2027);
  });
  test('December date seen in January belongs to previous year', () => {
    expect(inferYearForDayMonth(12, 18, new Date(2027, 0, 3))).toBe(2026);
  });
  test('same-season dates keep the current year', () => {
    expect(inferYearForDayMonth(3, 10, new Date(2026, 2, 1))).toBe(2026);
  });
});
