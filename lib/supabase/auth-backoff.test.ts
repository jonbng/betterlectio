import { describe, expect, test } from 'bun:test';
import { AUTH_BACKOFF_CAP_MS, getAuthBackoffMs, isAuthBackoffActive } from './auth-backoff';

describe('auth backoff', () => {
  test('doubles from 30 s and caps at 6 h', () => {
    expect(getAuthBackoffMs(0)).toBe(0);
    expect(getAuthBackoffMs(1)).toBe(30_000);
    expect(getAuthBackoffMs(2)).toBe(60_000);
    expect(getAuthBackoffMs(5)).toBe(480_000);
    expect(getAuthBackoffMs(20)).toBe(AUTH_BACKOFF_CAP_MS);
    expect(getAuthBackoffMs(1000)).toBe(AUTH_BACKOFF_CAP_MS);
  });

  test('a persistently failing user is limited to a handful of attempts per day', () => {
    // Simulate a user online all week whose attempts always fail.
    let now = 0;
    let state = { count: 0, lastAttempt: 0 };
    let attempts = 0;
    const week = 7 * 24 * 60 * 60 * 1000;
    while (now < week) {
      if (!isAuthBackoffActive(state, now)) {
        attempts++;
        state = { count: state.count + 1, lastAttempt: now };
      }
      now += 60_000; // a page view every minute
    }
    expect(attempts).toBeLessThan(45);
  });
});
