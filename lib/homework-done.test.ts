import { describe, expect, test } from 'bun:test';
import { isSupersededByRemote, parseUnsyncedHomework, resolveHomeworkDone } from './homework-done';

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T11:00:00.000Z';

describe('resolveHomeworkDone', () => {
  test('remote only', () => {
    expect(resolveHomeworkDone({ isDone: true, clientUpdatedAt: T1 })).toBe(true);
    expect(resolveHomeworkDone(null)).toBe(false);
  });

  test('a failed sync kept locally still shows as done when there is no remote row', () => {
    expect(resolveHomeworkDone(null, undefined, { isDone: true, clientUpdatedAt: T1 })).toBe(true);
  });

  test('local update newer than remote wins', () => {
    expect(resolveHomeworkDone({ isDone: false, clientUpdatedAt: T1 }, { isDone: true, clientUpdatedAt: T2 })).toBe(true);
  });

  test('remote at least as new as local wins (another device toggled later)', () => {
    expect(resolveHomeworkDone({ isDone: false, clientUpdatedAt: T2 }, { isDone: true, clientUpdatedAt: T1 })).toBe(false);
    expect(resolveHomeworkDone({ isDone: false, clientUpdatedAt: T1 }, { isDone: true, clientUpdatedAt: T1 })).toBe(false);
  });

  test('newest of pending and unsynced wins', () => {
    expect(
      resolveHomeworkDone(null, { isDone: false, clientUpdatedAt: T2 }, { isDone: true, clientUpdatedAt: T1 }),
    ).toBe(false);
  });

  test('remote row without timestamp never beats a local update', () => {
    expect(resolveHomeworkDone({ isDone: false, clientUpdatedAt: null }, { isDone: true, clientUpdatedAt: T1 })).toBe(true);
  });
});

describe('isSupersededByRemote', () => {
  test('cases', () => {
    expect(isSupersededByRemote(null, null)).toBe(true);
    expect(isSupersededByRemote({ isDone: true, clientUpdatedAt: T1 }, null)).toBe(false);
    expect(isSupersededByRemote({ isDone: true, clientUpdatedAt: T1 }, { isDone: true, clientUpdatedAt: T2 })).toBe(true);
  });
});

describe('parseUnsyncedHomework', () => {
  test('drops malformed values', () => {
    expect(parseUnsyncedHomework('{"a":{"isDone":true,"clientUpdatedAt":"x"},"b":{"isDone":"y"},"c":3}')).toEqual({
      a: { isDone: true, clientUpdatedAt: 'x' },
    });
    expect(parseUnsyncedHomework('nope')).toEqual({});
    expect(parseUnsyncedHomework('[1]')).toEqual({});
    expect(parseUnsyncedHomework(null)).toEqual({});
  });
});
