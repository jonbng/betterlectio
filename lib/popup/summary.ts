// What the toolbar popup and the toolbar badge show. Pure functions over the
// notification engine's existing state in `browser.storage.local`
// (lib/notifications). Nothing here talks to Lectio: the popup only reads
// what the in-tab poller already stored.

import type { FeedEntry, LectioContext, LessonItem, NotifySettings, PollState, Snapshot } from '@/lib/notifications/types';

export interface PopupInput {
  settings: NotifySettings;
  context: LectioContext | null;
  state: PollState;
  snapshot: Snapshot | null;
  feed: FeedEntry[];
}

export interface PopupLesson {
  lesson: LessonItem;
  /** The lesson is running right now (start <= now < end). */
  ongoing: boolean;
  startsAt: number;
  endsAt: number;
}

export interface PopupSummary {
  /** Notifications switched on and a Lectio login seen at least once. */
  ready: boolean;
  nextLesson: PopupLesson | null;
  /** Unread Lectio messages in the last message snapshot; null when unknown. */
  unreadMessages: number | null;
  /** Unread entries in BetterLectio's notification center. */
  unreadFeed: number;
  recentUnread: FeedEntry[];
  /** Last successful check of Lectio; null when it never succeeded. */
  checkedAt: number | null;
}

/** Local timestamp for a lesson's YYYY-MM-DD date and HH:MM time. */
export function lessonTime(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])).getTime();
}

/** The running lesson, or else the next one, from the stored schedule. Cancelled and all-day bricks are skipped. */
export function findNextLesson(snapshot: Snapshot | null, now: number): PopupLesson | null {
  let best: PopupLesson | null = null;
  for (const lesson of snapshot?.schedule?.lessons ?? []) {
    if (lesson.cancelled) continue;
    const startsAt = lessonTime(lesson.date, lesson.start);
    const endsAt = lessonTime(lesson.date, lesson.end);
    if (startsAt === null || endsAt === null || endsAt <= now) continue;
    if (!best || startsAt < best.startsAt) best = { lesson, ongoing: startsAt <= now, startsAt, endsAt };
  }
  return best;
}

export function unreadFeedCount(settings: NotifySettings, feed: FeedEntry[]): number {
  if (!settings.enabled) return 0;
  return feed.filter((entry) => !entry.read).length;
}

export function summarize(input: PopupInput, now: number): PopupSummary {
  const unreadFeed = unreadFeedCount(input.settings, input.feed);
  const messages = input.snapshot?.messages;
  return {
    ready: input.settings.enabled && input.context !== null,
    nextLesson: findNextLesson(input.snapshot, now),
    unreadMessages: messages ? messages.items.filter((m) => m.unread).length : null,
    unreadFeed,
    recentUnread: input.settings.enabled ? input.feed.filter((entry) => !entry.read).slice(0, 5) : [],
    checkedAt: input.state.lastOkAt ?? null,
  };
}

/** Toolbar badge text: '' hides the badge. */
export function badgeText(count: number): string {
  if (count <= 0) return '';
  return count > 99 ? '99+' : String(count);
}
