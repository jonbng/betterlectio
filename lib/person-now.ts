/**
 * "Lige nu" for a person card: where a student or teacher is right now,
 * from their own SkemaNy week as Lectio shows it to the viewer.
 *
 *   Nu: Matematik i 204 til 11:10   (in a lesson)
 *   Fri indtil 12:15                (between lessons)
 *   Møder 08:15                     (before the first lesson)
 *   Har fri resten af dagen         (after the last lesson)
 *   Ikke på skolen i dag            (lessons this week, none today)
 *
 * Name protection (navnebeskyttelse): only a page that is that person's
 * schedule counts (the shared identity guard in `parseScheduleWeekFor`); a
 * blocked, redirected or empty week shows nothing at all.
 *
 * One GET per card the student opens, through the serialized Lectio queue
 * (read only), kept in memory and this tab's sessionStorage for the session.
 * Only today's lessons are kept, and only start/end/subject/room.
 *
 * `personNowAt` and friends are pure and tested in `person-now.test.ts`.
 */

import { isLectioBackgroundPaused, isLoginHtml, isLoginUrl, lectioFetch } from '@/lib/lectio-fetch';
import { formatLectioWeekParam } from '@/lib/iso-week';
import { getRemoteOverride, isRemoteNative, ALL_PAGES_KEY } from '@/lib/remote-config';
import { parseClock } from '@/lib/schedule-free-time';
import { parseScheduleWeekFor, type SyncLesson } from '@/lib/schedule-week-parse';
import { readSchoolYear, schoolYearStatus } from '@/lib/school-year';

export interface NowLesson {
  start: number;
  end: number;
  title: string;
  room: string | null;
  cancelled: boolean;
}

/** What we keep per person: today's lessons and whether the week had any. */
export interface PersonDay {
  date: string;
  lessons: NowLesson[];
  weekHasLessons: boolean;
}

export type PersonNow =
  | { kind: 'in-lesson'; lesson: NowLesson; until: number }
  | { kind: 'free-until'; until: number; next: NowLesson }
  | { kind: 'before-school'; from: number; next: NowLesson }
  | { kind: 'done' }
  | { kind: 'not-at-school' };

/** Back-to-back lessons closer than this read as one block ("til 11:10" = end of the block). */
const BLOCK_GAP_MIN = 10;

function isReal(lesson: NowLesson): boolean {
  return !lesson.cancelled && lesson.end > lesson.start;
}

/**
 * Status at minute `at` of `day`. Null = show nothing: no data, an empty
 * week (blocked or not visible to the viewer), or a weekend/holiday without
 * lessons.
 */
export function personNowAt(day: PersonDay | null, at: number, isSchoolDay: boolean): PersonNow | null {
  if (!day || !day.weekHasLessons) return null;
  const lessons = day.lessons.filter(isReal).sort((a, b) => a.start - b.start || a.end - b.end);
  if (lessons.length === 0) return isSchoolDay ? { kind: 'not-at-school' } : null;

  const current = lessons.filter((l) => l.start <= at && at < l.end).sort((a, b) => b.end - a.end)[0];
  if (current) {
    // A lesson straight after this one (short break) extends "til".
    let until = current.end;
    for (const next of lessons) {
      if (next.start >= current.start && next.start - until < BLOCK_GAP_MIN && next.end > until && next.title === current.title) {
        until = next.end;
      }
    }
    return { kind: 'in-lesson', lesson: current, until };
  }
  const next = lessons.find((l) => l.start > at);
  if (!next) return { kind: 'done' };
  if (lessons[0] === next) return { kind: 'before-school', from: next.start, next };
  return { kind: 'free-until', until: next.start, next };
}

/** Real lessons of the day for the mini strip (cancelled ones dropped). */
export function stripLessons(day: PersonDay | null): NowLesson[] {
  if (!day) return [];
  return day.lessons.filter(isReal).sort((a, b) => a.start - b.start);
}

/** Week rows → the slim per-day record we keep. */
export function personDayFromWeek(lessons: readonly SyncLesson[], date: string): PersonDay {
  const timed: Array<NowLesson & { date: string }> = [];
  for (const lesson of lessons) {
    const start = parseClock(lesson.start_time);
    const end = parseClock(lesson.end_time);
    if (start === null || end === null || end <= start) continue;
    timed.push({
      date: lesson.lesson_date,
      start,
      end,
      title: lesson.title.slice(0, 80),
      room: lesson.room ? lesson.room.slice(0, 40) : null,
      cancelled: lesson.status === 'cancelled',
    });
  }
  return {
    date,
    lessons: timed.filter((l) => l.date === date).map(({ date: _d, ...rest }) => rest),
    weekHasLessons: timed.some((l) => !l.cancelled),
  };
}

// ── Identity ────────────────────────────────────────────────────────────

export interface PersonTarget {
  param: 'elevid' | 'laererid';
  id: string;
}

/** Card id ("S123…" student, "T45…" teacher) → schedule owner, else null (classes, rooms, …). */
export function personTargetFromCardId(cardId: string): PersonTarget | null {
  const m = /^([ST])(\d{1,20})$/.exec(cardId);
  if (!m) return null;
  return { param: m[1] === 'S' ? 'elevid' : 'laererid', id: m[2] };
}

export function buildPersonWeekUrl(origin: string, schoolId: string, target: PersonTarget, date: Date): string {
  const url = new URL(`/lectio/${schoolId}/SkemaNy.aspx`, origin);
  url.searchParams.set('type', target.param === 'elevid' ? 'elev' : 'laerer');
  url.searchParams.set(target.param, target.id);
  url.searchParams.set('week', formatLectioWeekParam(date));
  return url.href;
}

// ── Kill switch ─────────────────────────────────────────────────────────

export const PERSON_NOW_REMOTE_KEY = 'personNow';

/** Off by an exact `personNow` rule (the `*` wildcard alone does not count) or the `schedule` key. */
export function isPersonNowOff(): boolean {
  try {
    const own = getRemoteOverride('personNow');
    if (own.mode === 'native' && own.matchedKey !== ALL_PAGES_KEY) return true;
    return isRemoteNative('schedule');
  } catch {
    return false;
  }
}

// ── Fetch + session cache ───────────────────────────────────────────────

export type PersonDayResult =
  | { kind: 'ok'; day: PersonDay }
  /** Not visible to the viewer (name protection, no access, other year, wrong week). */
  | { kind: 'hidden' }
  /** Logged out or the queue paused background work. */
  | { kind: 'paused' }
  | { kind: 'error' };

const CACHE_PREFIX = 'bl-person-now-v1:';
const MAX_ENTRIES = 60;
const memory = new Map<string, PersonDay | 'hidden'>();

function cacheKey(schoolId: string, cardId: string, date: string): string {
  return `${schoolId}:${cardId}:${date}`;
}

function localIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Cached result for today, or undefined when this person was not opened yet this session. */
export function getCachedPersonDay(schoolId: string, cardId: string, now = new Date()): PersonDay | 'hidden' | undefined {
  const key = cacheKey(schoolId, cardId, localIso(now));
  const mem = memory.get(key);
  if (mem) return mem;
  try {
    const raw = sessionStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as PersonDay | 'hidden';
    if (parsed !== 'hidden' && (!parsed || !Array.isArray(parsed.lessons))) return undefined;
    memory.set(key, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

function writeCache(key: string, value: PersonDay | 'hidden'): void {
  memory.set(key, value);
  if (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest) memory.delete(oldest);
  }
  try {
    sessionStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch { /* memory only */ }
}

/** Validate a fetched SkemaNy page for `target` and keep only `date`'s lessons. */
export async function parsePersonWeek(doc: Document, target: PersonTarget, date: string, now = new Date()): Promise<PersonDayResult> {
  if (schoolYearStatus(readSchoolYear(doc), now).kind === 'other') return { kind: 'hidden' };
  let lessons: SyncLesson[];
  try {
    lessons = await parseScheduleWeekFor(doc, target);
  } catch {
    return { kind: 'hidden' };
  }
  const dates = new Set(Array.from(doc.querySelectorAll('table.s2skema td[data-date]'), (c) => c.getAttribute('data-date') ?? ''));
  if (!dates.has(date)) {
    // Weekend columns may be missing; any date of the same Mon–Fri is enough.
    const [y, m, d] = date.split('-').map(Number);
    const wanted = formatLectioWeekParam(new Date(y, m - 1, d));
    const same = Array.from(dates).some((iso) => {
      const [yy, mm, dd] = iso.split('-').map(Number);
      return !!yy && formatLectioWeekParam(new Date(yy, mm - 1, dd)) === wanted;
    });
    if (!same) return { kind: 'hidden' };
  }
  return { kind: 'ok', day: personDayFromWeek(lessons, date) };
}

export interface FetchPersonOptions {
  /** `user` when the student clicked, `background` for automatic loads. */
  lane?: 'user' | 'background';
  origin?: string;
  now?: Date;
  fetcher?: (url: string, lane: 'user' | 'background') => Promise<Response>;
}

const defaultFetcher = (url: string, lane: 'user' | 'background') =>
  lectioFetch(url, { credentials: 'include', lane, redirect: 'manual', cacheTtlMs: 0 }); // own session cache below

const inflight = new Map<string, Promise<PersonDayResult>>();

/** Today's lessons for a person card id. One request per person per session. */
export async function fetchPersonDay(schoolId: string, cardId: string, options: FetchPersonOptions = {}): Promise<PersonDayResult> {
  const target = personTargetFromCardId(cardId);
  if (!target || isPersonNowOff()) return { kind: 'hidden' };
  const now = options.now ?? new Date();
  const date = localIso(now);
  const cached = getCachedPersonDay(schoolId, cardId, now);
  if (cached === 'hidden') return { kind: 'hidden' };
  if (cached) return { kind: 'ok', day: cached };

  const key = cacheKey(schoolId, cardId, date);
  const running = inflight.get(key);
  if (running) return running;
  const task = (async (): Promise<PersonDayResult> => {
    const lane = options.lane ?? 'user';
    let response: Response;
    try {
      response = await (options.fetcher ?? defaultFetcher)(buildPersonWeekUrl(options.origin ?? window.location.origin, schoolId, target, now), lane);
    } catch (err) {
      return isLectioBackgroundPaused(err) ? { kind: 'paused' } : { kind: 'error' };
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) return { kind: 'paused' };
    if (isLoginUrl(response.url || '')) return { kind: 'paused' };
    if (!response.ok) return { kind: 'error' };
    const html = await response.text();
    if (isLoginHtml(html)) return { kind: 'paused' };
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const result = await parsePersonWeek(doc, target, date, now);
    if (result.kind === 'ok') writeCache(key, result.day);
    else if (result.kind === 'hidden') writeCache(key, 'hidden');
    return result;
  })();
  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

/** Test hook. */
export function clearPersonNowCache(): void {
  memory.clear();
  inflight.clear();
}
