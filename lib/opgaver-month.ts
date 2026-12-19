// Pure month-calendar layout for the Opgaver page (no DOM, no i18n).
//
// All date maths is done on local calendar fields (new Date(y, m, d) and
// setDate), never by adding milliseconds, so a DST switch (last Sunday of
// March/October in Denmark, a 23 h or 25 h day) can never skip or repeat a
// day in the grid.

import { getIsoWeek } from './iso-week';
import { toLocalISODate } from './local-date';

/** Year + zero-based month, the unit the calendar pages through. */
export interface MonthRef {
  year: number;
  /** 0 = January … 11 = December (same as Date#getMonth). */
  month: number;
}

export interface MonthDay<T> {
  date: Date;
  /** YYYY-MM-DD in local time. */
  key: string;
  inMonth: boolean;
  isToday: boolean;
  /** Saturday or Sunday. */
  isWeekend: boolean;
  /** Items due this day, sorted by deadline time. */
  items: T[];
}

export interface MonthWeek<T> {
  isoWeek: number;
  isoYear: number;
  days: MonthDay<T>[];
}

export interface MonthLayout<T> {
  month: MonthRef;
  weeks: MonthWeek<T>[];
  /** Items whose deadline falls inside the month itself (not the padding days). */
  itemsInMonth: number;
}

export function monthOf(date: Date): MonthRef {
  return { year: date.getFullYear(), month: date.getMonth() };
}

export function shiftMonth(ref: MonthRef, delta: number): MonthRef {
  const total = ref.year * 12 + ref.month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

export function compareMonths(a: MonthRef, b: MonthRef): number {
  return (a.year * 12 + a.month) - (b.year * 12 + b.month);
}

export function sameMonth(a: MonthRef, b: MonthRef): boolean {
  return compareMonths(a, b) === 0;
}

export function daysInMonth(ref: MonthRef): number {
  // Day 0 of the next month is the last day of this one.
  return new Date(ref.year, ref.month + 1, 0).getDate();
}

/** Monday on or before the given date, at local midnight. */
export function mondayOnOrBefore(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (d.getDay() + 6) % 7; // Monday = 0 … Sunday = 6
  d.setDate(d.getDate() - offset);
  return d;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Groups items by local day key, each day sorted by time (stable). */
export function groupByDay<T>(items: readonly T[], getDate: (item: T) => Date): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const date = getDate(item);
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) continue;
    const key = toLocalISODate(date);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  for (const list of map.values()) {
    list.sort((a, b) => getDate(a).getTime() - getDate(b).getTime());
  }
  return map;
}

/**
 * Monday-first month grid with ISO week numbers. Only the weeks the month
 * touches are returned (4–6 rows); padding days from the neighbouring months
 * carry their items too so a deadline on the 1st of next month is visible in
 * the last row.
 */
export function buildMonthLayout<T>(
  ref: MonthRef,
  items: readonly T[],
  getDate: (item: T) => Date,
  today: Date = new Date(),
): MonthLayout<T> {
  const byDay = groupByDay(items, getDate);
  const first = new Date(ref.year, ref.month, 1);
  const last = new Date(ref.year, ref.month, daysInMonth(ref));
  const todayKey = toLocalISODate(today);

  const weeks: MonthWeek<T>[] = [];
  let itemsInMonth = 0;
  let cursor = mondayOnOrBefore(first);
  while (cursor.getTime() <= last.getTime()) {
    const { week, year } = getIsoWeek(cursor);
    const days: MonthDay<T>[] = [];
    for (let i = 0; i < 7; i++) {
      const date = addDays(cursor, i);
      const key = toLocalISODate(date);
      const inMonth = date.getMonth() === ref.month && date.getFullYear() === ref.year;
      const dayItems = byDay.get(key) ?? [];
      if (inMonth) itemsInMonth += dayItems.length;
      const weekday = date.getDay();
      days.push({
        date,
        key,
        inMonth,
        isToday: key === todayKey,
        isWeekend: weekday === 0 || weekday === 6,
        items: dayItems,
      });
    }
    weeks.push({ isoWeek: week, isoYear: year, days });
    cursor = addDays(cursor, 7);
  }

  return { month: ref, weeks, itemsInMonth };
}

/** A day shows at most this many pills; with more, it shows MAX-1 + "+n". */
export const MAX_PILLS_PER_DAY = 3;

/**
 * Up to 3 items fit as pills. A day with 4 or more shows the first 3 and a
 * "+n" control for the rest (so "+1" is possible: 4 items = 3 pills + "+1").
 */
export function splitDayItems<T>(items: readonly T[], max: number = MAX_PILLS_PER_DAY): { visible: T[]; overflow: number } {
  if (items.length <= max) return { visible: [...items], overflow: 0 };
  return { visible: items.slice(0, max), overflow: items.length - max };
}

/**
 * Nearest month with at least one item: the next one after `from` if any,
 * otherwise the latest one before it. `null` when there are no items or the
 * only items are in `from` itself.
 */
export function nearestMonthWithItems<T>(
  items: readonly T[],
  getDate: (item: T) => Date,
  from: MonthRef,
): MonthRef | null {
  let nextAfter: MonthRef | null = null;
  let lastBefore: MonthRef | null = null;
  for (const item of items) {
    const date = getDate(item);
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) continue;
    const ref = monthOf(date);
    const cmp = compareMonths(ref, from);
    if (cmp > 0 && (!nextAfter || compareMonths(ref, nextAfter) < 0)) nextAfter = ref;
    if (cmp < 0 && (!lastBefore || compareMonths(ref, lastBefore) > 0)) lastBefore = ref;
  }
  return nextAfter ?? lastBefore;
}
