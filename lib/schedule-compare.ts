/**
 * Compare the own week with another student's or teacher's ("Sammenlign med…").
 *
 * One extra GET per viewed week (`SkemaNy.aspx?type=elev&elevid=…&week=…` or
 * `type=laerer&laererid=…`), on the `user` lane of the serialized Lectio queue
 * because the student just asked for it. The page is parsed with the shared
 * SkemaNy week parser, whose identity guard rejects anything that is not the
 * requested person's schedule (name protection, a redirect to the own page, a
 * login page). The other person's week is cached only in memory and in this
 * tab's sessionStorage (15 min), never in synced or long-lived storage.
 *
 * Kill switch: an exact `scheduleCompare` remote rule (or `schedule`).
 */

import { lectioFetch, isLoginHtml, isLoginUrl } from '@/lib/lectio-fetch';
import { getRemoteOverride, isRemoteNative, ALL_PAGES_KEY } from '@/lib/remote-config';
import { readSchoolYear, schoolYearStatus } from '@/lib/school-year';
import { parseScheduleWeekFor, ScheduleParseError, type SyncLesson } from '@/lib/schedule-week-parse';
import { parseClock, type TimedLesson } from '@/lib/schedule-free-time';

export type CompareKind = 'elev' | 'laerer';

export interface CompareTarget {
  kind: CompareKind;
  /** Numeric Lectio id (elevid / laererid). */
  id: string;
  name: string;
}

export interface CompareLesson extends TimedLesson {
  date: string;
  title: string;
  room: string | null;
  teacher: string | null;
  changed: boolean;
}

export type CompareResult =
  | { kind: 'ok'; lessons: CompareLesson[] }
  /** Lectio session shows another school year. */
  | { kind: 'other-year' }
  /** Lectio answered with a different week. */
  | { kind: 'wrong-week' }
  /** Not that person's schedule (name protection, no access). */
  | { kind: 'not-allowed' }
  | { kind: 'logged-out' }
  | { kind: 'error' };

export const COMPARE_REMOTE_KEY = 'scheduleCompare';
export const COMPARE_CHANGED_EVENT = 'betterlectio:scheduleCompareChanged';
const TARGET_KEY_PREFIX = 'bl-schedule-compare-target:';
const WEEK_CACHE_PREFIX = 'bl-schedule-compare-week:';
const WEEK_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_WEEK_CACHE_ENTRIES = 8;

/** Off by an exact `scheduleCompare` rule (the `*` wildcard alone does not count) or the `schedule` key. */
export function isScheduleCompareOff(): boolean {
  const own = getRemoteOverride(COMPARE_REMOTE_KEY);
  if (own.mode === 'native' && own.matchedKey !== ALL_PAGES_KEY) return true;
  return isRemoteNative('schedule');
}

/** Dropdown id ("S123…" student, "T45…" teacher) → target, or null for other entity types. */
export function targetFromDropdownId(id: string, name: string): CompareTarget | null {
  const m = /^([ST])(\d{1,20})$/.exec(id);
  if (!m) return null;
  return { kind: m[1] === 'S' ? 'elev' : 'laerer', id: m[2], name: name.trim().slice(0, 120) };
}

export function buildCompareUrl(origin: string, schoolId: string, target: CompareTarget, weekParam: string): string {
  const url = new URL(`/lectio/${schoolId}/SkemaNy.aspx`, origin);
  url.searchParams.set('type', target.kind);
  url.searchParams.set(target.kind === 'elev' ? 'elevid' : 'laererid', target.id);
  url.searchParams.set('week', weekParam);
  return url.href;
}

function toCompareLesson(lesson: SyncLesson): CompareLesson | null {
  const start = parseClock(lesson.start_time);
  const end = parseClock(lesson.end_time);
  if (start === null || end === null || end <= start) return null; // all-day rows
  return {
    date: lesson.lesson_date,
    start,
    end,
    title: lesson.title,
    room: lesson.room,
    teacher: lesson.teacher,
    cancelled: lesson.status === 'cancelled',
    changed: lesson.status === 'changed',
  };
}

/**
 * Validate and parse a fetched SkemaNy page for `target`. `weekDates` are the
 * YYYY-MM-DD dates of the week the student is looking at.
 */
export async function parseCompareWeek(
  doc: Document,
  target: CompareTarget,
  weekDates: string[],
  now = new Date(),
): Promise<CompareResult> {
  const year = schoolYearStatus(readSchoolYear(doc), now);
  if (year.kind === 'other') return { kind: 'other-year' };
  let lessons: SyncLesson[];
  try {
    lessons = await parseScheduleWeekFor(doc, { param: target.kind === 'elev' ? 'elevid' : 'laererid', id: target.id });
  } catch (err) {
    if (err instanceof ScheduleParseError && err.code === 'schedule_identity_mismatch') return { kind: 'not-allowed' };
    return { kind: 'error' };
  }
  const pageDates = new Set(
    Array.from(doc.querySelectorAll('table.s2skema td[data-date]'), (cell) => cell.getAttribute('data-date') ?? ''),
  );
  if (weekDates.length > 0 && !weekDates.some((d) => pageDates.has(d))) return { kind: 'wrong-week' };
  return {
    kind: 'ok',
    lessons: lessons.map(toCompareLesson).filter((l): l is CompareLesson => l !== null),
  };
}

// ── Cache (memory + this tab's sessionStorage) ─────────────────────────

const memoryCache = new Map<string, { at: number; lessons: CompareLesson[] }>();

function cacheKey(schoolId: string, target: CompareTarget, weekParam: string): string {
  return `${schoolId}:${target.kind}:${target.id}:${weekParam}`;
}

function readCache(key: string, now: number): CompareLesson[] | null {
  const mem = memoryCache.get(key);
  if (mem && now - mem.at < WEEK_CACHE_TTL_MS) return mem.lessons;
  try {
    const raw = sessionStorage.getItem(WEEK_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: number; lessons?: CompareLesson[] };
    if (typeof parsed.at !== 'number' || !Array.isArray(parsed.lessons) || now - parsed.at >= WEEK_CACHE_TTL_MS) return null;
    memoryCache.set(key, { at: parsed.at, lessons: parsed.lessons });
    return parsed.lessons;
  } catch {
    return null;
  }
}

function writeCache(key: string, lessons: CompareLesson[], now: number): void {
  memoryCache.set(key, { at: now, lessons });
  try {
    sessionStorage.setItem(WEEK_CACHE_PREFIX + key, JSON.stringify({ at: now, lessons }));
    const keys: Array<{ k: string; at: number }> = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (!k?.startsWith(WEEK_CACHE_PREFIX)) continue;
      try { keys.push({ k, at: JSON.parse(sessionStorage.getItem(k) ?? '{}').at ?? 0 }); } catch { keys.push({ k, at: 0 }); }
    }
    keys.sort((a, b) => b.at - a.at).slice(MAX_WEEK_CACHE_ENTRIES).forEach(({ k }) => sessionStorage.removeItem(k));
  } catch {
    // sessionStorage unavailable: memory cache only.
  }
}

/** Drop every cached week of other people (on stop, or a student change). */
export function clearCompareCache(): void {
  memoryCache.clear();
  try {
    const drop: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(WEEK_CACHE_PREFIX)) drop.push(k);
    }
    drop.forEach((k) => sessionStorage.removeItem(k));
  } catch { /* ignore */ }
}

export interface FetchCompareOptions {
  origin?: string;
  now?: Date;
  /** Injected in tests; defaults to the serialized Lectio queue. */
  fetcher?: (url: string) => Promise<Response>;
}

const defaultFetcher = (url: string) =>
  lectioFetch(url, { credentials: 'include', lane: 'user', redirect: 'manual', cacheTtlMs: 5 * 60 * 1000 });

export async function fetchCompareWeek(
  schoolId: string,
  target: CompareTarget,
  weekParam: string,
  weekDates: string[],
  options: FetchCompareOptions = {},
): Promise<CompareResult> {
  if (isScheduleCompareOff()) return { kind: 'error' };
  const now = options.now ?? new Date();
  const key = cacheKey(schoolId, target, weekParam);
  const cached = readCache(key, now.getTime());
  if (cached) return { kind: 'ok', lessons: cached };

  const origin = options.origin ?? window.location.origin;
  let response: Response;
  try {
    response = await (options.fetcher ?? defaultFetcher)(buildCompareUrl(origin, schoolId, target, weekParam));
  } catch {
    return { kind: 'error' };
  }
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) return { kind: 'logged-out' };
  if (isLoginUrl(response.url || '')) return { kind: 'logged-out' };
  if (!response.ok) return { kind: 'error' };
  const html = await response.text();
  if (isLoginHtml(html)) return { kind: 'logged-out' };
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const result = await parseCompareWeek(doc, target, weekDates, now);
  if (result.kind === 'ok') writeCache(key, result.lessons, now.getTime());
  return result;
}

// ── Active target (this tab only) ──────────────────────────────────────

function isTarget(value: unknown): value is CompareTarget {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (v.kind === 'elev' || v.kind === 'laerer') && typeof v.id === 'string' && /^\d{1,20}$/.test(v.id) && typeof v.name === 'string';
}

/** Who the student is comparing with in this tab (survives week navigation). */
export function getCompareTarget(schoolId: string): CompareTarget | null {
  try {
    const raw = sessionStorage.getItem(TARGET_KEY_PREFIX + schoolId);
    const parsed = raw ? JSON.parse(raw) : null;
    return isTarget(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function setCompareTarget(schoolId: string, target: CompareTarget | null): void {
  try {
    if (target) sessionStorage.setItem(TARGET_KEY_PREFIX + schoolId, JSON.stringify(target));
    else {
      sessionStorage.removeItem(TARGET_KEY_PREFIX + schoolId);
      clearCompareCache();
    }
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(COMPARE_CHANGED_EVENT));
}

/** Group lessons by date. */
export function lessonsByDate(lessons: CompareLesson[]): Map<string, CompareLesson[]> {
  const out = new Map<string, CompareLesson[]>();
  for (const lesson of lessons) {
    const list = out.get(lesson.date) ?? [];
    list.push(lesson);
    out.set(lesson.date, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.start - b.start || a.end - b.end);
  return out;
}
