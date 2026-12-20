// What the toolbar popup and the toolbar badge show. Pure functions over state
// the extension already keeps in `browser.storage.local`: the notification
// engine's snapshot/feed (lib/notifications) and the popup's copies that open
// Lectio tabs write (lib/popup/page-bridge.ts): today's schedule cache, the
// own week schedule (lib/popup/week-mirror.ts) and the unread message count.
// Nothing here talks to Lectio: the popup only reads what open Lectio tabs
// already stored.

import type { FeedEntry, LectioContext, LessonItem, NotifySettings, PollState, Snapshot } from '@/lib/notifications/types';
import { isWeekMirror, liveWeekEntries, weekEntryLessons, weekKeyOfDate, type PopupWeekMirror } from './week-mirror';

/** `browser.storage.local` key of the popup's copy of today's schedule. */
export const POPUP_SCHEDULE_KEY = 'bl-popup-schedule-v1';

/** One lesson of today's schedule cache (lib/schedule-cache.ts `ScheduleBlock`, slimmed). */
export interface PopupScheduleBlock {
  /** Minutes since local midnight. */
  start: number;
  end: number;
  label: string;
  cancelled?: boolean;
  url?: string;
}

/**
 * Today's schedule as a Lectio tab last saw it, copied from the page's own
 * schedule cache so the popup can show the next lesson even with
 * notifications off (the popup cannot read lectio.dk localStorage).
 */
export interface PopupScheduleMirror {
  version: 1;
  schoolId: string;
  studentId: string | null;
  /** Local YYYY-MM-DD the blocks belong to. */
  date: string;
  /** When Lectio's schedule page was fetched for these blocks. */
  fetchedAt: number;
  blocks: PopupScheduleBlock[];
}

/** `browser.storage.local` key of the popup's copy of the unread message count. */
export const POPUP_UNREAD_KEY = 'bl-popup-unread';

/**
 * Unread Lectio messages as a Lectio tab last counted them (the same number as
 * the sidebar badge, muted threads excluded), so the popup can show it with
 * notifications off.
 */
export interface PopupUnreadMirror {
  count: number;
  /** When Lectio was read for this count. */
  at: number;
  schoolId: string;
  studentId: string | null;
}

export interface PopupInput {
  settings: NotifySettings;
  context: LectioContext | null;
  state: PollState;
  snapshot: Snapshot | null;
  feed: FeedEntry[];
  mirror?: PopupScheduleMirror | null;
  week?: PopupWeekMirror | null;
  unread?: PopupUnreadMirror | null;
}

export interface PopupLesson {
  lesson: LessonItem;
  /** The lesson is running right now (start <= now < end). */
  ongoing: boolean;
  startsAt: number;
  endsAt: number;
}

/**
 * `found`: a running/next lesson. `none`: we know the schedule and nothing is
 * left in it (`scope` says how far we can see). `unknown`: no usable schedule
 * yet (never opened Lectio, another student's data, or too old to trust).
 */
export type LessonState = 'found' | 'none' | 'unknown';

export interface PopupSummary {
  /** Notification polling is switched on. */
  notificationsOn: boolean;
  lessonState: LessonState;
  nextLesson: PopupLesson | null;
  /** How far the known schedule reaches: the fetched week(s), or only today. */
  scope: 'week' | 'today';
  /** Unread Lectio messages (notification snapshot, else a tab's copy); null when unknown. */
  unreadMessages: number | null;
  /** When the unread count came from a tab's copy: when that tab read it. Null for the snapshot count. */
  unreadAt: number | null;
  /** Unread entries in BetterLectio's notification center. */
  unreadFeed: number;
  recentUnread: FeedEntry[];
  /** Last time an open Lectio tab successfully read Lectio for us; null when unknown. */
  checkedAt: number | null;
}

/** Past this, a schedule with nothing upcoming says more about its age than about the student's week. */
const SCHEDULE_TRUST_MS = 24 * 60 * 60 * 1000;

/** Local timestamp for a lesson's YYYY-MM-DD date and HH:MM time. */
export function lessonTime(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])).getTime();
}

export function localISODate(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function minutesToTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

/** The running lesson, or else the next one. Cancelled and all-day bricks are skipped. */
export function nextOf(lessons: readonly LessonItem[], now: number): PopupLesson | null {
  let best: PopupLesson | null = null;
  for (const lesson of lessons) {
    if (lesson.cancelled) continue;
    const startsAt = lessonTime(lesson.date, lesson.start);
    const endsAt = lessonTime(lesson.date, lesson.end);
    if (startsAt === null || endsAt === null || endsAt <= now) continue;
    if (!best || startsAt < best.startsAt) best = { lesson, ongoing: startsAt <= now, startsAt, endsAt };
  }
  return best;
}

/** The running lesson, or else the next one, from the stored notification snapshot. */
export function findNextLesson(snapshot: Snapshot | null, now: number): PopupLesson | null {
  return nextOf(snapshot?.schedule?.lessons ?? [], now);
}

/** Mirror blocks as snapshot-shaped lessons. Holds are already display names (`label`). */
export function mirrorLessons(mirror: PopupScheduleMirror): LessonItem[] {
  return mirror.blocks.filter((block) => block && Number.isFinite(block.start) && Number.isFinite(block.end) && typeof block.label === 'string').map((block, index) => ({
    key: `mirror:${mirror.date}:${index}`,
    date: mirror.date,
    start: minutesToTime(block.start),
    end: minutesToTime(block.end),
    title: block.label,
    hold: '',
    teachers: [],
    room: '',
    cancelled: Boolean(block.cancelled),
    url: block.url ?? '',
  }));
}

function snapshotBelongsTo(snapshot: Snapshot, context: LectioContext | null): boolean {
  return !context || snapshot.owner === `${context.schoolId}:${context.elevId}`;
}

function mirrorBelongsTo(mirror: { schoolId: string; studentId: string | null }, context: LectioContext | null): boolean {
  if (!context) return true;
  if (mirror.schoolId !== context.schoolId) return false;
  return mirror.studentId === null || mirror.studentId === context.elevId;
}

/** Shape check for a value read back from storage. */
export function isScheduleMirror(value: unknown): value is PopupScheduleMirror {
  if (!value || typeof value !== 'object') return false;
  const m = value as PopupScheduleMirror;
  return m.version === 1 && typeof m.schoolId === 'string'
    && typeof m.date === 'string' && typeof m.fetchedAt === 'number' && Array.isArray(m.blocks);
}

/** A mirror copy younger than this with the same lessons is not rewritten. */
export const MIRROR_REWRITE_AFTER_MS = 10 * 60 * 1000;

/** Today's schedule cache blocks (lib/schedule-cache.ts `ScheduleBlock`) as the popup's copy. */
export function buildScheduleMirror(
  blocks: readonly { start: number; end: number; label: string; cancelled?: boolean; activityUrl?: string }[],
  owner: { schoolId: string; studentId: string | null },
  fetchedAt: number,
): PopupScheduleMirror {
  return {
    version: 1,
    schoolId: owner.schoolId,
    studentId: owner.studentId,
    date: localISODate(fetchedAt),
    fetchedAt,
    blocks: blocks
      .filter((block) => Number.isFinite(block.start) && Number.isFinite(block.end) && typeof block.label === 'string')
      .map((block): PopupScheduleBlock => ({
        start: block.start,
        end: block.end,
        label: block.label,
        ...(block.cancelled ? { cancelled: true } : {}),
        ...(block.activityUrl ? { url: block.activityUrl } : {}),
      })),
  };
}

/** Rewrite only when the lessons, the day or the owner changed, or the stored copy is getting old. */
export function shouldWriteMirror(previous: unknown, next: PopupScheduleMirror): boolean {
  if (!isScheduleMirror(previous)) return true;
  if (previous.schoolId !== next.schoolId || previous.studentId !== next.studentId || previous.date !== next.date) return true;
  if (JSON.stringify(previous.blocks) !== JSON.stringify(next.blocks)) return true;
  return next.fetchedAt - previous.fetchedAt >= MIRROR_REWRITE_AFTER_MS;
}

/** Shape check for a stored unread copy. */
export function isUnreadMirror(value: unknown): value is PopupUnreadMirror {
  if (!value || typeof value !== 'object') return false;
  const m = value as PopupUnreadMirror;
  return typeof m.count === 'number' && Number.isFinite(m.count) && m.count >= 0
    && typeof m.at === 'number' && Number.isFinite(m.at)
    && typeof m.schoolId === 'string' && (m.studentId === null || typeof m.studentId === 'string');
}

/** Rewrite the unread copy only when the count or owner changed, or it is getting old. */
export function shouldWriteUnreadMirror(previous: unknown, next: PopupUnreadMirror): boolean {
  if (!isUnreadMirror(previous)) return true;
  if (previous.count !== next.count || previous.schoolId !== next.schoolId || previous.studentId !== next.studentId) return true;
  return next.at - previous.at >= MIRROR_REWRITE_AFTER_MS;
}

/** Past this, the popup says when the unread count was read ("kl. 14.05"). */
export const UNREAD_STALE_MS = 2 * 60 * 60 * 1000;
/** Past this, a copied unread count is not shown at all. */
export const UNREAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type PopupLocale = 'da' | 'en';

const DA_WEEKDAYS = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DA_MONTHS = ['jan.', 'feb.', 'mar.', 'apr.', 'maj', 'jun.', 'jul.', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "8.10" (Danish) / "08:10" (English) for a local timestamp. */
export function clockText(at: number, locale: PopupLocale): string {
  const d = new Date(at);
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return locale === 'da' ? `${d.getHours()}.${minutes}` : `${String(d.getHours()).padStart(2, '0')}:${minutes}`;
}

function sameLocalDay(a: number, b: number): boolean {
  return localISODate(a) === localISODate(b);
}

/**
 * When the next lesson is: "i dag · 8.10–9.40" today, otherwise the weekday
 * and date, "mandag 4. jan. · 8.10–9.40" (also for tomorrow, so a Sunday
 * says which day). A running lesson says "til 9.40".
 */
export function lessonWhen(next: PopupLesson, now: number, locale: PopupLocale = 'da'): string {
  const range = `${clockText(next.startsAt, locale)}–${clockText(next.endsAt, locale)}`;
  if (next.ongoing) return locale === 'da' ? `til ${clockText(next.endsAt, locale)}` : `until ${clockText(next.endsAt, locale)}`;
  if (sameLocalDay(next.startsAt, now)) return `${locale === 'da' ? 'i dag' : 'Today'} · ${range}`;
  const d = new Date(next.startsAt);
  const day = locale === 'da'
    ? `${DA_WEEKDAYS[d.getDay()]} ${d.getDate()}. ${DA_MONTHS[d.getMonth()]}`
    : `${EN_WEEKDAYS[d.getDay()]} ${d.getDate()} ${EN_MONTHS[d.getMonth()]}`;
  return `${day} · ${range}`;
}

/**
 * Hint next to an unread count copied from a tab: null while it is under 2 h
 * old, then when it was read: "kl. 14.05", "i går kl. 14.05", "18. dec. kl. 14.05".
 */
export function unreadAgeHint(at: number | null, now: number, locale: PopupLocale = 'da'): string | null {
  if (at === null || now - at <= UNREAD_STALE_MS) return null;
  const time = clockText(at, locale);
  if (sameLocalDay(at, now)) return locale === 'da' ? `kl. ${time}` : `at ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameLocalDay(at, yesterday.getTime())) return locale === 'da' ? `i går kl. ${time}` : `yesterday ${time}`;
  const d = new Date(at);
  return locale === 'da'
    ? `${d.getDate()}. ${DA_MONTHS[d.getMonth()]} kl. ${time}`
    : `${d.getDate()} ${EN_MONTHS[d.getMonth()]} ${time}`;
}

interface LessonSource {
  /** When this source read Lectio. */
  at: number;
  /** Dates (YYYY-MM-DD) this source knows the whole day of. */
  covers: (date: string) => boolean;
  lessons: LessonItem[];
}

/** For every date, the lessons of the newest source that knows that day. */
function mergeSources(sources: readonly LessonSource[]): LessonItem[] {
  const newestFor = (date: string): LessonSource | null => {
    let best: LessonSource | null = null;
    for (const source of sources) {
      if (source.covers(date) && (!best || source.at > best.at)) best = source;
    }
    return best;
  };
  const out: LessonItem[] = [];
  for (const source of sources) {
    for (const lesson of source.lessons) {
      if (newestFor(lesson.date) === source) out.push(lesson);
    }
  }
  return out;
}

export function unreadFeedCount(settings: NotifySettings, feed: FeedEntry[]): number {
  if (!settings.enabled) return 0;
  return feed.filter((entry) => !entry.read).length;
}

export function summarize(input: PopupInput, now: number): PopupSummary {
  const notificationsOn = input.settings.enabled;
  const today = localISODate(now);

  const snapshotOwned = input.snapshot && snapshotBelongsTo(input.snapshot, input.context) ? input.snapshot : null;
  const snapshotSchedule = snapshotOwned?.schedule ?? null;
  const mirror = input.mirror && isScheduleMirror(input.mirror) && mirrorBelongsTo(input.mirror, input.context)
    && input.mirror.date === today
    ? input.mirror
    : null;
  const weeks = input.week && isWeekMirror(input.week) && mirrorBelongsTo(input.week, input.context)
    ? liveWeekEntries(input.week, now)
    : [];

  // Each day's lessons come from whichever source saw that day of Lectio last.
  const sources: LessonSource[] = [];
  if (snapshotSchedule) {
    const lessons = snapshotSchedule.lessons ?? [];
    const lessonDates = new Set(lessons.map((lesson) => lesson.date));
    const snapshotWeeks = new Set(snapshotSchedule.weeks ?? []);
    sources.push({
      at: snapshotSchedule.takenAt,
      covers: (date) => lessonDates.has(date) || snapshotWeeks.has(weekKeyOfDate(date)),
      lessons,
    });
  }
  for (const entry of weeks) {
    const days = new Set(entry.days);
    sources.push({ at: entry.fetchedAt, covers: (date) => days.has(date), lessons: weekEntryLessons(entry) });
  }
  if (mirror) {
    sources.push({ at: mirror.fetchedAt, covers: (date) => date === today, lessons: mirrorLessons(mirror) });
  }

  const nextLesson = nextOf(mergeSources(sources), now);
  const newestSchedule = sources.reduce((max, source) => Math.max(max, source.at), 0);
  const lessonState: LessonState = nextLesson
    ? 'found'
    : sources.length > 0 && now - newestSchedule <= SCHEDULE_TRUST_MS ? 'none' : 'unknown';

  const unreadFeed = unreadFeedCount(input.settings, input.feed);
  const messages = notificationsOn ? snapshotOwned?.messages : undefined;
  const unreadCopy = !messages && input.unread && isUnreadMirror(input.unread) && mirrorBelongsTo(input.unread, input.context)
    && now - input.unread.at <= UNREAD_MAX_AGE_MS
    ? input.unread
    : null;
  const unreadMessages = messages
    ? messages.items.filter((m) => m.unread).length
    : unreadCopy ? unreadCopy.count : null;

  const polledAt = notificationsOn ? input.state.lastOkAt ?? null : null;
  const copiedAt = [mirror?.fetchedAt, ...weeks.map((entry) => entry.fetchedAt)]
    .filter((at): at is number => typeof at === 'number');
  const checkedAt = polledAt === null && copiedAt.length === 0 ? null : Math.max(polledAt ?? 0, ...copiedAt);

  return {
    notificationsOn,
    lessonState,
    nextLesson,
    scope: snapshotSchedule || weeks.length > 0 ? 'week' : 'today',
    unreadMessages,
    unreadAt: unreadCopy ? unreadCopy.at : null,
    unreadFeed,
    recentUnread: notificationsOn ? input.feed.filter((entry) => !entry.read).slice(0, 5) : [],
    checkedAt,
  };
}

/** Toolbar badge text: '' hides the badge. */
export function badgeText(count: number): string {
  if (count <= 0) return '';
  return count > 99 ? '99+' : String(count);
}
