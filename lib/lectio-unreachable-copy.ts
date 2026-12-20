/**
 * Which "Lectio can't be reached" copy a failed read should show, and how
 * long an automatic refresh should wait after one.
 *
 * - `offline`: the browser has no connection ("Du er offline"). Retry once
 *   the `online` event fires; do not poll meanwhile.
 * - `unavailable`: online, but Lectio did not answer in time or answered
 *   with a 5xx/408/429 (today's "Lectio svarer ikke lige nu" copy).
 * - `null`: anything else (logged out, aborted, parse errors, other 4xx):
 *   the caller keeps its own handling.
 *
 * Pure: it only looks at the error and the `online` flag. Beskeder's own
 * read errors (`BeskederReadError` with an HTTP status, the 45 s
 * `BeskederDeadlineError`) are matched by name, everything else goes
 * through the lesson overlay's classifier.
 */
import { classifyActivityLoadError } from '@/lib/activity-load-error';

export type LectioUnreachableCopy = 'offline' | 'unavailable';

function errorName(err: unknown): string | undefined {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : undefined;
}

function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export function lectioUnreachableCopy(err: unknown, online: boolean): LectioUnreachableCopy | null {
  const name = errorName(err);
  if (name === 'AbortError') return null;
  if (name === 'BeskederSessionLostError' || name === 'LectioLoggedOutError') return null;

  if (name === 'BeskederDeadlineError') return online ? 'unavailable' : 'offline';
  if (name === 'BeskederReadError') {
    const status = (err as { status?: unknown }).status;
    if (typeof status !== 'number' || !isTransientStatus(status)) return null;
    return online ? 'unavailable' : 'offline';
  }

  const kind = classifyActivityLoadError(err, online);
  return kind === 'offline' || kind === 'unavailable' ? kind : null;
}

/** `navigator.onLine`, treating a missing navigator (tests, workers) as online. */
export function browserOnline(): boolean {
  try {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  } catch {
    return true;
  }
}

// ── Automatic refresh backoff ─────────────────────────────────────────

/** First pause after a failed automatic refresh; doubles per failure. */
export const POLL_BACKOFF_BASE_MS = 60_000;
/** The pause never grows beyond this. */
export const POLL_BACKOFF_MAX_MS = 300_000;

/** Pause after `failures` failed automatic refreshes in a row: 0, 60 s, 120 s, 240 s, then 300 s. */
export function pollBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(POLL_BACKOFF_BASE_MS * 2 ** (failures - 1), POLL_BACKOFF_MAX_MS);
}

/**
 * Backoff state for one automatic refresh loop. `fail()` after a timeout or
 * an unavailable answer, `reset()` after a success, a manual refresh or the
 * `online` event. Manual refreshes never ask `canPoll()`.
 *
 * Every refresh runs between `begin()` and `end()`. While one is in flight
 * `canPoll()` is false, so a slow request (up to 45 s) never piles up the
 * next interval ticks behind it. Overlapping refreshes of the same URL share
 * one request in `lectioFetch`, so they all fail together: only the first
 * failure per pause counts. `fail(ticket)` with a ticket from before the
 * latest `fail()`/`reset()` is ignored, so one timeout pauses 60 s, not 300 s.
 */
export class PollBackoff {
  private failures = 0;
  private until = 0;
  /** Bumped by every fail() and reset(); a ticket from an older epoch is stale. */
  private epoch = 0;
  private running = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** A refresh starts. Returns its ticket for `fail()`; call `end()` when it settles. */
  begin(): number {
    this.running += 1;
    return this.epoch;
  }

  /** A refresh started with `begin()` settled (either way). */
  end(): void {
    if (this.running > 0) this.running -= 1;
  }

  /**
   * Record a failed refresh. Returns the pause it starts, or 0 when `ticket`
   * is from a refresh that started before the latest pause or reset (its
   * failure was already counted, or a newer answer superseded it).
   */
  fail(ticket: number = this.epoch): number {
    if (ticket !== this.epoch) return 0;
    this.epoch += 1;
    this.failures += 1;
    const ms = pollBackoffMs(this.failures);
    this.until = this.now() + ms;
    return ms;
  }

  reset(): void {
    this.epoch += 1;
    this.failures = 0;
    this.until = 0;
  }

  /** True when an automatic refresh may run now: not paused and none in flight. */
  canPoll(): boolean {
    return this.running === 0 && this.now() >= this.until;
  }

  get failureCount(): number {
    return this.failures;
  }

  get inFlight(): boolean {
    return this.running > 0;
  }
}

/**
 * What a failed refresh does to its backoff: an unavailable answer (timeout,
 * 5xx) pauses it; offline needs no pause (nothing polls while offline, and
 * `online` resets it). Pass the refresh's `begin()` ticket so overlapping
 * failures count once. Returns the pause started, or 0.
 */
export function backoffAfterPollError(
  backoff: PollBackoff,
  err: unknown,
  online = browserOnline(),
  ticket?: number,
): number {
  return lectioUnreachableCopy(err, online) === 'unavailable' ? backoff.fail(ticket) : 0;
}
