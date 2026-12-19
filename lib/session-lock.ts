// Cross-tab gate for Lectio requests that may present a stale autologin key.
//
// Lectio's `autologinkeyV2` cookie is single-use: when the ASP.NET session
// has expired, the next request presents the key and Lectio answers with a
// rotated one (Set-Cookie, in the response headers). Two requests that
// present the same key at once trip Lectio's reuse detector, which logs the
// student out everywhere. The per-tab queue (`lib/lectio-fetch.ts`) keeps one
// tab strictly serial, but two stale tabs (say, both restored after a night)
// each have their own queue. While the session may be stale, each queue
// therefore takes this Web Lock from "send" until "headers arrived", so at
// most one request per browser profile presents the key at a time.
//
// Web Locks (`navigator.locks`) are same-origin and need no extension
// permission. A lock is released automatically when its tab closes. Where
// the API is missing (or refuses, e.g. in an opaque origin), the task runs
// without the lock: per-tab serialization still holds, which is exactly the
// behaviour before this gate existed.

export const SESSION_LOCK_NAME = 'bl-lectio-session';

/** The subset of `LockManager` we use (so tests can pass a fake). */
export interface LockManagerLike {
  request<T>(name: string, options: { mode?: 'exclusive' | 'shared' }, callback: () => Promise<T>): Promise<T>;
}

/** `navigator.locks` when the browser has it, else null. */
export function getNavigatorLocks(): LockManagerLike | null {
  try {
    if (typeof navigator === 'undefined') return null;
    const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
    return locks && typeof locks.request === 'function' ? locks : null;
  } catch {
    return null;
  }
}

/**
 * Run `task` while holding the exclusive session lock. Without a lock
 * manager, or when the lock manager fails before granting the lock, `task`
 * runs directly. An error thrown by `task` itself is passed through.
 */
export async function withSessionLock<T>(locks: LockManagerLike | null, task: () => Promise<T>): Promise<T> {
  if (!locks) return task();
  let granted = false;
  try {
    return await locks.request(SESSION_LOCK_NAME, { mode: 'exclusive' }, () => {
      granted = true;
      return task();
    });
  } catch (err) {
    if (granted) throw err;
    return task();
  }
}

/**
 * In-memory exclusive lock manager with FIFO grants. Several
 * `LectioRequestQueue` instances sharing one of these behave like several
 * tabs sharing `navigator.locks` (tests).
 */
export function createMemoryLockManager(): LockManagerLike & { readonly held: ReadonlySet<string> } {
  const held = new Set<string>();
  const waiting = new Map<string, Array<() => void>>();
  const acquire = (name: string) =>
    new Promise<void>((resolve) => {
      if (!held.has(name)) {
        held.add(name);
        resolve();
        return;
      }
      const list = waiting.get(name) ?? [];
      list.push(resolve);
      waiting.set(name, list);
    });
  const release = (name: string) => {
    const next = waiting.get(name)?.shift();
    if (next) next();
    else held.delete(name);
  };
  return {
    held,
    async request<T>(name: string, _options: { mode?: 'exclusive' | 'shared' }, callback: () => Promise<T>): Promise<T> {
      await acquire(name);
      try {
        return await callback();
      } finally {
        release(name);
      }
    },
  };
}
