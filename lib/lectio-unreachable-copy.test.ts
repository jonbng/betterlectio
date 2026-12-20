import { describe, expect, test } from 'bun:test';
import {
  PollBackoff,
  backoffAfterPollError,
  lectioUnreachableCopy,
  pollBackoffMs,
} from './lectio-unreachable-copy';

function named(name: string, extra: Record<string, unknown> = {}, message = ''): Error {
  const err = new Error(message);
  err.name = name;
  Object.assign(err, extra);
  return err;
}

function networkError(probeOutcome?: string): TypeError {
  const err = new TypeError('Failed to fetch');
  if (probeOutcome) Object.assign(err, { probeOutcome });
  return err;
}

describe('lectioUnreachableCopy', () => {
  test('a network error while offline is offline', () => {
    expect(lectioUnreachableCopy(networkError(), false)).toBe('offline');
    expect(lectioUnreachableCopy(networkError('browser_offline'), true)).toBe('offline');
  });

  test('a network error or timeout while online is unavailable', () => {
    expect(lectioUnreachableCopy(networkError('reachable'), true)).toBe('unavailable');
    expect(lectioUnreachableCopy(named('TimeoutError', {}, 'Lectio request timed out'), true)).toBe('unavailable');
  });

  test('a timeout while offline is offline', () => {
    expect(lectioUnreachableCopy(named('TimeoutError'), false)).toBe('offline');
  });

  test('Beskeder read errors: transient status and the 45 s deadline', () => {
    expect(lectioUnreachableCopy(named('BeskederReadError', { status: 503 }, 'HTTP 503'), true)).toBe('unavailable');
    expect(lectioUnreachableCopy(named('BeskederReadError', { status: 429 }), true)).toBe('unavailable');
    expect(lectioUnreachableCopy(named('BeskederReadError', { status: 502 }), false)).toBe('offline');
    expect(lectioUnreachableCopy(named('BeskederDeadlineError'), true)).toBe('unavailable');
    expect(lectioUnreachableCopy(named('BeskederDeadlineError'), false)).toBe('offline');
  });

  test('other errors keep their own handling', () => {
    expect(lectioUnreachableCopy(named('BeskederReadError', { status: 404 }), true)).toBeNull();
    expect(lectioUnreachableCopy(named('BeskederReadError', {}, 'Not a thread'), true)).toBeNull();
    expect(lectioUnreachableCopy(named('BeskederSessionLostError'), false)).toBeNull();
    expect(lectioUnreachableCopy(named('LectioLoggedOutError'), true)).toBeNull();
    expect(lectioUnreachableCopy(named('AbortError'), false)).toBeNull();
    expect(lectioUnreachableCopy(new TypeError("Cannot read properties of undefined (reading 'x')"), true)).toBeNull();
    expect(lectioUnreachableCopy(new Error('boom'), true)).toBeNull();
    expect(lectioUnreachableCopy(null, true)).toBeNull();
  });
});

describe('poll backoff', () => {
  test('pollBackoffMs: 0, 60 s, 120 s, 240 s, then capped at 300 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(pollBackoffMs)).toEqual([0, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  });

  test('PollBackoff pauses 60/120/240/300/300 and resets', () => {
    let now = 1_000_000;
    const backoff = new PollBackoff(() => now);
    expect(backoff.canPoll()).toBe(true);

    const pauses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const ms = backoff.fail();
      pauses.push(ms);
      expect(backoff.canPoll()).toBe(false);
      now += ms - 1;
      expect(backoff.canPoll()).toBe(false);
      now += 1;
      expect(backoff.canPoll()).toBe(true);
    }
    expect(pauses).toEqual([60_000, 120_000, 240_000, 300_000, 300_000]);

    backoff.reset();
    expect(backoff.canPoll()).toBe(true);
    expect(backoff.failureCount).toBe(0);
    expect(backoff.fail()).toBe(60_000);
  });

  test('a reset during a pause lets the next poll run at once', () => {
    let now = 0;
    const backoff = new PollBackoff(() => now);
    backoff.fail();
    backoff.fail();
    expect(backoff.canPoll()).toBe(false);
    backoff.reset();
    expect(backoff.canPoll()).toBe(true);
  });

  test('backoffAfterPollError pauses only after an unavailable answer', () => {
    let now = 0;
    const backoff = new PollBackoff(() => now);
    expect(backoffAfterPollError(backoff, named('TimeoutError'), true)).toBe(60_000);
    expect(backoffAfterPollError(backoff, named('BeskederReadError', { status: 500 }), true)).toBe(120_000);
    // Offline: no pause (nothing polls while offline; `online` resets).
    expect(backoffAfterPollError(backoff, networkError(), false)).toBe(0);
    // Logged out or a parse error: not a reason to back off.
    expect(backoffAfterPollError(backoff, named('BeskederSessionLostError'), true)).toBe(0);
    expect(backoff.failureCount).toBe(2);
  });
});
