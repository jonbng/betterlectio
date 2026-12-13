// Pinned Beskeder threads: a local, per-student list of thread ids that
// float to the top of the thread list. Local only (this browser): pins are a
// view preference and Lectio has no such concept to sync with.

import { useEffect, useState } from 'preact/hooks';

const PREFIX = 'bl-beskeder-pins-v1';
export const PINS_CHANGED_EVENT = 'betterlectio:beskederPinsChanged';
export const MAX_PINS = 30;

export interface PinnedThread {
  id: string;
  /** Last known subject, so the command palette can list pins off-page. */
  subject: string;
  at: number;
}

export function pinsKey(schoolId: string, studentId: string | null | undefined): string {
  return `${PREFIX}:${schoolId}:${studentId || 'anon'}`;
}

function sanitize(input: unknown): PinnedThread[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: PinnedThread[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, subject, at } = raw as Record<string, unknown>;
    if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, subject: typeof subject === 'string' ? subject.slice(0, 200) : '', at: typeof at === 'number' ? at : 0 });
    if (out.length >= MAX_PINS) break;
  }
  return out;
}

export function readPins(key: string): PinnedThread[] {
  try {
    return sanitize(JSON.parse(localStorage.getItem(key) || '[]'));
  } catch {
    return [];
  }
}

function writePins(key: string, pins: PinnedThread[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(pins));
  } catch { /* quota: non-critical */ }
  try {
    window.dispatchEvent(new CustomEvent(PINS_CHANGED_EVENT, { detail: { key } }));
  } catch { /* non-browser */ }
}

/** Pin or unpin; returns whether the thread is pinned afterwards. */
export function togglePin(key: string, thread: { id: string; subject: string }, now = Date.now()): boolean {
  const pins = readPins(key);
  if (pins.some((pin) => pin.id === thread.id)) {
    writePins(key, pins.filter((pin) => pin.id !== thread.id));
    return false;
  }
  writePins(key, [{ id: thread.id, subject: thread.subject, at: now }, ...pins].slice(0, MAX_PINS));
  return true;
}

/** Keep stored subjects current when the list shows a pinned thread. */
export function refreshPinSubjects(key: string, threads: ReadonlyArray<{ threadId: string; subject: string }>): void {
  const pins = readPins(key);
  if (pins.length === 0) return;
  const subjects = new Map(threads.map((thread) => [thread.threadId, thread.subject]));
  let changed = false;
  const next = pins.map((pin) => {
    const subject = subjects.get(pin.id);
    if (subject && subject !== pin.subject) {
      changed = true;
      return { ...pin, subject };
    }
    return pin;
  });
  if (changed) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch { /* non-critical */ }
  }
}

/** Pinned threads first (most recently pinned on top), the rest in list order. */
export function splitPinned<T extends { threadId: string }>(
  threads: readonly T[],
  pins: readonly PinnedThread[],
): { pinned: T[]; rest: T[] } {
  const order = new Map(pins.map((pin, index) => [pin.id, index]));
  const pinned = threads.filter((thread) => order.has(thread.threadId))
    .sort((a, b) => order.get(a.threadId)! - order.get(b.threadId)!);
  const rest = threads.filter((thread) => !order.has(thread.threadId));
  return { pinned, rest };
}

export function usePins(key: string): PinnedThread[] {
  const [pins, setPins] = useState<PinnedThread[]>(() => readPins(key));
  useEffect(() => {
    setPins(readPins(key));
    const refresh = () => setPins(readPins(key));
    const onStorage = (event: StorageEvent) => { if (event.key === key) refresh(); };
    window.addEventListener(PINS_CHANGED_EVENT, refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PINS_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, [key]);
  return pins;
}
