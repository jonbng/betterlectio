// "Which days have lessons?" knowledge for the next-school-day logic, built
// only from schedule HTML the extension already has: the forside schedule
// panel's own SkemaNy fetch, the student's own schedule page, and the change
// notification snapshot. This module never requests anything from Lectio.

import { toLocalISODate } from '@/lib/local-date';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { getIsoWeekKey } from '@/lib/iso-week';
import { addDays, parseLocalISODate, startOfDay, type DayKnowledgeLookup } from './dates';

const STORAGE_PREFIX = 'bl-school-days:';
const ENTRY_MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const SCHOOL_DAYS_EVENT = 'betterlectio:schoolDaysUpdated';

export interface DayLessonCount {
  date: string;
  lessons: number;
}

interface StoredDays {
  v: 1;
  days: Record<string, { n: number; at: number }>;
}

/**
 * Count real, non-cancelled activities per day in a SkemaNy week document.
 * Private appointments and day notes do not make a school day.
 */
export function countLessonsByDay(root: ParentNode): DayLessonCount[] {
  // Another skoleår selected in the Lectio session: SkemaNy shows an unrelated
  // week, so it says nothing about which days are school days.
  if (typeof (root as Document).getElementById === 'function' && isOtherSchoolYearSelected(root as Document)) return [];
  const result: DayLessonCount[] = [];
  const seen = new Set<string>();
  root.querySelectorAll<HTMLElement>('.s2skema td[data-date]').forEach((cell) => {
    const date = cell.getAttribute('data-date') || '';
    if (!parseLocalISODate(date) || seen.has(date)) return;
    const container = cell.querySelector('.s2skemabrikcontainer');
    if (!container) return;
    seen.add(date);
    let lessons = 0;
    container.querySelectorAll<HTMLElement>('.s2skemabrik').forEach((brick) => {
      if (brick.classList.contains('s2cancelled')) return;
      if (brick.style?.display === 'none') return;
      const href = brick.getAttribute('href') || '';
      if (/privat_aftale/i.test(href)) return;
      lessons++;
    });
    result.push({ date, lessons });
  });
  return result;
}

function storageKey(schoolId: string, studentId: string | null): string {
  return `${STORAGE_PREFIX}${schoolId}:${studentId || 'anon'}`;
}

function readStored(schoolId: string, studentId: string | null): StoredDays {
  try {
    const raw = localStorage.getItem(storageKey(schoolId, studentId));
    if (!raw) return { v: 1, days: {} };
    const parsed = JSON.parse(raw) as StoredDays;
    if (parsed?.v !== 1 || typeof parsed.days !== 'object' || !parsed.days) return { v: 1, days: {} };
    return parsed;
  } catch {
    return { v: 1, days: {} };
  }
}

/** Drop days before last week and entries recorded too long ago. */
export function pruneStoredDays(days: StoredDays['days'], now: Date): StoredDays['days'] {
  const oldest = toLocalISODate(addDays(startOfDay(now), -7));
  const next: StoredDays['days'] = {};
  for (const [date, entry] of Object.entries(days)) {
    if (date < oldest) continue;
    if (!entry || typeof entry.n !== 'number' || typeof entry.at !== 'number') continue;
    if (now.getTime() - entry.at > ENTRY_MAX_AGE_MS) continue;
    next[date] = entry;
  }
  return next;
}

/** Remember per-day lesson counts from a schedule the student is looking at anyway. */
export function recordSchoolDays(
  schoolId: string,
  studentId: string | null,
  counts: DayLessonCount[],
  now: Date = new Date(),
): void {
  if (counts.length === 0) return;
  try {
    const stored = readStored(schoolId, studentId);
    const days = { ...stored.days };
    for (const { date, lessons } of counts) days[date] = { n: lessons, at: now.getTime() };
    const pruned = pruneStoredDays(days, now);
    localStorage.setItem(storageKey(schoolId, studentId), JSON.stringify({ v: 1, days: pruned }));
    window.dispatchEvent(new CustomEvent(SCHOOL_DAYS_EVENT));
  } catch {
    // Quota or privacy mode: the fallback (weekday + holidays) still works.
  }
}

export function readRecordedSchoolDays(
  schoolId: string,
  studentId: string | null,
  now: Date = new Date(),
): Map<string, number> {
  const days = pruneStoredDays(readStored(schoolId, studentId).days, now);
  return new Map(Object.entries(days).map(([date, entry]) => [date, entry.n]));
}

// ── Notification snapshot (browser.storage.local, read-only) ───────────

interface SnapshotLike {
  owner?: string;
  schedule?: {
    takenAt?: number;
    weeks?: string[];
    lessons?: Array<{ date?: string; cancelled?: boolean; url?: string }>;
  };
}

/**
 * Lesson counts for every day of the ISO weeks a change-notification snapshot
 * fully covered. Only trusted for the same owner and while fresh.
 */
export function lessonCountsFromSnapshot(
  snapshot: SnapshotLike | null | undefined,
  owner: string,
  now: Date = new Date(),
): Map<string, number> {
  const counts = new Map<string, number>();
  const schedule = snapshot?.schedule;
  if (!snapshot || snapshot.owner !== owner || !schedule?.weeks?.length) return counts;
  if (typeof schedule.takenAt !== 'number' || now.getTime() - schedule.takenAt > SNAPSHOT_MAX_AGE_MS) return counts;

  const weeks = new Set(schedule.weeks);
  // Every day in a covered week starts at zero, so a holiday week reads "empty".
  const start = addDays(startOfDay(now), -7);
  for (let i = 0; i < 28; i++) {
    const day = addDays(start, i);
    if (weeks.has(getIsoWeekKey(day))) counts.set(toLocalISODate(day), 0);
  }
  for (const lesson of schedule.lessons ?? []) {
    if (!lesson?.date || lesson.cancelled || !counts.has(lesson.date)) continue;
    if (lesson.url && /privat_aftale/i.test(lesson.url)) continue;
    counts.set(lesson.date, (counts.get(lesson.date) ?? 0) + 1);
  }
  return counts;
}

/**
 * Merge sources into a lookup. Recorded schedule views beat the snapshot.
 * Homework dates only fill unknown days: Lectio can keep listing homework for
 * a lesson that was cancelled, so a schedule saying "empty" wins.
 */
export function buildDayKnowledge(
  sources: { recorded?: Map<string, number>; snapshot?: Map<string, number>; homeworkDates?: Iterable<string> },
): DayKnowledgeLookup {
  const merged = new Map<string, number>();
  for (const [date, n] of sources.snapshot ?? []) merged.set(date, n);
  for (const [date, n] of sources.recorded ?? []) merged.set(date, n);
  for (const date of sources.homeworkDates ?? []) {
    if (!merged.has(date)) merged.set(date, 1);
  }
  return (iso) => {
    const n = merged.get(iso);
    if (n === undefined) return undefined;
    return n > 0 ? 'lessons' : 'empty';
  };
}
