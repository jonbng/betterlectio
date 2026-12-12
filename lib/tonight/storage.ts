// Extension-private storage (`browser.storage.local`, existing `storage`
// permission) for the student's own to-dos and pinned countdowns. Local to
// this browser by design (v1): syncing them would need a new table/migration.
// Keys are scoped per school and student. Every call tolerates an invalidated
// extension context (old content scripts after an update).

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { STORAGE_KEYS } from '@/lib/notifications/types';
import { sanitizeCountdowns, sanitizeTodos, type Countdown, type Todo } from './model';

export function todosStorageKey(schoolId: string, studentId: string | null): string {
  return `bl-tonight-todos:${schoolId}:${studentId || 'anon'}`;
}

export function countdownsStorageKey(schoolId: string, studentId: string | null): string {
  return `bl-countdowns:${schoolId}:${studentId || 'anon'}`;
}

async function readKey(key: string): Promise<unknown> {
  try {
    const result = await browser.storage.local.get(key);
    return (result as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

async function writeKey(key: string, value: unknown): Promise<boolean> {
  try {
    await browser.storage.local.set({ [key]: value });
    return true;
  } catch {
    return false;
  }
}

/** Serialised read-modify-write so two quick clicks never lose an update. */
const queues = new Map<string, Promise<unknown>>();
export function updateStoredList<T>(
  key: string,
  sanitize: (value: unknown) => T[],
  update: (current: T[]) => T[],
): Promise<T[]> {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const current = sanitize(await readKey(key));
    const next = update(current);
    await writeKey(key, next);
    return next;
  });
  queues.set(key, run);
  return run;
}

function useStoredList<T>(key: string | null, sanitize: (value: unknown) => T[]) {
  const [items, setItems] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const sanitizeRef = useRef(sanitize);
  sanitizeRef.current = sanitize;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void readKey(key).then((value) => {
      if (cancelled) return;
      setItems(sanitizeRef.current(value));
      setLoaded(true);
    });

    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null = null;
    try {
      listener = (changes, area) => {
        if (area !== 'local' || !(key in changes)) return;
        setItems(sanitizeRef.current(changes[key].newValue));
      };
      browser.storage.onChanged.addListener(listener as any);
    } catch {
      listener = null;
    }
    return () => {
      cancelled = true;
      if (listener) {
        try { browser.storage.onChanged.removeListener(listener as any); } catch { /* context gone */ }
      }
    };
  }, [key]);

  const update = useCallback((fn: (current: T[]) => T[]) => {
    if (!key) return;
    // Optimistic: show the change now, storage confirms through onChanged.
    setItems((current) => fn(current));
    void updateStoredList(key, sanitizeRef.current, fn);
  }, [key]);

  return { items, loaded, update };
}

export function useTodos(schoolId: string, studentId: string | null) {
  return useStoredList<Todo>(todosStorageKey(schoolId, studentId), sanitizeTodos);
}

export function useCountdowns(schoolId: string, studentId: string | null) {
  return useStoredList<Countdown>(countdownsStorageKey(schoolId, studentId), sanitizeCountdowns);
}

export function updateCountdowns(
  schoolId: string,
  studentId: string | null,
  fn: (current: Countdown[]) => Countdown[],
): Promise<Countdown[]> {
  return updateStoredList(countdownsStorageKey(schoolId, studentId), sanitizeCountdowns, fn);
}

/** Read-only peek at the change-notification snapshot (only present when notifications are on). */
export async function readNotifySnapshot(): Promise<unknown> {
  return readKey(STORAGE_KEYS.snapshot);
}

export function newLocalId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}
