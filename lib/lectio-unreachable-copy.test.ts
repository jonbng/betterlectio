import { describe, expect, test } from 'bun:test';
import {
  PollBackoff,
  backoffAfterPollError,
  lectioUnreachableCopy,
  pollBackoffMs,
} from './lectio-unreachable-copy';
import { LectioRequestTimeoutError } from './lectio-fetch';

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

  test('overlapping refreshes that fail together count once (60 s, not 300 s)', () => {
    let now = 0;
    const backoff = new PollBackoff(() => now);
    // Five refreshes share one hanging GET; it times out and all reject at once.
    const tickets = [0, 1, 2, 3, 4].map(() => backoff.begin());
    const pauses = tickets.map((ticket) => backoffAfterPollError(backoff, new LectioRequestTimeoutError(), true, ticket));
    tickets.forEach(() => backoff.end());
    expect(pauses).toEqual([60_000, 0, 0, 0, 0]);
    expect(backoff.failureCount).toBe(1);
    now += 60_000;
    expect(backoff.canPoll()).toBe(true);
    // The next failure after the pause escalates normally.
    const next = backoff.begin();
    expect(backoffAfterPollError(backoff, new LectioRequestTimeoutError(), true, next)).toBe(120_000);
    backoff.end();
  });

  test('a refresh in flight holds back the next automatic poll', () => {
    const backoff = new PollBackoff(() => 0);
    const ticket = backoff.begin();
    expect(backoff.inFlight).toBe(true);
    expect(backoff.canPoll()).toBe(false);
    backoff.fail(ticket);
    backoff.end();
    backoff.end(); // an extra end() never goes negative
    expect(backoff.inFlight).toBe(false);
    backoff.reset();
    expect(backoff.canPoll()).toBe(true);
  });

  test('a failure from before a reset or a good answer is ignored', () => {
    const backoff = new PollBackoff(() => 0);
    const stale = backoff.begin();
    backoff.reset(); // manual refresh, good answer or `online`
    const fresh = backoff.begin();
    expect(backoff.fail(stale)).toBe(0);
    expect(backoff.failureCount).toBe(0);
    expect(backoff.fail(fresh)).toBe(60_000);
  });

  test('10 s poll against a 45 s timeout: 60 s, 120 s, 240 s between attempts', () => {
    // Models ThreadPane: a tick every 10 s polls only when canPoll(); every
    // request hangs 45 s and times out. Without the in-flight guard and the
    // tickets the first pause was 300 s.
    let now = 0;
    const backoff = new PollBackoff(() => now);
    const POLL = 10_000;
    const TIMEOUT = 45_000;
    let pending: { ticket: number; settlesAt: number } | null = null;
    const starts: number[] = [];
    const pauses: number[] = [];
    for (now = 0; now <= 700_000; now += 1_000) {
      if (pending && now >= pending.settlesAt) {
        const ms = backoffAfterPollError(backoff, new LectioRequestTimeoutError(), true, pending.ticket);
        if (ms) pauses.push(ms);
        backoff.end();
        pending = null;
      }
      if (now % POLL === 0 && backoff.canPoll()) {
        starts.push(now);
        pending = { ticket: backoff.begin(), settlesAt: now + TIMEOUT };
      }
    }
    expect(pauses.slice(0, 4)).toEqual([60_000, 120_000, 240_000, 300_000]);
    // Attempts: 0 s, then 45 s + 60 s, then +45 s + 120 s, then +45 s + 240 s.
    expect(starts.slice(0, 4)).toEqual([0, 110_000, 280_000, 570_000]);
  });
});
