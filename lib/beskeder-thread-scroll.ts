// Where an opened Beskeder thread starts scrolled to, and which of its
// messages count as unread at that moment.
//
// Lectio only knows "this thread has something unread" (the list row), never
// which message. So we keep a small local "seen up to" marker per thread
// (newest message timestamp shown in this browser) and combine it with the
// row flag as it was when the thread was opened, before Lectio marks it read.

/** Where the log starts: the very top, or the top of one message (its header and day line included). */
export type ThreadScrollAnchor =
  | { kind: 'top' }
  | { kind: 'message-top'; messageId: string };

/**
 * Unread messages → the first unread one; otherwise more than one message →
 * the last one; a single message (or the first message being the first
 * unread) → the top.
 */
export function threadOpenAnchor(messages: ReadonlyArray<{ id: string; unread: boolean }>): ThreadScrollAnchor {
  if (messages.length <= 1) return { kind: 'top' };
  const firstUnread = messages.findIndex((m) => m.unread);
  const index = firstUnread >= 0 ? firstUnread : messages.length - 1;
  if (index === 0) return { kind: 'top' };
  return { kind: 'message-top', messageId: messages[index].id };
}

// ── Seen markers ────────────────────────────────────────────────────────

/** Newest message timestamp seen in this browser, and how many messages share it. */
export interface SeenMarker {
  /** Normalized `YYYY-MM-DDTHH:mm:ss` (Lectio's local time), sortable as text. */
  at: string;
  n: number;
}

export interface SeenStore {
  v: 1;
  /** When this browser started keeping markers (same format as `at`). */
  since: string;
  threads: Record<string, SeenMarker & { t: number }>;
}

export const MAX_SEEN_THREADS = 300;
const PREFIX = 'bl-beskeder-seen-v1';
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

export function seenKey(schoolId: string, studentId: string | null | undefined): string | null {
  return studentId ? `${PREFIX}:${schoolId}:${studentId}` : null;
}

/** A local Date as `YYYY-MM-DDTHH:mm:ss`, the format of `normalizeLectioTimestamp`. */
export function localStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export function seenMarkerFor(messages: ReadonlyArray<{ sentAt: string | null }>): SeenMarker | null {
  let at = '';
  let n = 0;
  for (const { sentAt } of messages) {
    if (!sentAt) continue;
    if (sentAt > at) { at = sentAt; n = 1; } else if (sentAt === at) n += 1;
  }
  return at ? { at, n } : null;
}

export function parseSeenStore(raw: string | null, now: Date): SeenStore {
  const fresh: SeenStore = { v: 1, since: localStamp(now), threads: {} };
  if (!raw) return fresh;
  try {
    const data = JSON.parse(raw) as Partial<SeenStore>;
    if (!data || data.v !== 1 || typeof data.since !== 'string' || !STAMP.test(data.since)) return fresh;
    const threads: SeenStore['threads'] = {};
    if (data.threads && typeof data.threads === 'object') {
      for (const [id, m] of Object.entries(data.threads as Record<string, unknown>)) {
        if (!/^\d{1,20}$/.test(id) || !m || typeof m !== 'object') continue;
        const { at, n, t } = m as Record<string, unknown>;
        if (typeof at !== 'string' || !STAMP.test(at) || typeof n !== 'number' || n < 1) continue;
        threads[id] = { at, n: Math.floor(n), t: typeof t === 'number' ? t : 0 };
      }
    }
    return { v: 1, since: data.since, threads };
  } catch {
    return fresh;
  }
}

/** The store with `threadId` marked seen up to `marker`, oldest entries dropped past the cap. */
export function recordSeen(store: SeenStore, threadId: string, marker: SeenMarker, nowMs: number): SeenStore {
  const prev = store.threads[threadId];
  // Never move a marker backwards (an older doc rendered after a newer one).
  if (prev && (prev.at > marker.at || (prev.at === marker.at && prev.n >= marker.n))) return store;
  const threads = { ...store.threads, [threadId]: { ...marker, t: nowMs } };
  const ids = Object.keys(threads);
  if (ids.length > MAX_SEEN_THREADS) {
    ids.sort((a, b) => threads[a].t - threads[b].t);
    for (const id of ids.slice(0, ids.length - MAX_SEEN_THREADS)) delete threads[id];
  }
  return { ...store, threads };
}

// ── Unread at open ──────────────────────────────────────────────────────

export interface OpenMessage {
  sentAt: string | null;
  own: boolean;
}

export interface UnreadAtOpenInput {
  messages: ReadonlyArray<OpenMessage>;
  /** The list row's unread flag when the thread was opened; null = not known (deep link, history). */
  rowUnread: boolean | null;
  /** This thread's marker from an earlier visit in this browser. */
  marker: SeenMarker | null;
  /** When this browser started keeping markers. */
  since: string | null;
}

/** Messages newer than the marker (same-second extras beyond the `n` already seen count as newer). */
function newerThanMarker(messages: ReadonlyArray<OpenMessage>, marker: SeenMarker): boolean[] {
  let sameSeen = 0;
  return messages.map(({ sentAt }) => {
    if (!sentAt) return false;
    if (sentAt > marker.at) return true;
    if (sentAt === marker.at) { sameSeen += 1; return sameSeen > marker.n; }
    return false;
  });
}

/**
 * Which messages were unread when the thread was opened.
 * - Lectio says read → nothing is unread (it may have been read on the phone or in Lectio).
 * - We saw it before → whatever came after that; nothing new (e.g. "Markér som ulæst") → nothing.
 * - Unread, never seen here → from the later of "after my own last message" and
 *   "sent after this browser started keeping markers"; at least the last message.
 * - Not known and never seen here → nothing (the safe default: top of the last message).
 */
export function unreadAtOpen({ messages, rowUnread, marker, since }: UnreadAtOpenInput): boolean[] {
  const none = messages.map(() => false);
  if (rowUnread === false || messages.length === 0) return none;
  if (marker) return newerThanMarker(messages, marker);
  if (rowUnread !== true) return none;
  let lastOwn = -1;
  messages.forEach((m, i) => { if (m.own) lastOwn = i; });
  let firstUntracked = messages.length;
  if (since) {
    const i = messages.findIndex((m) => !!m.sentAt && m.sentAt > since);
    if (i >= 0) firstUntracked = i;
  }
  const first = Math.min(Math.max(lastOwn + 1, firstUntracked), messages.length - 1);
  return messages.map((_, i) => i >= first);
}

// ── localStorage (per student, this browser only) ───────────────────────

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** The student's store; a new one is saved right away so `since` stays put. */
export function loadSeenStore(key: string | null, now: Date = new Date()): SeenStore | null {
  const store = key ? storage() : null;
  if (!key || !store) return null;
  try {
    const raw = store.getItem(key);
    const parsed = parseSeenStore(raw, now);
    if (!raw || parsed.since === localStamp(now)) store.setItem(key, JSON.stringify(parsed));
    return parsed;
  } catch {
    return null;
  }
}

export function saveSeenMarker(key: string | null, threadId: string, marker: SeenMarker | null): void {
  const store = key ? storage() : null;
  if (!key || !store || !marker) return;
  try {
    const current = parseSeenStore(store.getItem(key), new Date());
    const next = recordSeen(current, threadId, marker, Date.now());
    if (next !== current || !store.getItem(key)) store.setItem(key, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the next open just falls back to the row flag.
  }
}
