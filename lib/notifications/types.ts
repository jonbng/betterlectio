// Shared types and storage keys for Lectio change notifications.
//
// All state lives in `browser.storage.local` (the existing `storage`
// permission), shared by every Lectio tab. No manifest changes are needed.

/** A page source the engine fetches (each has its own refetch interval). */
export type NotifyType = 'schedule' | 'messages' | 'assignments' | 'grades' | 'absence';

export const NOTIFY_TYPES: readonly NotifyType[] = ['schedule', 'messages', 'assignments', 'grades', 'absence'];

/**
 * What the student switches on and off: the categories students think in.
 * Each belongs to one fetch source; a source is fetched while any of its
 * categories is on.
 */
export type NotifyCategory =
  | 'cancelled'
  /** A cancelled lesson is back on the schedule (was part of `changed` before v3). */
  | 'reinstated'
  | 'changed'
  | 'room'
  /** Evening digest of tomorrow's homework (from the schedule tooltips we already fetch). */
  | 'homework'
  | 'messages'
  | 'assignments'
  | 'deadlines'
  | 'answered'
  | 'grades'
  /** A new absence registration (Fraværsårsager, shared with the schedule absence chips). */
  | 'absence';

export const NOTIFY_CATEGORIES: readonly NotifyCategory[] = [
  'cancelled', 'reinstated', 'changed', 'room', 'homework', 'messages', 'assignments', 'deadlines', 'answered', 'grades', 'absence',
];

export const CATEGORY_SOURCE: Record<NotifyCategory, NotifyType> = {
  cancelled: 'schedule',
  reinstated: 'schedule',
  changed: 'schedule',
  room: 'schedule',
  homework: 'schedule',
  messages: 'messages',
  assignments: 'assignments',
  deadlines: 'assignments',
  answered: 'assignments',
  grades: 'grades',
  absence: 'absence',
};

/**
 * Categories that start OFF even when their source is on. The homework digest
 * arrives every school evening, so it is opt-in rather than a surprise for
 * students who already have notifications on.
 */
export const OPT_IN_CATEGORIES: ReadonlySet<NotifyCategory> = new Set<NotifyCategory>(['homework']);

/** Local hour from which tomorrow's homework digest may be sent. */
export const HOMEWORK_DIGEST_HOUR = 17;

export type NotifyLocale = 'da' | 'en';

export interface QuietHours {
  enabled: boolean;
  /** Local hour 0–23 when quiet starts (inclusive). */
  start: number;
  /** Local hour 0–23 when quiet ends (exclusive). Start > end wraps midnight. */
  end: number;
}

export interface NotifySettings {
  /** Master switch. OFF by default; only turned on by an explicit user action. */
  enabled: boolean;
  /**
   * Legacy per-source switches (v1). Still read once to seed `categories` for
   * users who turned a whole source off; never written by new code.
   */
  types: Record<NotifyType, boolean>;
  categories: Record<NotifyCategory, boolean>;
  /**
   * Also show OS notifications through the Web Notifications API on the
   * lectio.dk origin (asked on click; no extension permission). In-app
   * toasts and the notification center work without it.
   */
  desktop: boolean;
  /** Toasts and desktop notifications are held back; the bell still fills. */
  quietHours: QuietHours;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, start: 22, end: 7 };

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  enabled: false,
  types: { schedule: true, messages: true, assignments: true, grades: true, absence: true },
  categories: {
    cancelled: true,
    reinstated: true,
    changed: true,
    room: true,
    homework: false,
    messages: true,
    assignments: true,
    deadlines: true,
    answered: true,
    grades: true,
    absence: true,
  },
  desktop: false,
  quietHours: DEFAULT_QUIET_HOURS,
};

/** True while `now` (local time) is inside the quiet window. */
export function isQuietTime(quiet: QuietHours | undefined, now: Date): boolean {
  if (!quiet?.enabled || quiet.start === quiet.end) return false;
  const hour = now.getHours();
  return quiet.start < quiet.end
    ? hour >= quiet.start && hour < quiet.end
    : hour >= quiet.start || hour < quiet.end;
}

/** Is any category of this fetch source switched on? */
export function sourceEnabled(settings: Pick<NotifySettings, 'categories'>, source: NotifyType): boolean {
  return NOTIFY_CATEGORIES.some((category) => CATEGORY_SOURCE[category] === source && settings.categories[category]);
}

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
  /**
   * Short previews of the tooltip's "Lektier:" items (at most 4, 100 chars
   * each). Only present when the lesson has homework; missing in older snapshots.
   */
  homework?: string[];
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
  /** Deadline as epoch ms (local time), when parseable. */
  deadlineAt?: number;
  /**
   * Lectio's "Afventer" column ("Elev"/"Lærer"/blank). Workflow routing only:
   * never proof of feedback on its own. Missing in v1 snapshots → unknown.
   */
  awaiting?: string;
  /** Whether the teacher's "Elevnote" is non-empty (text itself not stored). */
  hasTeacherNote?: boolean;
}

export interface GradeItem {
  /** `${hold}|${columnKey}` */
  key: string;
  hold: string;
  fag: string;
  column: string;
  grade: string;
}

/** One absence registration (Fraværsårsager), slimmed for the snapshot. */
export interface AbsenceItem {
  /** Lesson activity id, else date|module|hold. One registration per lesson. */
  key: string;
  /** YYYY-MM-DD */
  date: string;
  hold: string;
  /** Lectio's "modul" text, e.g. "3. modul". */
  module: string;
  /** Absence percentage (100, 50, …). */
  pct: number;
  /** Listed under "Manglende fraværsårsager". */
  missing: boolean;
}

export interface AbsenceSection extends ListSection<AbsenceItem> {
  /**
   * Keys already announced or present in a baseline, with their date. A
   * registration that is removed (entered in error) and later re-added never
   * notifies twice. Pruned once the date is older than ABSENCE_SEEN_DAYS.
   */
  seen: Record<string, string>;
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
  absence?: AbsenceSection;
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
  /** Finer category (missing on entries written before v2). */
  category?: NotifyCategory;
  at: number;
  title: string;
  message: string;
  /** Structured "before → after" lines, e.g. Lokale 204 → 112. */
  rows?: ChangeRow[];
  url: string;
  read: boolean;
}

export interface ChangeRow {
  label: string;
  before: string;
  after: string;
}

export const FEED_LIMIT = 50;
