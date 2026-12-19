// What the toolbar popup and the toolbar badge show. Pure functions over state
// the extension already keeps in `browser.storage.local`: the notification
// engine's snapshot/feed (lib/notifications) and the popup's copy of today's
// schedule cache (lib/popup/page-bridge.ts). Nothing here talks to Lectio:
// the popup only reads what open Lectio tabs already stored.

import type { FeedEntry, LectioContext, LessonItem, NotifySettings, PollState, Snapshot } from '@/lib/notifications/types';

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

export interface PopupInput {
  settings: NotifySettings;
  context: LectioContext | null;
  state: PollState;
  snapshot: Snapshot | null;
  feed: FeedEntry[];
  mirror?: PopupScheduleMirror | null;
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
  /** Unread Lectio messages in the last message snapshot; null when unknown or notifications are off. */
  unreadMessages: number | null;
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

function mirrorBelongsTo(mirror: PopupScheduleMirror, context: LectioContext | null): boolean {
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

export function unreadFeedCount(settings: NotifySettings, feed: FeedEntry[]): number {
  if (!settings.enabled) return 0;
  return feed.filter((entry) => !entry.read).length;
}

export function summarize(input: PopupInput, now: number): PopupSummary {
  const notificationsOn = input.settings.enabled;
  const today = localISODate(now);

  const snapshotSchedule = input.snapshot?.schedule && snapshotBelongsTo(input.snapshot, input.context)
    ? input.snapshot.schedule
    : null;
  const mirror = input.mirror && isScheduleMirror(input.mirror) && mirrorBelongsTo(input.mirror, input.context)
    && input.mirror.date === today
    ? input.mirror
    : null;
  // Today's lessons come from whichever source saw Lectio last.
  const useMirror = Boolean(mirror && (!snapshotSchedule || mirror.fetchedAt > snapshotSchedule.takenAt));

  const lessons: LessonItem[] = [
    ...(snapshotSchedule?.lessons ?? []).filter((lesson) => !useMirror || lesson.date !== today),
    ...(useMirror && mirror ? mirrorLessons(mirror) : []),
  ];
  const nextLesson = nextOf(lessons, now);
  const newestSchedule = Math.max(snapshotSchedule?.takenAt ?? 0, useMirror && mirror ? mirror.fetchedAt : 0);
  const lessonState: LessonState = nextLesson
    ? 'found'
    : (snapshotSchedule || mirror) && now - newestSchedule <= SCHEDULE_TRUST_MS ? 'none' : 'unknown';

  const unreadFeed = unreadFeedCount(input.settings, input.feed);
  const messages = notificationsOn ? input.snapshot?.messages : undefined;
  const polledAt = notificationsOn ? input.state.lastOkAt ?? null : null;
  const mirrorAt = mirror?.fetchedAt ?? null;
  const checkedAt = polledAt === null && mirrorAt === null ? null : Math.max(polledAt ?? 0, mirrorAt ?? 0);

  return {
    notificationsOn,
    lessonState,
    nextLesson,
    scope: snapshotSchedule ? 'week' : 'today',
    unreadMessages: messages ? messages.items.filter((m) => m.unread).length : null,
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
