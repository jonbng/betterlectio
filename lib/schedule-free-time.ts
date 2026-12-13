/**
 * Free time in a school day: mellemtimer (gaps between lessons), shared free
 * time with someone else, and the "next school day" summary line.
 *
 * Pure: everything works on minutes since midnight, so it is unit-tested
 * without a DOM (`schedule-free-time.test.ts`). The grid overlay code and the
 * forside line feed it lessons parsed from schedule HTML the extension
 * already has.
 */

import { toLocalISODate } from '@/lib/local-date';
import { addDays, danishSchoolHolidays, parseLocalISODate, startOfDay } from '@/lib/tonight/dates';

export interface TimedLesson {
  start: number; // minutes since midnight
  end: number;
  /** Cancelled lessons count as free time. */
  cancelled?: boolean;
  /** Lessons of holds the student hid count as free time. */
  hidden?: boolean;
}

export interface Interval {
  start: number;
  end: number;
}

/** A gap shorter than this is a break, not a free period. */
export const MIN_FREE_GAP_MIN = 30;

function isBusy(lesson: TimedLesson): boolean {
  return (
    !lesson.cancelled &&
    !lesson.hidden &&
    Number.isFinite(lesson.start) &&
    Number.isFinite(lesson.end) &&
    lesson.end > lesson.start
  );
}

/** Busy time as sorted, merged intervals (overlapping/touching lessons join). */
export function busyIntervals(lessons: TimedLesson[]): Interval[] {
  const sorted = lessons
    .filter(isBusy)
    .map((l) => ({ start: l.start, end: l.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const next of sorted) {
    const last = merged[merged.length - 1];
    if (last && next.start <= last.end) last.end = Math.max(last.end, next.end);
    else merged.push({ ...next });
  }
  return merged;
}

/** First start and last end of the day's real lessons, or null on a free day. */
export function dayBounds(lessons: TimedLesson[]): Interval | null {
  const busy = busyIntervals(lessons);
  if (busy.length === 0) return null;
  return { start: busy[0].start, end: busy[busy.length - 1].end };
}

/**
 * Free periods between the first and the last lesson that are at least
 * `minGap` minutes long. Time before the first or after the last lesson is
 * not a free period.
 */
export function freeGaps(lessons: TimedLesson[], minGap = MIN_FREE_GAP_MIN): Interval[] {
  const busy = busyIntervals(lessons);
  const gaps: Interval[] = [];
  for (let i = 1; i < busy.length; i++) {
    const start = busy[i - 1].end;
    const end = busy[i].start;
    if (end - start >= minGap) gaps.push({ start, end });
  }
  return gaps;
}

export interface SharedFreeTime {
  /** Periods during the school day when neither person has a lesson. */
  gaps: Interval[];
  /** When both are done for the day (null if neither has lessons). */
  bothFreeFrom: number | null;
}

/**
 * Time two people are both free on one day: gaps in the union of their busy
 * time, between the earliest start and the latest end. A person with no
 * lessons that day is free all day, so only the other one's gaps count.
 */
export function sharedFreeTime(
  mine: TimedLesson[],
  theirs: TimedLesson[],
  minGap = MIN_FREE_GAP_MIN,
): SharedFreeTime {
  const a = dayBounds(mine);
  const b = dayBounds(theirs);
  const bothFreeFrom = a || b ? Math.max(a?.end ?? 0, b?.end ?? 0) : null;
  return { gaps: freeGaps([...mine, ...theirs], minGap), bothFreeFrom };
}

/** "08:15" from 495. */
export function formatClock(minutes: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "HH:MM" → minutes, or null. */
export function parseClock(value: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// ── Next school day ─────────────────────────────────────────────────────

/** A lesson as remembered per day: time plus the hold codes on it. */
export interface DaySpan extends TimedLesson {
  holds?: string[];
}

/**
 * What we know about a day: its lessons (possibly empty = no school), or
 * undefined when the extension has not seen that day's schedule.
 */
export type DaySpanLookup = (isoDate: string) => DaySpan[] | undefined;

export interface NextSchoolDay {
  date: string; // YYYY-MM-DD
  /** True when the date is the calendar day after `now`. */
  isTomorrow: boolean;
  start: number;
  end: number;
}

const MAX_LOOKAHEAD_DAYS = 14;

/**
 * The first school day after today with real (not cancelled, not hidden)
 * lessons. Weekends and Danish public holidays we know nothing about count as
 * free days; any other unknown weekday stops the search (null), because
 * guessing could show the wrong morning.
 */
export function nextSchoolDay(
  lookup: DaySpanLookup,
  now: Date,
  isHidden: (holds: string[]) => boolean = () => false,
): NextSchoolDay | null {
  const today = startOfDay(now);
  for (let i = 1; i <= MAX_LOOKAHEAD_DAYS; i++) {
    const day = addDays(today, i);
    const iso = toLocalISODate(day);
    const spans = lookup(iso);
    if (spans === undefined) {
      const weekday = day.getDay();
      const weekend = weekday === 0 || weekday === 6;
      if (weekend || danishSchoolHolidays(day.getFullYear()).has(iso)) continue;
      return null;
    }
    const lessons = spans.map((s) => ({
      ...s,
      hidden: s.hidden || (s.holds && s.holds.length > 0 ? isHidden(s.holds) : false),
    }));
    const bounds = dayBounds(lessons);
    if (!bounds) continue;
    return { date: iso, isTomorrow: i === 1, start: bounds.start, end: bounds.end };
  }
  return null;
}

/** Merge per-day sources; earlier sources win for a day they know. */
export function combineDaySpanLookups(...lookups: DaySpanLookup[]): DaySpanLookup {
  return (iso) => {
    for (const lookup of lookups) {
      const value = lookup(iso);
      if (value !== undefined) return value;
    }
    return undefined;
  };
}

/** Days from a Map, ignoring dates that don't parse. */
export function lookupFromMap(days: Map<string, DaySpan[]>): DaySpanLookup {
  return (iso) => (parseLocalISODate(iso) ? days.get(iso) : undefined);
}
