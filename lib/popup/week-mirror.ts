// The popup's copy of the rest of the week. When the student has their own
// SkemaNy.aspx open on this or next ISO week, the bricks already in the DOM are
// parsed (lib/schedule-week-parse.ts, no fetch) and kept in
// `browser.storage.local`, so the popup can show the next lesson after today
// (e.g. on a Sunday) even with notifications off.
//
// Pure helpers only (no DOM, no storage): lib/popup/page-bridge.ts collects
// the lessons and writes, lib/popup/summary.ts reads.

import { getIsoWeekKey } from '@/lib/iso-week';
import type { LessonItem } from '@/lib/notifications/types';

/** `browser.storage.local` key of the popup's week copy. */
export const POPUP_WEEK_KEY = 'bl-popup-week';

/** One timed lesson of a copied week. */
export interface PopupWeekLesson {
  /** Local YYYY-MM-DD. */
  date: string;
  /** "HH:MM". */
  start: string;
  end: string;
  label: string;
  room?: string;
  cancelled?: boolean;
  url?: string;
}

/** One ISO week as the own schedule page showed it. */
export interface PopupWeekEntry {
  /** ISO week key, e.g. "2027-W01". */
  week: string;
  /**
   * When the page with these bricks was loaded (its navigation start), not
   * when the copy was made: the bricks are static DOM, so a tab left open all
   * week still shows what Lectio said at load time.
   */
  fetchedAt: number;
  /** The day columns the page had (YYYY-MM-DD), so an empty day is known to be empty. */
  days: string[];
  lessons: PopupWeekLesson[];
}

export interface PopupWeekMirror {
  version: 1;
  schoolId: string;
  studentId: string | null;
  /** At most the current and the next ISO week, oldest first. */
  weeks: PopupWeekEntry[];
}

/** Lessons a week copy keeps at most (a SkemaNy week has ≤ 250 rows). */
const MAX_LESSONS = 250;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

/** ISO week key of a local YYYY-MM-DD date. */
export function weekKeyOfDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return getIsoWeekKey(new Date(y, m - 1, d));
}

/** The ISO week after `now`'s week. */
function nextWeekKey(now: number): string {
  const d = new Date(now);
  d.setDate(d.getDate() + 7);
  return getIsoWeekKey(d);
}

/** The week is over once its ISO week key is before today's (keys sort as strings). */
export function weekEnded(entry: Pick<PopupWeekEntry, 'week'>, now: number): boolean {
  return entry.week < getIsoWeekKey(new Date(now));
}

function isWeekLesson(value: unknown): value is PopupWeekLesson {
  if (!value || typeof value !== 'object') return false;
  const l = value as PopupWeekLesson;
  return typeof l.date === 'string' && DATE_RE.test(l.date)
    && typeof l.start === 'string' && TIME_RE.test(l.start)
    && typeof l.end === 'string' && TIME_RE.test(l.end)
    && typeof l.label === 'string';
}

function isWeekEntry(value: unknown): value is PopupWeekEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as PopupWeekEntry;
  return typeof e.week === 'string' && /^\d{4}-W\d{2}$/.test(e.week)
    && typeof e.fetchedAt === 'number' && Array.isArray(e.days) && Array.isArray(e.lessons);
}

/** Shape check for a value read back from storage. */
export function isWeekMirror(value: unknown): value is PopupWeekMirror {
  if (!value || typeof value !== 'object') return false;
  const m = value as PopupWeekMirror;
  return m.version === 1 && typeof m.schoolId === 'string'
    && (m.studentId === null || typeof m.studentId === 'string')
    && Array.isArray(m.weeks) && m.weeks.every(isWeekEntry);
}

/**
 * Is this URL the student's own week schedule? Only `SkemaNy.aspx` of the
 * same school, with no `elevid` or the student's own, and not a teacher,
 * room, hold or group schedule. The page content is checked too (identity
 * guard in parseScheduleWeekFor); this only skips other schedules early.
 */
export function isOwnWeekSchedule(href: string, schoolId: string, studentId: string | null): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.pathname.toLowerCase() !== `/lectio/${schoolId}/skemany.aspx`) return false;
  const params = url.searchParams;
  for (const other of ['laererid', 'holdelementid', 'id', 'lokaleid', 'ressourceid', 'gruppeid', 'klasseid']) {
    if (params.has(other)) return false;
  }
  const type = params.get('type');
  if (type && type.toLowerCase() !== 'elev') return false;
  const elevid = params.get('elevid');
  if (elevid && elevid !== studentId) return false;
  return true;
}

/**
 * Lessons of one parsed SkemaNy week as a copy entry, stamped with
 * `loadedAt` (when the page was loaded; never later than `now`). Null when the
 * page is not this or next ISO week (an older/later week says nothing about
 * what is next), when the day columns do not belong to one week, or when it is
 * empty of day columns.
 */
export function buildWeekEntry(
  days: readonly string[],
  lessons: readonly PopupWeekLesson[],
  now: number,
  loadedAt: number = now,
): PopupWeekEntry | null {
  const validDays = days.filter((day) => DATE_RE.test(day));
  if (validDays.length === 0) return null;
  const week = weekKeyOfDate(validDays[0]);
  if (validDays.some((day) => weekKeyOfDate(day) !== week)) return null;
  if (week !== getIsoWeekKey(new Date(now)) && week !== nextWeekKey(now)) return null;
  const kept = lessons
    .filter((lesson) => isWeekLesson(lesson) && validDays.includes(lesson.date))
    .map((lesson): PopupWeekLesson => ({
      date: lesson.date,
      start: lesson.start,
      end: lesson.end,
      label: lesson.label.slice(0, 200),
      ...(lesson.room ? { room: lesson.room.slice(0, 80) } : {}),
      ...(lesson.cancelled ? { cancelled: true } : {}),
      ...(lesson.url ? { url: lesson.url } : {}),
    }))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
    .slice(0, MAX_LESSONS);
  const fetchedAt = Number.isFinite(loadedAt) && loadedAt > 0 ? Math.min(loadedAt, now) : now;
  return { week, fetchedAt, days: [...validDays].sort(), lessons: kept };
}

/**
 * The stored copy with `entry` put in: same owner's other weeks are kept
 * unless they ended, another owner's copy is replaced, at most two weeks. A
 * stored copy of the same week from a page loaded later is kept (an older tab
 * must not overwrite what a newer one saw).
 */
export function mergeWeekMirror(
  previous: unknown,
  owner: { schoolId: string; studentId: string | null },
  entry: PopupWeekEntry,
  now: number,
): PopupWeekMirror {
  const sameOwner = isWeekMirror(previous)
    && previous.schoolId === owner.schoolId && previous.studentId === owner.studentId;
  const kept = sameOwner
    ? previous.weeks.filter((w) => w.week !== entry.week && !weekEnded(w, now))
    : [];
  const stored = sameOwner ? previous.weeks.find((w) => w.week === entry.week) : undefined;
  const chosen = stored && isWeekEntry(stored) && stored.fetchedAt > entry.fetchedAt ? stored : entry;
  const weeks = [...kept, chosen].sort((a, b) => a.week.localeCompare(b.week)).slice(-2);
  return { version: 1, schoolId: owner.schoolId, studentId: owner.studentId, weeks };
}

/**
 * Rewrite only when the weeks, lessons or owner changed, or a page loaded
 * later saw the same lessons (fetchedAt is the load time, so re-running the
 * copy on an open tab never moves it).
 */
export function shouldWriteWeekMirror(previous: unknown, next: PopupWeekMirror): boolean {
  if (!isWeekMirror(previous)) return true;
  if (previous.schoolId !== next.schoolId || previous.studentId !== next.studentId) return true;
  if (previous.weeks.length !== next.weeks.length) return true;
  for (let i = 0; i < next.weeks.length; i++) {
    const a = previous.weeks[i];
    const b = next.weeks[i];
    if (a.week !== b.week || JSON.stringify(a.days) !== JSON.stringify(b.days)) return true;
    if (JSON.stringify(a.lessons) !== JSON.stringify(b.lessons)) return true;
    if (b.fetchedAt !== a.fetchedAt) return true;
  }
  return false;
}

/** Weeks of a stored copy that have not ended yet. */
export function liveWeekEntries(mirror: PopupWeekMirror, now: number): PopupWeekEntry[] {
  return mirror.weeks.filter((entry) => isWeekEntry(entry) && !weekEnded(entry, now));
}

/** A copied week as snapshot-shaped lessons. Labels are already display names. */
export function weekEntryLessons(entry: PopupWeekEntry): LessonItem[] {
  return entry.lessons.filter(isWeekLesson).map((lesson, index) => ({
    key: `week:${entry.week}:${index}`,
    date: lesson.date,
    start: lesson.start,
    end: lesson.end,
    title: lesson.label,
    hold: '',
    teachers: [],
    room: lesson.room ?? '',
    cancelled: Boolean(lesson.cancelled),
    url: lesson.url ?? '',
  }));
}
