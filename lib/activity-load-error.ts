/**
 * What the lesson overlay should do when `fetchActivityDetail` fails.
 *
 * - `cancelled`: the request was aborted (overlay closed, url changed); do nothing.
 * - `offline`: a transient failure while the browser is offline; keep the
 *   overlay open and retry when the connection comes back.
 * - `unavailable`: a transient failure while online (network error, timeout,
 *   5xx/408/429); keep the overlay open and offer a retry.
 * - `navigate`: anything else (logged out, other 4xx, parse errors, unknown
 *   errors); close the overlay and let a real navigation show Lectio's page.
 *   A logged-out answer is never retried, so the autologin key is not
 *   presented again.
 *
 * Pure: it only inspects the error and the `online` flag. Errors are matched
 * by name as well as by class so the module stays free of side-effecting
 * imports (lectio-fetch, posthog) and works across bundles.
 */
export type ActivityLoadErrorKind = 'cancelled' | 'offline' | 'unavailable' | 'navigate';

/** Messages browsers use for a fetch that never got an answer. */
const NETWORK_FAILURE_MESSAGE = /failed to fetch|networkerror|network error|load failed|network request failed|internet connection/i;

function errorName(err: unknown): string | undefined {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : undefined;
}

function errorMessage(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : '';
}

function probeOutcomeOf(err: unknown): string | undefined {
  const outcome = (err as { probeOutcome?: unknown } | null)?.probeOutcome;
  return typeof outcome === 'string' ? outcome : undefined;
}

function httpStatusOf(err: unknown): number | undefined {
  if (errorName(err) !== 'ActivityFetchHttpError') return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

function isNetworkFailure(err: unknown): boolean {
  // `LectioNetworkError` is a TypeError named 'TypeError' that carries the
  // probe outcome; a bare TypeError counts only when its message is a
  // browser network failure, so a parser bug (also a TypeError) still
  // navigates to the real page instead of offering a retry that cannot help.
  if (!(err instanceof TypeError) && errorName(err) !== 'TypeError') return false;
  return probeOutcomeOf(err) !== undefined || NETWORK_FAILURE_MESSAGE.test(errorMessage(err));
}

function isTimeout(err: unknown): boolean {
  // `LectioRequestTimeoutError` and `AbortSignal.timeout()` both use 'TimeoutError'.
  return errorName(err) === 'TimeoutError';
}

export function classifyActivityLoadError(err: unknown, online: boolean): ActivityLoadErrorKind {
  if (errorName(err) === 'AbortError') return 'cancelled';

  // Logged out: never retry, so the key is not presented again.
  if (errorMessage(err) === 'SESSION_EXPIRED' || errorName(err) === 'LectioLoggedOutError') return 'navigate';

  const status = httpStatusOf(err);
  const transient = isNetworkFailure(err) || isTimeout(err) || (status !== undefined && isTransientStatus(status));
  if (!transient) return 'navigate';

  return online === false || probeOutcomeOf(err) === 'browser_offline' ? 'offline' : 'unavailable';
}
