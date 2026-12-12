// Pure data shaping for the "I aften" card and pinned countdowns. No DOM, no
// storage, no network: the component feeds it data the extension already has.

import { toLocalISODate } from '@/lib/local-date';
import { getExerciseIdFromUrl } from '@/lib/opgaver-ignored';
import { isDeadlineForTonight, isOnDay, endOfDay, parseLocalISODate, isCountdownExpired } from './dates';

// ── Homework ───────────────────────────────────────────────────────────

export interface TonightHomework {
  key: string;
  entryId: string | null;
  hold: string;
  /** One-line summary. */
  text: string;
  /** Full homework text (tooltip). */
  fullText: string;
  activityUrl: string;
  lessonAt: Date;
  dateText: string;
  title: string | null;
  items: string[];
  note: string | null;
  teacher: string | null;
  room: string | null;
}

export function extractAbsId(url: string): string | null {
  return url.match(/[?&](?:absid|id)=(\d+)/i)?.[1] ?? null;
}

/** Forside island rows lose the hold when it has more than two words ("2g SP 2: - …"). */
export function splitHoldPrefix(holdCode: string, description: string): { hold: string; text: string } {
  if (holdCode) return { hold: holdCode, text: description };
  const match = description.match(/^([^:\n]{1,40}):\s*-?\s*(.*)$/s);
  if (match && /\s/.test(match[1].trim())) return { hold: match[1].trim(), text: match[2].trim() };
  return { hold: '', text: description };
}

/**
 * Homework for the target day. The forside island lists only the next N
 * items; when it is cut off before the target day ends, rows from the last
 * Lektier page visit fill the gap. Forside rows (fresh) win on conflicts.
 */
export function homeworkForDay(
  forside: TonightHomework[],
  snapshot: TonightHomework[],
  target: Date,
  forsideLimit: number,
): TonightHomework[] {
  const targetEnd = endOfDay(target).getTime();
  const lastForside = forside.reduce((max, h) => Math.max(max, h.lessonAt.getTime()), -Infinity);
  const forsideCoversTarget = forside.length < forsideLimit || lastForside > targetEnd;

  const byKey = new Map<string, TonightHomework>();
  for (const item of forside) {
    if (isOnDay(item.lessonAt, target)) byKey.set(item.key, item);
  }
  if (!forsideCoversTarget) {
    for (const item of snapshot) {
      if (!isOnDay(item.lessonAt, target) || byKey.has(item.key)) continue;
      byKey.set(item.key, item);
    }
  } else {
    // Prefer the richer snapshot text for rows both sources know about.
    for (const item of snapshot) {
      const existing = byKey.get(item.key);
      if (existing && item.items.length > 0) {
        byKey.set(item.key, { ...existing, items: item.items, title: existing.title ?? item.title, teacher: existing.teacher ?? item.teacher, room: existing.room ?? item.room, note: existing.note ?? item.note });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.lessonAt.getTime() - b.lessonAt.getTime());
}

// ── Deadlines ──────────────────────────────────────────────────────────

export interface TonightDeadline {
  key: string;
  title: string;
  hold: string;
  url: string;
  deadline: Date;
  deadlineText: string;
}

export interface DeadlineSource {
  title: string;
  url: string;
  hold: string;
  deadline: Date;
  deadlineText: string;
  status?: 'venter' | 'mangler' | 'afleveret';
}

export function assignmentKey(url: string, title: string, hold: string): string {
  const id = getExerciseIdFromUrl(url);
  return id ? `opgave:${id}` : `opgave:${hold}|${title}`;
}

/** Open assignments due tonight, merged from the forside island and the cached Opgaver list. */
export function deadlinesForTonight(
  sources: DeadlineSource[][],
  now: Date,
  target: Date,
): TonightDeadline[] {
  const submitted = new Set<string>();
  const byKey = new Map<string, TonightDeadline>();
  for (const list of sources) {
    for (const source of list) {
      const key = assignmentKey(source.url, source.title, source.hold);
      if (source.status === 'afleveret') {
        submitted.add(key);
        continue;
      }
      if (byKey.has(key) || !isDeadlineForTonight(source.deadline, now, target)) continue;
      byKey.set(key, {
        key,
        title: source.title,
        hold: source.hold,
        url: source.url,
        deadline: source.deadline,
        deadlineText: source.deadlineText,
      });
    }
  }
  for (const key of submitted) byKey.delete(key);
  return [...byKey.values()].sort((a, b) => a.deadline.getTime() - b.deadline.getTime());
}

// ── Own to-dos ─────────────────────────────────────────────────────────

export interface Todo {
  id: string;
  text: string;
  /** YYYY-MM-DD or null for "whenever". */
  date: string | null;
  done: boolean;
  doneAt: number | null;
  createdAt: number;
}

export const TODO_MAX_LENGTH = 200;
export const TODO_MAX_COUNT = 100;
/** Undated done to-dos stay visible (to untick) this long. */
const UNDATED_DONE_KEEP_MS = 36 * 60 * 60 * 1000;

export function sanitizeTodos(value: unknown): Todo[] {
  if (!Array.isArray(value)) return [];
  const result: Todo[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const t = raw as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id || ids.has(t.id)) continue;
    if (typeof t.text !== 'string' || !t.text.trim()) continue;
    const date = typeof t.date === 'string' && parseLocalISODate(t.date) ? t.date : null;
    ids.add(t.id);
    result.push({
      id: t.id,
      text: t.text.trim().slice(0, TODO_MAX_LENGTH),
      date,
      done: t.done === true,
      doneAt: typeof t.doneAt === 'number' ? t.doneAt : null,
      createdAt: typeof t.createdAt === 'number' ? t.createdAt : 0,
    });
    if (result.length >= TODO_MAX_COUNT) break;
  }
  return result;
}

/** Forget finished to-dos once their day has passed. Open ones always stay. */
export function pruneTodos(todos: Todo[], now: Date): Todo[] {
  const today = toLocalISODate(now);
  return todos.filter((todo) => {
    if (!todo.done) return true;
    if (todo.date) return todo.date >= today;
    return now.getTime() - (todo.doneAt ?? 0) < UNDATED_DONE_KEEP_MS;
  });
}

export function addTodo(todos: Todo[], text: string, date: string | null, now: Date, id: string): Todo[] {
  const clean = text.trim().slice(0, TODO_MAX_LENGTH);
  if (!clean) return todos;
  const validDate = date && parseLocalISODate(date) ? date : null;
  const next = [...todos, { id, text: clean, date: validDate, done: false, doneAt: null, createdAt: now.getTime() }];
  // Over the cap: drop the oldest finished ones first, never open ones.
  while (next.length > TODO_MAX_COUNT) {
    const doneIdx = next.findIndex((t) => t.done);
    if (doneIdx === -1) break;
    next.splice(doneIdx, 1);
  }
  return next.slice(-TODO_MAX_COUNT);
}

export function toggleTodo(todos: Todo[], id: string, now: Date): Todo[] {
  return todos.map((t) => (t.id === id ? { ...t, done: !t.done, doneAt: t.done ? null : now.getTime() } : t));
}

export function removeTodo(todos: Todo[], id: string): Todo[] {
  return todos.filter((t) => t.id !== id);
}

/** To-dos for tonight: undated ones plus those dated up to the target day (overdue included). */
export function todosForTarget(todos: Todo[], target: Date): Todo[] {
  const targetIso = toLocalISODate(target);
  return todos
    .filter((t) => !t.date || t.date <= targetIso)
    .sort((a, b) => (a.date ?? '9999') .localeCompare(b.date ?? '9999') || a.createdAt - b.createdAt);
}

// ── Pinned countdowns ──────────────────────────────────────────────────

export interface Countdown {
  /** `opgave:<exerciseid>` for assignments (pinning again updates), random for custom ones. */
  id: string;
  kind: 'assignment' | 'custom';
  title: string;
  /** YYYY-MM-DD (the countdown counts calendar days). */
  date: string;
  /** Assignment deadline as ISO string, for "kl. 23:59" and opening the detail sheet. */
  deadlineAt?: string;
  url?: string;
  hold?: string;
  deadlineText?: string;
  createdAt: number;
}

export const COUNTDOWN_MAX_COUNT = 20;
export const COUNTDOWN_TITLE_MAX_LENGTH = 60;

export function sanitizeCountdowns(value: unknown): Countdown[] {
  if (!Array.isArray(value)) return [];
  const result: Countdown[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== 'string' || !c.id || ids.has(c.id)) continue;
    if (c.kind !== 'assignment' && c.kind !== 'custom') continue;
    if (typeof c.title !== 'string' || !c.title.trim()) continue;
    if (typeof c.date !== 'string' || !parseLocalISODate(c.date)) continue;
    ids.add(c.id);
    result.push({
      id: c.id,
      kind: c.kind,
      title: c.title.trim().slice(0, COUNTDOWN_TITLE_MAX_LENGTH),
      date: c.date,
      ...(typeof c.deadlineAt === 'string' && !Number.isNaN(Date.parse(c.deadlineAt)) ? { deadlineAt: c.deadlineAt } : {}),
      ...(typeof c.url === 'string' ? { url: c.url } : {}),
      ...(typeof c.hold === 'string' ? { hold: c.hold } : {}),
      ...(typeof c.deadlineText === 'string' ? { deadlineText: c.deadlineText } : {}),
      createdAt: typeof c.createdAt === 'number' ? c.createdAt : 0,
    });
    if (result.length >= COUNTDOWN_MAX_COUNT) break;
  }
  return result;
}

/** Insert or replace by id (pinning the same assignment twice updates it). */
export function upsertCountdown(list: Countdown[], countdown: Countdown): Countdown[] {
  const existing = list.findIndex((c) => c.id === countdown.id);
  if (existing >= 0) {
    const next = [...list];
    next[existing] = { ...countdown, createdAt: list[existing].createdAt };
    return next;
  }
  return [...list, countdown].slice(-COUNTDOWN_MAX_COUNT);
}

export function removeCountdown(list: Countdown[], id: string): Countdown[] {
  return list.filter((c) => c.id !== id);
}

export function assignmentCountdown(
  entry: { title: string; url: string; hold: string; deadline: Date; deadlineText?: string },
  now: Date,
): Countdown {
  return {
    id: assignmentKey(entry.url, entry.title, entry.hold),
    kind: 'assignment',
    title: entry.title.trim().slice(0, COUNTDOWN_TITLE_MAX_LENGTH),
    date: toLocalISODate(entry.deadline),
    deadlineAt: entry.deadline.toISOString(),
    url: entry.url,
    hold: entry.hold,
    deadlineText: entry.deadlineText,
    createdAt: now.getTime(),
  };
}

/** Still-running countdowns, soonest first. Expired ones disappear the day after. */
export function activeCountdowns(list: Countdown[], now: Date): Countdown[] {
  return list
    .filter((c) => {
      const date = parseLocalISODate(c.date);
      return date !== null && !isCountdownExpired(now, date);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
}
