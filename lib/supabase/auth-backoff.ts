// Shared constants/helpers for Supabase auth retry throttling.
//
// Every Supabase auth attempt mints a Lectio QR code (a POST to
// studentIndstillinger.aspx) and calls the `lectio-auth` edge function, so
// failures must back off hard instead of retrying on every page view.

/** Error string the background returns while auth is backing off. */
export const AUTH_BACKOFF_ERROR = 'Backoff active.';
/** Error string while the user's own Lectio session is known to be logged out. */
export const AUTH_LECTIO_LOGGED_OUT_ERROR = 'Lectio logged out';
/** Error string for an authenticated RPC requested without any Supabase session. */
export const NO_SESSION_ERROR = 'no_session';

export const AUTH_BACKOFF_BASE_MS = 30_000;
export const AUTH_BACKOFF_CAP_MS = 6 * 60 * 60 * 1000;

/** Exponential backoff after `failures` consecutive failed attempts (30 s doubling, 6 h cap). */
export function getAuthBackoffMs(failures: number): number {
  if (!Number.isFinite(failures) || failures <= 0) return 0;
  const exp = Math.min(failures - 1, 30);
  return Math.min(AUTH_BACKOFF_BASE_MS * 2 ** exp, AUTH_BACKOFF_CAP_MS);
}

/** True while a new attempt is not allowed yet. */
export function isAuthBackoffActive(
  state: { count: number; lastAttempt: number } | null | undefined,
  now = Date.now(),
): boolean {
  if (!state || state.count <= 0) return false;
  return now - state.lastAttempt < getAuthBackoffMs(state.count);
}

/** Auth results that mean "don't mint a QR now". */
export function isAuthThrottledError(error: unknown): boolean {
  return error === AUTH_BACKOFF_ERROR || error === AUTH_LECTIO_LOGGED_OUT_ERROR;
}

/**
 * RPCs that are intentionally callable without a user session (granted to
 * `anon`). Every other RPC requires a Supabase session.
 */
export const ANON_ALLOWED_RPCS: ReadonlySet<string> = new Set(['get_extension_health']);
