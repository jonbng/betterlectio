// Shared types and storage keys for Lectio change notifications.
//
// All state lives in `browser.storage.local` (the existing `storage`
// permission), shared by every Lectio tab. No manifest changes are needed.

export type NotifyType = 'schedule' | 'messages' | 'assignments' | 'grades';

export const NOTIFY_TYPES: readonly NotifyType[] = ['schedule', 'messages', 'assignments', 'grades'];

export type NotifyLocale = 'da' | 'en';

export interface NotifySettings {
  /** Master switch. OFF by default; only turned on by an explicit user action. */
  enabled: boolean;
  types: Record<NotifyType, boolean>;
  /**
   * Also show OS notifications through the Web Notifications API on the
   * lectio.dk origin (asked on click; no extension permission). In-app
   * toasts and the notification center work without it.
   */
  desktop: boolean;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  enabled: false,
  types: { schedule: true, messages: true, assignments: true, grades: true },
  desktop: false,
};

/**
 * Who/where to poll, plus the freshness signal that gates every poll. Written
 * by the content script on every authenticated Lectio page and refreshed by
 * every successful poll.
 */
export interface LectioContext {
  /** e.g. https://www.lectio.dk */
  origin: string;
  schoolId: string;
  elevId: string;
  locale: NotifyLocale;
  /** Last time Lectio answered with an authenticated page (page load or poll). */
  lastAuthAt: number;
}

/** Where a poll cycle runs. A future background (alarms) trigger would add a value here. */
export type PollDriver = 'tab';

/**
 * `paused-school-year`: a fetched page showed that the student selected another
 * school year in Lectio (kept in the server session). Nothing is diffed or
 * announced until a page shows the current year again.
 */
export type PollStatus = 'idle' | 'ok' | 'waiting-for-lectio' | 'error' | 'paused-school-year';

export interface PollState {
  status: PollStatus;
  consecutiveFailures: number;
  /** Shared schedule across tabs and the background driver. */
  nextRunAt?: number;
  lastRunAt?: number;
  lastOkAt?: number;
  /** Per-source time of the last successful fetch (sources have different intervals). */
  lastFetched: Partial<Record<NotifyType, number>>;
  /** Sources whose page stopped parsing are skipped until this time. */
  sourceBackoffUntil?: Partial<Record<NotifyType, number>>;
  /** Short machine-readable reason for the last failure, shown in settings. */
  lastError?: string;
  /** Which trigger ran last. Only 'tab' exists today; see engine.ts. */
  lastDriver?: PollDriver;
  /** Set while paused because another school year is selected in Lectio. */
  schoolYearPause?: { selected: number; current: number; since: number };
}

export const DEFAULT_POLL_STATE: PollState = {
  status: 'idle',
  consecutiveFailures: 0,
  lastFetched: {},
};

export interface PromptState {
  shownAt?: number;
  answer?: 'accepted' | 'dismissed';
}

// ── Normalised items (what we keep in the snapshot) ────────────────────

export interface LessonItem {
  /** Lectio's data-brikid, e.g. ABS123 — stable across edits of the same lesson. */
  key: string;
  /** YYYY-MM-DD (from the day column's data-date). */
  date: string;
  /** HH:MM or '' for all-day bricks. */
  start: string;
  end: string;
  title: string;
  hold: string;
  teachers: string[];
  room: string;
  cancelled: boolean;
  /** Absolute activity URL. */
  url: string;
}

export interface MessageItem {
  id: string;
  subject: string;
  sender: string;
  dateText: string;
  unread: boolean;
}

export interface AssignmentItem {
  id: string;
  title: string;
  hold: string;
  deadlineText: string;
  status: 'venter' | 'mangler' | 'afleveret';
  grade: string;
  /** Absolute URL of the assignment page. */
  url: string;
}

export interface GradeItem {
  /** `${hold}|${columnKey}` */
  key: string;
  hold: string;
  fag: string;
  column: string;
  grade: string;
}

export interface ScheduleSection {
  takenAt: number;
  /** ISO week keys (2026-W51) that were fully fetched for this snapshot. */
  weeks: string[];
  lessons: LessonItem[];
}

export interface ListSection<T> {
  takenAt: number;
  items: T[];
}

export interface Snapshot {
  version: 1;
  /** `${schoolId}:${elevId}` — a different owner means "new baseline", never a diff. */
  owner: string;
  schedule?: ScheduleSection;
  messages?: ListSection<MessageItem>;
  assignments?: ListSection<AssignmentItem>;
  grades?: ListSection<GradeItem>;
}

// ── Storage keys ───────────────────────────────────────────────────────

export const STORAGE_KEYS = {
  settings: 'bl-notify:settings',
  context: 'bl-notify:context',
  state: 'bl-notify:state',
  snapshot: 'bl-notify:snapshot',
  prompt: 'bl-notify:prompt',
  recent: 'bl-notify:recent',
  lock: 'bl-notify:lock',
  feed: 'bl-notify:feed',
} as const;

/** One entry in the in-app notification center. */
export interface FeedEntry {
  id: string;
  type: NotifyType;
  at: number;
  title: string;
  message: string;
  url: string;
  read: boolean;
}

export const FEED_LIMIT = 50;
