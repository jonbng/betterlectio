// Pure calendar logic for the forside "I aften" card and pinned countdowns.
//
// Everything works on local calendar days built with `new Date(y, m, d)`, never
// by adding 24 h to a timestamp: a Danish DST switch makes one day 23 or 25 h
// long, so millisecond maths would land on the wrong day around late March and
// late October.

import { toLocalISODate } from '@/lib/local-date';

/** Before this hour the night still belongs to "today" (00:30 Tuesday still targets Tuesday). */
export const NIGHT_ROLLOVER_HOUR = 5;
/** From this hour the evening card is shown expanded. */
export const EVENING_START_HOUR = 15;
/** Assignment deadlines this close always make the evening list. */
export const DEADLINE_WINDOW_MS = 48 * 60 * 60 * 1000;
/** How far ahead we look for the next school day before giving up. */
const MAX_LOOKAHEAD_DAYS = 31;

export type DayKnowledge = 'lessons' | 'empty';
/** Returns what we know about a YYYY-MM-DD day from schedule data the extension already has. */
export type DayKnowledgeLookup = (isoDate: string) => DayKnowledge | undefined;

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function endOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

/** Whole calendar days from `from` to `to` (ignores time of day and DST). */
export function calendarDaysBetween(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86_400_000);
}

/** Parse YYYY-MM-DD as a local date (never via `new Date(iso)`, which is UTC). */
export function parseLocalISODate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return toLocalISODate(date) === iso ? date : null;
}

// ── Danish public holidays ─────────────────────────────────────────────

/** Gregorian Easter Sunday (anonymous algorithm). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const holidayCache = new Map<number, Set<string>>();

/**
 * Days every Danish school is closed: public holidays plus 24 and 31 December.
 * Store bededag was abolished from 2024. School holidays (juleferie,
 * vinterferie …) differ per school and only come from schedule data.
 */
export function danishSchoolHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const days = [
    new Date(year, 0, 1),
    addDays(easter, -3), // Skærtorsdag
    addDays(easter, -2), // Langfredag
    addDays(easter, 1), // 2. påskedag
    addDays(easter, 39), // Kristi himmelfartsdag
    addDays(easter, 50), // 2. pinsedag
    new Date(year, 5, 5), // Grundlovsdag
    new Date(year, 11, 24),
    new Date(year, 11, 25),
    new Date(year, 11, 26),
    new Date(year, 11, 31),
  ];
  if (year <= 2023) days.push(addDays(easter, 26)); // Store bededag
  const set = new Set(days.map(toLocalISODate));
  holidayCache.set(year, set);
  return set;
}

export function isDanishSchoolHoliday(date: Date): boolean {
  return danishSchoolHolidays(date.getFullYear()).has(toLocalISODate(date));
}

// ── Next school day ────────────────────────────────────────────────────

/** First day the evening list may target: today before 05:00, otherwise tomorrow. */
export function getTonightBaseDay(now: Date): Date {
  const today = startOfDay(now);
  return now.getHours() < NIGHT_ROLLOVER_HOUR ? today : addDays(today, 1);
}

function isWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

/**
 * The school day the evening list prepares for. Schedule knowledge wins: a day
 * with lessons is a school day (even a Saturday event), a day we know is empty
 * (holiday week, all lessons cancelled) is skipped. Without knowledge we fall
 * back to the next weekday that is not a Danish public holiday.
 */
export function findNextSchoolDay(now: Date, knowledge?: DayKnowledgeLookup): Date {
  const base = getTonightBaseDay(now);
  for (let offset = 0; offset < MAX_LOOKAHEAD_DAYS; offset++) {
    const day = addDays(base, offset);
    const known = knowledge?.(toLocalISODate(day));
    if (known === 'lessons') return day;
    if (known === 'empty') continue;
    if (isWeekend(day) || isDanishSchoolHoliday(day)) continue;
    return day;
  }
  // Everything known-empty for a month (summer): fall back to the next weekday.
  let day = base;
  while (isWeekend(day)) day = addDays(day, 1);
  return day;
}

/** True from 15:00 until the 05:00 rollover, when the card is shown expanded. */
export function isEveningMode(now: Date): boolean {
  const hour = now.getHours();
  return hour >= EVENING_START_HOUR || hour < NIGHT_ROLLOVER_HOUR;
}

export type TargetDayLabel =
  | { kind: 'today' }
  | { kind: 'tomorrow' }
  | { kind: 'weekday'; date: Date }
  | { kind: 'date'; date: Date };

/** How to name the target day in "til i morgen" / "til mandag" copy. */
export function describeTargetDay(now: Date, target: Date): TargetDayLabel {
  const days = calendarDaysBetween(now, target);
  if (days <= 0) return { kind: 'today' };
  if (days === 1) return { kind: 'tomorrow' };
  if (days < 7) return { kind: 'weekday', date: target };
  return { kind: 'date', date: target };
}

// ── Deadlines ──────────────────────────────────────────────────────────

/**
 * An assignment belongs on tonight's list when it is still open and due either
 * within 48 h or before the target day ends (so a Sunday 23:59 deadline shows
 * up on Friday evening, when the target is Monday).
 */
export function isDeadlineForTonight(deadline: Date, now: Date, target: Date): boolean {
  const time = deadline.getTime();
  if (Number.isNaN(time) || time <= now.getTime()) return false;
  return time - now.getTime() <= DEADLINE_WINDOW_MS || time <= endOfDay(target).getTime();
}

/** Lesson (homework) belongs to the target day. */
export function isOnDay(date: Date, day: Date): boolean {
  return calendarDaysBetween(day, date) === 0;
}

// ── Countdowns ─────────────────────────────────────────────────────────

/** Calendar days left until `date`; 0 = today, negative = passed. */
export function countdownDays(now: Date, date: Date): number {
  return calendarDaysBetween(now, date);
}

/** A countdown disappears the day after its date. */
export function isCountdownExpired(now: Date, date: Date): boolean {
  return countdownDays(now, date) < 0;
}
