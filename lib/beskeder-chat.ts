/**
 * Pure helpers for the chat-style Beskeder view: message grouping, day
 * labels, local list filtering and the per-tab thread-list snapshot that lets
 * the thread and compose pages show the list without fetching it again.
 *
 * Everything here is DOM-free and unit-tested (lib/beskeder-chat.test.ts).
 */
import { normalizeString } from './fuzzy-search';

// ── Message grouping ───────────────────────────────────────────────────

/** A new run starts when the sender changes, the day changes, or after this pause. */
export const RUN_GAP_MS = 15 * 60 * 1000;

export interface ChatMessageInfo {
  date: Date | null;
  senderKey: string;
  own: boolean;
}

export type ChatItem<T> =
  | { type: 'day'; key: string; date: Date }
  | { type: 'run'; key: string; own: boolean; senderKey: string; date: Date | null; messages: T[] };

export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * Turn a linear thread into day separators and runs of consecutive messages
 * from one sender. Messages without a parseable date never open a new day and
 * stay in the current run when the sender matches.
 */
export function groupChatMessages<T>(
  messages: readonly T[],
  info: (message: T) => ChatMessageInfo,
  gapMs: number = RUN_GAP_MS,
): ChatItem<T>[] {
  const items: ChatItem<T>[] = [];
  let currentDay = '';
  let run: Extract<ChatItem<T>, { type: 'run' }> | null = null;
  let previousDate: Date | null = null;

  messages.forEach((message, index) => {
    const { date, senderKey, own } = info(message);
    let newDay = false;
    if (date) {
      const day = localDayKey(date);
      if (day !== currentDay) {
        currentDay = day;
        newDay = true;
        items.push({ type: 'day', key: `day-${day}-${index}`, date });
      }
    }

    const paused = !!(date && previousDate && date.getTime() - previousDate.getTime() > gapMs);
    if (!run || newDay || paused || run.senderKey !== senderKey || run.own !== own) {
      run = { type: 'run', key: `run-${index}`, own, senderKey, date, messages: [message] };
      items.push(run);
    } else {
      run.messages.push(message);
    }
    if (date) previousDate = date;
  });

  return items;
}

/** Position of a bubble inside its run, for corner shaping. */
export type RunPosition = 'single' | 'first' | 'middle' | 'last';

export function runPosition(index: number, length: number): RunPosition {
  if (length <= 1) return 'single';
  if (index === 0) return 'first';
  if (index === length - 1) return 'last';
  return 'middle';
}

export type DayLabelKind = 'today' | 'yesterday' | 'weekday' | 'date' | 'dateWithYear';

/** Which kind of label a day separator gets, relative to `now` (calendar days, DST-safe). */
export function dayLabelKind(date: Date, now: Date): DayLabelKind {
  const a = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((b - a) / 86_400_000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff > 1 && diff < 7) return 'weekday';
  return date.getFullYear() === now.getFullYear() ? 'date' : 'dateWithYear';
}

/** HH:MM in 24-hour time. */
export function clockTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

const SUBJECT_PREFIX = /^\s*((re|sv|vs|fw|fwd)\s*:\s*)+/i;

/** Lectio titles replies "Re: <subject>"; a title is only worth showing when it says more. */
export function titleAddsInfo(title: string, subject: string): boolean {
  const clean = (value: string) => value.replace(SUBJECT_PREFIX, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('da');
  const t = clean(title);
  return !!t && t !== clean(subject);
}

/** First `max` names plus how many more there are ("A, B og 3 andre"). */
export function summarizeNames(names: readonly string[], max = 3): { shown: string[]; rest: number } {
  const unique = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
  if (unique.length <= max) return { shown: unique, rest: 0 };
  const shown = unique.slice(0, max - 1);
  return { shown, rest: unique.length - shown.length };
}

// ── Thread list filtering ──────────────────────────────────────────────

export type QuickFilter = 'all' | 'unread' | 'flagged';

export interface FilterableThread {
  subject: string;
  isUnread: boolean;
  isFlagged: boolean;
  /** Extra searchable text: sender, starter and recipient names. */
  people: string[];
}

function foldVariants(value: string): string[] {
  const plain = normalizeString(value);
  // "bjorn" should find "Bjørn" as well as "bjoern".
  const loose = normalizeString(value.replace(/ø/gi, 'o').replace(/å/gi, 'a'));
  return plain === loose ? [plain] : [plain, loose];
}

/** True when every word of `query` occurs in one of `parts` (Danish-folded, case-insensitive). */
export function matchesQuery(parts: readonly string[], query: string): boolean {
  const words = normalizeString(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = parts.flatMap((part) => foldVariants(part || '')).join(' ');
  return words.every((word) => hay.includes(word));
}

export function filterThreads<T>(
  threads: readonly T[],
  view: (thread: T) => FilterableThread,
  query: string,
  quick: QuickFilter,
): T[] {
  return threads.filter((thread) => {
    const v = view(thread);
    if (quick === 'unread' && !v.isUnread) return false;
    if (quick === 'flagged' && !v.isFlagged) return false;
    return matchesQuery([v.subject, ...v.people], query);
  });
}

/** Next row index for j/k and arrow navigation, clamped to the list. */
export function stepIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, current + delta));
}

// ── Thread URLs ────────────────────────────────────────────────────────

/** The thread's canonical URL, the same one Lectio shows after opening it. */
export function threadUrl(origin: string, schoolId: string, threadId: string): string {
  return `${origin}/lectio/${encodeURIComponent(schoolId)}/beskeder2.aspx?type=visbesked&id=${encodeURIComponent(threadId)}`;
}

/** Thread id from a canonical thread URL (`?type=visbesked&id=…`), else null. */
export function threadIdFromUrl(href: string): string | null {
  try {
    const url = new URL(href, 'https://www.lectio.dk/');
    if (!/\/beskeder2\.aspx$/i.test(url.pathname)) return null;
    if ((url.searchParams.get('type') || '').toLowerCase() !== 'visbesked') return null;
    const id = url.searchParams.get('id') || '';
    return /^\d+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// ── List snapshot ──────────────────────────────────────────────────────

export const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const SNAPSHOT_VERSION = 1;
const MAX_SNAPSHOT_THREADS = 300;

export interface SnapshotPerson {
  name: string;
  fullName: string;
  type: 'student' | 'teacher' | 'hold' | 'unknown';
  contextCardId?: string;
}

export interface SnapshotThread {
  threadId: string;
  subject: string;
  hasAttachment: boolean;
  isFlagged: boolean;
  isRead: boolean;
  isUnread: boolean;
  isDeleted: boolean;
  latestSender: SnapshotPerson;
  firstSender: SnapshotPerson;
  recipients: SnapshotPerson;
  dateText: string;
  date: Date | null;
  ctlIndex: string;
}

export interface SnapshotFolder {
  id: string;
  name: string;
  iconUrl: string;
  isSelected: boolean;
  isExpandable: boolean;
  children: SnapshotFolder[];
  commandArgument: string;
}

export interface ListSnapshot {
  savedAt: number;
  currentFolderName: string;
  threads: SnapshotThread[];
  folders: SnapshotFolder[];
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function snapshotKey(schoolId: string, studentId: string | null | undefined): string {
  return `bl-beskeder-list:v${SNAPSHOT_VERSION}:${schoolId}:${studentId || 'unknown'}`;
}

export function saveListSnapshot(
  store: KeyValueStore,
  key: string,
  snapshot: Omit<ListSnapshot, 'savedAt'>,
  now: number = Date.now(),
): void {
  try {
    const payload = {
      v: SNAPSHOT_VERSION,
      savedAt: now,
      currentFolderName: snapshot.currentFolderName,
      folders: snapshot.folders,
      threads: snapshot.threads.slice(0, MAX_SNAPSHOT_THREADS).map((thread) => ({
        ...thread,
        date: thread.date ? thread.date.getTime() : null,
      })),
    };
    store.setItem(key, JSON.stringify(payload));
  } catch {
    // Quota or disabled storage: the thread page then simply shows no list.
  }
}

function isPerson(value: unknown): value is SnapshotPerson {
  const v = value as SnapshotPerson;
  return !!v && typeof v.name === 'string' && typeof v.fullName === 'string';
}

export function loadListSnapshot(
  store: KeyValueStore,
  key: string,
  now: number = Date.now(),
  ttlMs: number = SNAPSHOT_TTL_MS,
): ListSnapshot | null {
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || data.v !== SNAPSHOT_VERSION || typeof data.savedAt !== 'number') return null;
    if (now - data.savedAt > ttlMs || data.savedAt > now + 60_000) {
      store.removeItem(key);
      return null;
    }
    if (!Array.isArray(data.threads) || !Array.isArray(data.folders)) return null;
    const threads: SnapshotThread[] = [];
    for (const t of data.threads) {
      if (!t || typeof t.threadId !== 'string' || typeof t.subject !== 'string') return null;
      if (!isPerson(t.latestSender) || !isPerson(t.firstSender) || !isPerson(t.recipients)) return null;
      threads.push({ ...t, date: typeof t.date === 'number' ? new Date(t.date) : null });
    }
    return {
      savedAt: data.savedAt,
      currentFolderName: typeof data.currentFolderName === 'string' ? data.currentFolderName : '',
      folders: data.folders,
      threads,
    };
  } catch {
    return null;
  }
}

/** Opening a thread marks it read in Lectio; mirror that in the snapshot. */
export function markSnapshotThreadRead(snapshot: ListSnapshot, threadId: string): ListSnapshot {
  let changed = false;
  const threads = snapshot.threads.map((thread) => {
    if (thread.threadId !== threadId || !thread.isUnread) return thread;
    changed = true;
    return { ...thread, isUnread: false, isRead: true };
  });
  return changed ? { ...snapshot, threads } : snapshot;
}

/**
 * Plain text of a message body that shows nothing once the "Sendt fra
 * BetterLectio" signature is stripped: the signature itself, so the bubble is
 * never an empty gap. '' when the body has no text at all (the caller then
 * shows a quiet "(tom besked)").
 */
export function quietBodyText(rawHtml: string, maxLength = 140): string {
  const text = rawHtml
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/<[^>]*>/g, '')
    .replace(/\[url=[^\]]*\]([^[]*)\[\/url\]/gi, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
