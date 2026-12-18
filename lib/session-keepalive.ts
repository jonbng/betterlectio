// Pure helpers for the session keep-alive (entrypoints/session-renew.content.ts).
// Kept free of DOM globals so the rules can be unit tested.

/** Proactive renewal starts after this much idle time (Lectio warns at ~50 min). */
export const RENEW_AFTER_MS = 45 * 60 * 1000;

/**
 * Past this idle time the ASP.NET session (it idles out after ~60 min) may
 * already be gone. A ping then would be answered through the
 * `autologinkeyV2` cookie, which is single-use and rotates. The keep-alive
 * never presents that key: past this point it does nothing and leaves the
 * session to a real page load.
 */
export const MAX_SAFE_IDLE_MS = 55 * 60 * 1000;

/**
 * School id of the current page, from the URL path only (Lectio's own
 * `GetBaseSchoolURL` does the same). The `BaseSchoolUrl` cookie is not a
 * reliable source: in production it gave ids of other schools, and the ping
 * went to `/lectio/<wrong id>/ping.aspx`, which Lectio answers with a
 * redirect to a 404 page.
 */
export function keepAliveSchoolId(pathname: string): string | null {
  return pathname.match(/^\/lectio\/(\d+)\//i)?.[1] ?? null;
}

/** Ping URL for the school of the page at `pageUrl`, or null when it has none. */
export function keepAlivePingUrl(pageUrl: string, now: number): string | null {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return null;
  }
  const schoolId = keepAliveSchoolId(page.pathname);
  if (!schoolId) return null;
  const ping = new URL(`/lectio/${schoolId}/ping.aspx`, page.origin);
  ping.searchParams.set('_ilts', String(now));
  return ping.href;
}

/** Lectio's `LastAuthenticatedPageLoad2` cookie (ms epoch), or null. */
export function lastAuthenticatedPageLoad(cookie: string): number | null {
  const match = cookie.match(/(?:^|;\s*)LastAuthenticatedPageLoad2=(\d+)/);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

/**
 * Last moment the session was known alive: Lectio's cookie (any tab's
 * authenticated page load) or this tab's last successful ping.
 */
export function lastKnownAlive(cookie: string, lastPingOkAt: number | null): number | null {
  const fromCookie = lastAuthenticatedPageLoad(cookie);
  if (fromCookie === null && lastPingOkAt === null) return null;
  return Math.max(fromCookie ?? 0, lastPingOkAt ?? 0);
}

/** True while a ping cannot make Lectio fall back to the autologin key. */
export function isSafeToPing(lastAlive: number | null, now: number): boolean {
  if (lastAlive === null) return false;
  const idle = now - lastAlive;
  return idle >= 0 && idle < MAX_SAFE_IDLE_MS;
}

/** Proactive renewal: idle long enough to need it, short enough to be safe. */
export function shouldProactivelyRenew(lastAlive: number | null, now: number): boolean {
  if (lastAlive === null) return false;
  return now - lastAlive > RENEW_AFTER_MS && isSafeToPing(lastAlive, now);
}

/** A ping answer that proves the session is alive. */
export function isRenewedResponse(response: { ok: boolean; url: string }): boolean {
  return response.ok && !/login(?:_list)?\.aspx/i.test(response.url);
}
