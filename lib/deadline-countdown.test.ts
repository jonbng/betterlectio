import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  countdownApplies,
  createMinuteTicker,
  formatDeadlineCountdown,
  getDeadlineCountdown,
  type TickerTimers,
} from './deadline-countdown';

const now = new Date(2026, 11, 19, 14, 48, 0);
const plus = (ms: number) => new Date(now.getTime() + ms);
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('getDeadlineCountdown', () => {
  test('nothing more than 24 h before the deadline', () => {
    expect(getDeadlineCountdown(plus(24 * HOUR + MIN), now)).toBeNull();
    expect(getDeadlineCountdown(plus(3 * 24 * HOUR), now)).toBeNull();
  });

  test('exactly 24 h left starts the countdown', () => {
    expect(getDeadlineCountdown(plus(24 * HOUR), now)).toEqual({
      state: 'upcoming', totalMinutes: 1440, hours: 24, minutes: 0, urgent: false,
    });
  });

  test('5 h 12 min left', () => {
    const c = getDeadlineCountdown(plus(5 * HOUR + 12 * MIN), now)!;
    expect(c).toEqual({ state: 'upcoming', totalMinutes: 312, hours: 5, minutes: 12, urgent: false });
    expect(formatDeadlineCountdown(c)).toBe('om 5 t 12 min');
  });

  test('partial minutes round up, so the last 30 seconds read "om 1 min"', () => {
    const c = getDeadlineCountdown(plus(30_000), now)!;
    expect(c.state === 'upcoming' && c.totalMinutes).toBe(1);
    expect(formatDeadlineCountdown(c)).toBe('om 1 min');
    expect(formatDeadlineCountdown(getDeadlineCountdown(plus(5 * HOUR + 11 * MIN + 1_000), now)!)).toBe('om 5 t 12 min');
  });

  test('red (urgent) only under 2 h', () => {
    const at2h = getDeadlineCountdown(plus(2 * HOUR), now)!;
    const under = getDeadlineCountdown(plus(2 * HOUR - 1_000), now)!;
    expect(at2h.state === 'upcoming' && at2h.urgent).toBe(false);
    expect(under.state === 'upcoming' && under.urgent).toBe(true);
    expect(formatDeadlineCountdown(at2h)).toBe('om 2 t');
    expect(formatDeadlineCountdown(under)).toBe('om 2 t');
    expect(formatDeadlineCountdown(getDeadlineCountdown(plus(45 * MIN), now)!)).toBe('om 45 min');
  });

  test('at and after the deadline: "Fristen er overskredet" for 24 h, then nothing', () => {
    expect(getDeadlineCountdown(now, now)).toEqual({ state: 'overdue' });
    expect(formatDeadlineCountdown(getDeadlineCountdown(plus(-3 * HOUR), now)!)).toBe('Fristen er overskredet');
    expect(getDeadlineCountdown(plus(-24 * HOUR), now)).toEqual({ state: 'overdue' });
    expect(getDeadlineCountdown(plus(-24 * HOUR - 1), now)).toBeNull();
  });

  test('invalid dates give nothing', () => {
    expect(getDeadlineCountdown(new Date(Number.NaN), now)).toBeNull();
  });

  test('counts real elapsed time across the autumn DST switch (25 h day)', () => {
    // 25 Oct 2026 00:00 → 23:00 local is 24 real hours (the clock repeats 02:00–03:00).
    const before = new Date(2026, 9, 25, 0, 0);
    const deadline = new Date(2026, 9, 25, 23, 0);
    expect(getDeadlineCountdown(deadline, before)).toMatchObject({ hours: 24, minutes: 0 });
  });

  test('custom labels (English)', () => {
    const labels = { hoursMinutes: 'in {h} h {m} min', hoursOnly: 'in {h} h', minutesOnly: 'in {m} min', overdue: 'Deadline passed' };
    expect(formatDeadlineCountdown(getDeadlineCountdown(plus(90 * MIN), now)!, labels)).toBe('in 1 h 30 min');
    expect(formatDeadlineCountdown({ state: 'overdue' }, labels)).toBe('Deadline passed');
  });

  test('only work that is not handed in counts down', () => {
    expect(countdownApplies('venter')).toBe(true);
    expect(countdownApplies('mangler')).toBe(true);
    expect(countdownApplies('afleveret')).toBe(false);
  });
});

describe('createMinuteTicker', () => {
  // The ticker listens for visibilitychange when a document exists. Other test
  // files leave partial fake documents on globalThis, and which file runs first
  // differs between machines, so these tests bring their own.
  let savedDocument: PropertyDescriptor | undefined;
  beforeEach(() => {
    savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: Object.assign(new EventTarget(), { visibilityState: 'hidden' }),
    });
  });
  afterEach(() => {
    if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  function fakeTimers(start: number) {
    let clock = start;
    const pending = new Map<number, { at: number; fn: () => void }>();
    let nextId = 1;
    const timers: TickerTimers = {
      now: () => clock,
      setTimeout: (fn, ms) => { const id = nextId++; pending.set(id, { at: clock + ms, fn }); return id; },
      clearTimeout: (id) => { pending.delete(id as number); },
    };
    const advance = (ms: number) => {
      const target = clock + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        clock = due[1].at;
        due[1].fn();
      }
      clock = target;
    };
    return { timers, advance, pendingCount: () => pending.size };
  }

  test('one timer for many subscribers, aligned to the minute, stops with the last one', () => {
    const start = new Date(2026, 11, 19, 14, 48, 30).getTime();
    const fake = fakeTimers(start);
    const ticker = createMinuteTicker(fake.timers);
    const a: number[] = [];
    const b: number[] = [];
    const offA = ticker.subscribe(now => a.push(now));
    const offB = ticker.subscribe(now => b.push(now));
    expect(fake.pendingCount()).toBe(1);

    fake.advance(29_000);
    expect(a).toHaveLength(0);
    fake.advance(2_000); // past 14:49:00
    expect(a).toHaveLength(1);
    expect(new Date(a[0]).getSeconds()).toBe(0);
    expect(b).toHaveLength(1);

    fake.advance(60_000);
    expect(a).toHaveLength(2);
    expect(fake.pendingCount()).toBe(1);

    offA();
    expect(ticker.running).toBe(true);
    offB();
    expect(ticker.running).toBe(false);
    expect(fake.pendingCount()).toBe(0);
  });

  test('a throwing listener does not stop the others', () => {
    const fake = fakeTimers(0);
    const ticker = createMinuteTicker(fake.timers);
    const seen: number[] = [];
    ticker.subscribe(() => { throw new Error('boom'); });
    ticker.subscribe(now => seen.push(now));
    fake.advance(61_000);
    expect(seen).toHaveLength(1);
  });
});
