import { describe, expect, test } from 'bun:test';
import {
  buildMonthLayout,
  daysInMonth,
  groupByDay,
  mondayOnOrBefore,
  nearestMonthWithItems,
  shiftMonth,
  splitDayItems,
  type MonthRef,
} from './opgaver-month';

interface Item { id: string; deadline: Date }
const at = (id: string, y: number, m: number, d: number, hh = 20, mm = 0): Item => ({ id, deadline: new Date(y, m, d, hh, mm) });
const getDate = (item: Item) => item.deadline;
const layout = (ref: MonthRef, items: Item[] = [], today = new Date(2026, 11, 19, 12)) =>
  buildMonthLayout(ref, items, getDate, today);
const allDays = (ref: MonthRef, items: Item[] = []) => layout(ref, items).weeks.flatMap(w => w.days);

describe('month boundaries', () => {
  test('December 2026 starts on Tuesday: Monday 30 Nov pads the first row', () => {
    const l = layout({ year: 2026, month: 11 });
    const first = l.weeks[0].days[0];
    expect(first.key).toBe('2026-11-30');
    expect(first.inMonth).toBe(false);
    expect(l.weeks[0].days[1].key).toBe('2026-12-01');
    const lastRow = l.weeks[l.weeks.length - 1].days;
    expect(lastRow[6].key).toBe('2027-01-03');
    expect(l.weeks).toHaveLength(5);
  });

  test('every row is Monday to Sunday and each month day appears exactly once', () => {
    for (let month = 0; month < 12; month++) {
      const ref = { year: 2027, month };
      const l = layout(ref);
      for (const week of l.weeks) {
        expect(week.days).toHaveLength(7);
        expect(week.days[0].date.getDay()).toBe(1);
        expect(week.days[6].date.getDay()).toBe(0);
      }
      const inMonth = l.weeks.flatMap(w => w.days).filter(d => d.inMonth).map(d => d.date.getDate());
      expect(inMonth).toEqual(Array.from({ length: daysInMonth(ref) }, (_, i) => i + 1));
    }
  });

  test('February 2027 fits exactly four rows (starts Monday, 28 days)', () => {
    const l = layout({ year: 2027, month: 1 });
    expect(l.weeks).toHaveLength(4);
    expect(l.weeks[0].days[0].key).toBe('2027-02-01');
    expect(l.weeks[3].days[6].key).toBe('2027-02-28');
  });

  test('a month starting on Sunday with 31 days needs six rows (August 2027)', () => {
    const l = layout({ year: 2027, month: 7 });
    expect(l.weeks).toHaveLength(6);
    expect(l.weeks[0].days[6].key).toBe('2027-08-01');
  });

  test('shiftMonth wraps across years both ways', () => {
    expect(shiftMonth({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth({ year: 2027, month: 0 }, -1)).toEqual({ year: 2026, month: 11 });
    expect(shiftMonth({ year: 2026, month: 5 }, -18)).toEqual({ year: 2024, month: 11 });
    expect(shiftMonth({ year: 2026, month: 5 }, 0)).toEqual({ year: 2026, month: 5 });
  });

  test('items on padding days are kept but not counted for the month', () => {
    const l = layout({ year: 2026, month: 11 }, [
      at('a', 2026, 10, 30), // Monday 30 Nov, padding
      at('b', 2026, 11, 1),
      at('c', 2027, 0, 3), // Sunday 3 Jan, padding
      at('d', 2027, 0, 4), // outside the grid
    ]);
    expect(l.itemsInMonth).toBe(1);
    expect(l.weeks[0].days[0].items.map(i => i.id)).toEqual(['a']);
    expect(l.weeks[4].days[6].items.map(i => i.id)).toEqual(['c']);
  });

  test('marks today and weekends', () => {
    const days = allDays({ year: 2026, month: 11 });
    expect(days.filter(d => d.isToday).map(d => d.key)).toEqual(['2026-12-19']);
    expect(days.find(d => d.key === '2026-12-19')!.isWeekend).toBe(true);
    expect(days.find(d => d.key === '2026-12-18')!.isWeekend).toBe(false);
  });
});

describe('ISO week numbers', () => {
  test('week 53 of 2026 runs into January 2027', () => {
    const l = layout({ year: 2027, month: 0 });
    expect(l.weeks[0].days[0].key).toBe('2026-12-28');
    expect(l.weeks[0].isoWeek).toBe(53);
    expect(l.weeks[0].isoYear).toBe(2026);
    expect(l.weeks[1].isoWeek).toBe(1);
    expect(l.weeks[1].isoYear).toBe(2027);
  });

  test('29 Dec 2025 belongs to week 1 of 2026', () => {
    const l = layout({ year: 2025, month: 11 });
    const last = l.weeks[l.weeks.length - 1];
    expect(last.days[0].key).toBe('2025-12-29');
    expect(last.isoWeek).toBe(1);
    expect(last.isoYear).toBe(2026);
  });

  test('December 2026 weeks are 49 to 53', () => {
    expect(layout({ year: 2026, month: 11 }).weeks.map(w => w.isoWeek)).toEqual([49, 50, 51, 52, 53]);
  });
});

describe('DST', () => {
  test('spring forward (29 March 2026) neither skips nor repeats a day', () => {
    const days = allDays({ year: 2026, month: 2 }).filter(d => d.inMonth);
    expect(days.map(d => d.date.getDate())).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    const sunday = days.find(d => d.key === '2026-03-29')!;
    expect(sunday.date.getHours()).toBe(0);
    expect(days.find(d => d.key === '2026-03-30')!.date.getDay()).toBe(1);
  });

  test('fall back (25 October 2026) neither skips nor repeats a day', () => {
    const days = allDays({ year: 2026, month: 9 });
    const keys = days.map(d => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('2026-10-25');
    expect(keys).toContain('2026-10-26');
    for (const d of days) expect(d.date.getHours()).toBe(0);
  });

  test('a deadline late on the DST day lands on that day', () => {
    const l = layout({ year: 2026, month: 9 }, [at('x', 2026, 9, 25, 23, 59), at('y', 2026, 9, 25, 0, 30)]);
    const day = l.weeks.flatMap(w => w.days).find(d => d.key === '2026-10-25')!;
    expect(day.items.map(i => i.id)).toEqual(['y', 'x']);
  });

  test('mondayOnOrBefore across the spring switch', () => {
    expect(mondayOnOrBefore(new Date(2026, 2, 29, 23, 0)).getDate()).toBe(23);
    expect(mondayOnOrBefore(new Date(2026, 2, 30, 0, 0)).getDate()).toBe(30);
  });
});

describe('leap years', () => {
  test('February has 29 days in 2028 and 28 in 2027, 29 in 2000, 28 in 2100', () => {
    expect(daysInMonth({ year: 2028, month: 1 })).toBe(29);
    expect(daysInMonth({ year: 2027, month: 1 })).toBe(28);
    expect(daysInMonth({ year: 2000, month: 1 })).toBe(29);
    expect(daysInMonth({ year: 2100, month: 1 })).toBe(28);
  });

  test('29 February 2028 is in the grid and holds its items', () => {
    const l = layout({ year: 2028, month: 1 }, [at('leap', 2028, 1, 29, 12)]);
    const day = l.weeks.flatMap(w => w.days).find(d => d.key === '2028-02-29')!;
    expect(day.inMonth).toBe(true);
    expect(day.items.map(i => i.id)).toEqual(['leap']);
    expect(l.itemsInMonth).toBe(1);
    // 1 March follows directly.
    const keys = l.weeks.flatMap(w => w.days).map(d => d.key);
    expect(keys[keys.indexOf('2028-02-29') + 1]).toBe('2028-03-01');
  });
});

describe('day items', () => {
  test('groupByDay sorts by time and skips invalid dates', () => {
    const map = groupByDay([
      at('late', 2026, 11, 10, 23, 59),
      at('early', 2026, 11, 10, 8, 0),
      { id: 'bad', deadline: new Date(Number.NaN) },
    ], getDate);
    expect([...map.keys()]).toEqual(['2026-12-10']);
    expect(map.get('2026-12-10')!.map(i => i.id)).toEqual(['early', 'late']);
  });

  test('up to three items show as pills, four or more show three plus +n', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    expect(splitDayItems(items.slice(0, 3))).toEqual({ visible: ['a', 'b', 'c'], overflow: 0 });
    expect(splitDayItems(items.slice(0, 4))).toEqual({ visible: ['a', 'b', 'c'], overflow: 1 });
    expect(splitDayItems(items)).toEqual({ visible: ['a', 'b', 'c'], overflow: 2 });
    expect(splitDayItems([])).toEqual({ visible: [], overflow: 0 });
  });

  test('nearestMonthWithItems prefers the next month, then the latest earlier one', () => {
    const items = [at('a', 2026, 8, 1), at('b', 2027, 2, 1), at('c', 2027, 1, 1)];
    expect(nearestMonthWithItems(items, getDate, { year: 2026, month: 11 })).toEqual({ year: 2027, month: 1 });
    expect(nearestMonthWithItems(items, getDate, { year: 2027, month: 5 })).toEqual({ year: 2027, month: 2 });
    expect(nearestMonthWithItems([at('x', 2026, 11, 3)], getDate, { year: 2026, month: 11 })).toBeNull();
    expect(nearestMonthWithItems([], getDate, { year: 2026, month: 11 })).toBeNull();
  });
});
