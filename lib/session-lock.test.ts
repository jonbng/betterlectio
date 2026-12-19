import { describe, expect, test } from 'bun:test';
import { SESSION_LOCK_NAME, createMemoryLockManager, withSessionLock, type LockManagerLike } from './session-lock';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('withSessionLock', () => {
  test('without a lock manager the task runs directly', async () => {
    expect(await withSessionLock(null, async () => 'ran')).toBe('ran');
  });

  test('tasks under one lock manager never overlap and run in request order', async () => {
    const locks = createMemoryLockManager();
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const task = (name: string) =>
      withSessionLock(locks, async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`${name}:start`);
        await new Promise<void>((r) => releases.push(r));
        order.push(`${name}:end`);
        active--;
        return name;
      });
    const all = Promise.all([task('a'), task('b'), task('c')]);
    for (let i = 0; i < 3; i++) {
      await tick();
      expect(releases.length).toBe(i + 1);
      releases[i]();
    }
    expect(await all).toEqual(['a', 'b', 'c']);
    expect(maxActive).toBe(1);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
    expect(locks.held.size).toBe(0);
  });

  test('asks for the exclusive bl-lectio-session lock', async () => {
    const seen: Array<{ name: string; mode?: string }> = [];
    const locks: LockManagerLike = {
      request: (name, options, cb) => {
        seen.push({ name, mode: options.mode });
        return cb();
      },
    };
    await withSessionLock(locks, async () => undefined);
    expect(seen).toEqual([{ name: SESSION_LOCK_NAME, mode: 'exclusive' }]);
    expect(SESSION_LOCK_NAME).toBe('bl-lectio-session');
  });

  test('a lock manager that fails before granting falls back to running the task once', async () => {
    let runs = 0;
    const broken: LockManagerLike = {
      request: () => Promise.reject(new DOMException('denied', 'SecurityError')),
    };
    expect(
      await withSessionLock(broken, async () => {
        runs++;
        return 'ok';
      }),
    ).toBe('ok');
    expect(runs).toBe(1);
  });

  test('an error from the task itself is passed through, never retried', async () => {
    const locks = createMemoryLockManager();
    let runs = 0;
    await expect(
      withSessionLock(locks, async () => {
        runs++;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(runs).toBe(1);
    expect(locks.held.size).toBe(0);
  });

  test('the lock is free again after a task throws', async () => {
    const locks = createMemoryLockManager();
    await withSessionLock(locks, async () => {
      throw new Error('x');
    }).catch(() => undefined);
    expect(await withSessionLock(locks, async () => 'next')).toBe('next');
  });
});
