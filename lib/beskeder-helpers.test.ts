import { describe, expect, test } from 'bun:test';
import { formatListDate, resolveListDate } from './beskeder-helpers';

// Saturday 19 Dec 2026, 10:00 local.
const now = new Date(2026, 11, 19, 10, 0);

describe('formatListDate: one format for every list row', () => {
  test('today shows the time', () => {
    expect(formatListDate('09:05', new Date(2026, 11, 19, 9, 5), now)).toBe('09:05');
  });

  test('yesterday shows "I går" (no time)', () => {
    expect(formatListDate('fr 12:07', new Date(2026, 11, 18, 12, 7), now)).toBe('I går');
  });

  test('this week shows the capitalised weekday', () => {
    expect(formatListDate('to 11:30', new Date(2026, 11, 17, 11, 30), now)).toBe('Torsdag');
  });

  test('Lectio\'s "on 09/12" (no year, unparsed) becomes "9. dec"', () => {
    expect(formatListDate('on 09/12', null, now)).toBe('9. dec');
    expect(formatListDate('ti 08/12', null, now)).toBe('8. dec');
  });

  test('older dates in another year carry the year', () => {
    expect(formatListDate('03/11-2025', new Date(2025, 10, 3), now)).toBe('3. nov 2025');
  });

  test('Kladder timestamps (dateText empty) follow the same rules', () => {
    expect(formatListDate('', new Date(2026, 11, 19, 8, 41), now)).toBe('08:41');
    expect(formatListDate('', new Date(2026, 11, 16, 8, 41), now)).toBe('Onsdag');
  });

  test('unknown text is shown as is', () => {
    expect(formatListDate('engang', null, now)).toBe('engang');
  });

  test('mixed rows never mix formats', () => {
    const rows = [
      formatListDate('fr 12:07', new Date(2026, 11, 18, 12, 7), now),
      formatListDate('to 11:30', new Date(2026, 11, 17, 11, 30), now),
      formatListDate('on 09/12', null, now),
      formatListDate('ti 08/12', null, now),
    ];
    expect(rows).toEqual(['I går', 'Torsdag', '9. dec', '8. dec']);
  });
});

describe('resolveListDate', () => {
  test('keeps a parsed date', () => {
    const d = new Date(2026, 11, 1);
    expect(resolveListDate('x', d, now)).toBe(d);
  });

  test('a December date seen in early January belongs to last year', () => {
    expect(resolveListDate('ti 29/12', null, new Date(2027, 0, 3))?.getFullYear()).toBe(2026);
  });

  test('rejects impossible day/month', () => {
    expect(resolveListDate('41/13', null, now)).toBeNull();
  });
});
