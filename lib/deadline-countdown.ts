// Live last-day countdown for assignment deadlines.
//
// Pure helpers (countdown state + formatting) plus one shared minute ticker:
// however many rows show a countdown, the page runs a single timer aligned to
// the wall-clock minute, and only while something is subscribed.

export const COUNTDOWN_WINDOW_MS = 24 * 60 * 60_000;
export const COUNTDOWN_URGENT_MS = 2 * 60 * 60_000;

export type DeadlineCountdown =
  | {
      state: 'upcoming';
      /** Whole minutes left, rounded up (30 s left = 1 min). */
      totalMinutes: number;
      hours: number;
      minutes: number;
      /** Under 2 hours left. */
      urgent: boolean;
    }
  | { state: 'overdue' };

/**
 * Countdown for a deadline in the last 24 hours before it, and "overdue" for
 * the 24 hours after it. Outside that window (or for an invalid date) there
 * is nothing live to show: `null`.
 */
export function getDeadlineCountdown(deadline: Date, now: Date = new Date()): DeadlineCountdown | null {
  const due = deadline?.getTime?.();
  if (typeof due !== 'number' || Number.isNaN(due)) return null;
  const diff = due - now.getTime();
  if (diff > COUNTDOWN_WINDOW_MS) return null;
  if (diff <= 0) return -diff <= COUNTDOWN_WINDOW_MS ? { state: 'overdue' } : null;
  const totalMinutes = Math.ceil(diff / 60_000);
  return {
    state: 'upcoming',
    totalMinutes,
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
    urgent: diff < COUNTDOWN_URGENT_MS,
  };
}

export interface CountdownLabels {
  /** e.g. 'om {h} t {m} min' */
  hoursMinutes: string;
  /** e.g. 'om {h} t' */
  hoursOnly: string;
  /** e.g. 'om {m} min' */
  minutesOnly: string;
  /** e.g. 'Fristen er overskredet' */
  overdue: string;
}

export const DA_COUNTDOWN_LABELS: CountdownLabels = {
  hoursMinutes: 'om {h} t {m} min',
  hoursOnly: 'om {h} t',
  minutesOnly: 'om {m} min',
  overdue: 'Fristen er overskredet',
};

export function formatDeadlineCountdown(countdown: DeadlineCountdown, labels: CountdownLabels = DA_COUNTDOWN_LABELS): string {
  if (countdown.state === 'overdue') return labels.overdue;
  const fill = (template: string) => template
    .replace('{h}', String(countdown.hours))
    .replace('{m}', String(countdown.minutes));
  if (countdown.hours === 0) return fill(labels.minutesOnly);
  if (countdown.minutes === 0) return fill(labels.hoursOnly);
  return fill(labels.hoursMinutes);
}

/** Should this assignment show a live countdown at all? Only work not handed in. */
export function countdownApplies(status: string): boolean {
  return status === 'venter' || status === 'mangler';
}

// ── Shared minute ticker ───────────────────────────────────────────────

type Listener = (now: number) => void;

export interface TickerTimers {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const defaultTimers: TickerTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * One timer for any number of subscribers. It fires just after each
 * wall-clock minute boundary (so "om 5 t 12 min" changes when the clock
 * does), re-arms itself with setTimeout (no drift), stops when the last
 * subscriber leaves, and ticks immediately when the tab becomes visible
 * again, because browsers throttle timers in background tabs.
 */
export function createMinuteTicker(timers: TickerTimers = defaultTimers) {
  const listeners = new Set<Listener>();
  let handle: unknown = null;
  let visibilityBound = false;

  const emit = () => {
    const now = timers.now();
    for (const listener of [...listeners]) {
      try { listener(now); } catch { /* one row must not stop the others */ }
    }
  };

  const arm = () => {
    const now = timers.now();
    const delay = 60_000 - (now % 60_000) + 50;
    handle = timers.setTimeout(() => {
      handle = null;
      emit();
      if (listeners.size > 0) arm();
    }, delay);
  };

  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') emit();
  };

  const stop = () => {
    if (handle !== null) timers.clearTimeout(handle);
    handle = null;
    if (visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    visibilityBound = false;
  };

  return {
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      if (handle === null) arm();
      if (!visibilityBound && typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
        visibilityBound = true;
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    /** For tests and diagnostics. */
    get size() { return listeners.size; },
    get running() { return handle !== null; },
  };
}

/** The page-wide ticker every countdown shares. */
export const minuteTicker = createMinuteTicker();
