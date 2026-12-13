/**
 * "Last good copy" — pure policy (no DOM, no storage).
 *
 * When Lectio is down, slow or erroring, or the student is offline, the key
 * pages (own schedule this/next week, Lektier, Opgaver, Karakterer, Fravær)
 * can show the last copy BetterLectio rendered successfully, behind a plain
 * banner that says how old it is. The copies live in the same per-student
 * IndexedDB store as the instant-navigation snapshots
 * (`lib/instant-nav/snapshot-cache.ts`); this module only decides *when* a
 * copy may be saved or shown.
 *
 * Rules that must never be broken:
 * - a copy is never shown as fresh: it always gets the age banner and is
 *   rendered inert (no forms, no handlers);
 * - a login page is never saved, and never replaced by a copy;
 * - copies are per student, at most `OFFLINE_RETENTION_MS` old, and wiped on
 *   logout or when another student's pages start arriving;
 * - a page the remote kill switch forces native never gets a copy.
 */

import type { InstantRoute } from '@/lib/instant-nav/routes';
import { getIsoWeek, parseLectioWeekParam, type IsoWeek } from '@/lib/iso-week';

/** Copies older than this are never shown and are purged on open. */
export const OFFLINE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** localStorage key holding `${schoolId}:${studentId}` of the cache owner. */
export const OFFLINE_OWNER_KEY = 'bl-offline-copy-owner';

export type OfflinePage = 'lektier' | 'opgaver' | 'karakterer' | 'fravaer' | 'skema';

export type OfflineReason = 'offline' | 'unavailable';

const OFFLINE_PAGES: ReadonlySet<string> = new Set(['lektier', 'opgaver', 'karakterer', 'fravaer', 'skema']);

/** Remote-config key that forces this page native (schedule uses `schedule`). */
export function offlineKillKey(page: OfflinePage): string {
  return page === 'skema' ? 'schedule' : page;
}

/** True when a saved copy may still be shown (never from the future). */
export function isUsableLastGood(savedAt: number, now: number, retention = OFFLINE_RETENTION_MS): boolean {
  const age = now - savedAt;
  return Number.isFinite(age) && age >= 0 && age <= retention;
}

// ── Routes ─────────────────────────────────────────────────────────────

export interface OfflineRoute {
  page: OfflinePage;
  /** Cache key (without the student prefix). */
  key: string;
  href: string;
}

function weekKey(week: IsoWeek): string {
  return `${week.year}-W${String(week.week).padStart(2, '0')}`;
}

/** ISO week key of `date` plus `offset` weeks. */
export function isoWeekKeyOffset(date: Date, offsetWeeks: number): string {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetWeeks * 7);
  return weekKey(getIsoWeek(d));
}

/** Schedule cache key for a week, e.g. `skema|/lectio/94/skemany.aspx|2026-W51`. */
export function scheduleKey(pathname: string, isoWeekKey: string): string {
  return `skema|${pathname.toLowerCase()}|${isoWeekKey}`;
}

/** Only this week and next week are kept for the schedule. */
export function isCacheableScheduleWeek(isoWeekKey: string, now: Date): boolean {
  return isoWeekKey === isoWeekKeyOffset(now, 0) || isoWeekKey === isoWeekKeyOffset(now, 1);
}

/** ISO week key from a schedule's Monday (or any day) `YYYY-MM-DD`. */
export function isoWeekKeyFromDate(ymd: string): string | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return weekKey(getIsoWeek(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))));
}

/**
 * Map an instant-nav route (already validated: same school, own pages only)
 * to the offline cache key. Schedule URLs are keyed by ISO week so that
 * `skemany.aspx` and `skemany.aspx?week=<this week>` share one copy.
 * Returns the keys to try in order (schedule without `week=` on a weekend
 * may show next week, so both are tried).
 */
export function offlineRouteKeys(route: InstantRoute | null, now: Date): OfflineRoute[] {
  if (!route || !OFFLINE_PAGES.has(route.page)) return [];
  const page = route.page as OfflinePage;
  // Own pages only (routes.ts rejects foreign `elevid`), so the content is
  // fully determined by the path: `?elevid=`/`?prevurl=` must not split it.
  if (page !== 'skema') return [{ page, key: route.pathname, href: route.href }];
  let weekParam: string | null = null;
  try {
    weekParam = new URL(route.href).searchParams.get('week');
  } catch { /* ignore */ }
  if (weekParam) {
    const parsed = parseLectioWeekParam(weekParam);
    if (!parsed) return [];
    return [{ page, key: scheduleKey(route.pathname, weekKey(parsed)), href: route.href }];
  }
  const keys = [scheduleKey(route.pathname, isoWeekKeyOffset(now, 0))];
  const day = now.getDay();
  if (day === 0 || day === 6) keys.push(scheduleKey(route.pathname, isoWeekKeyOffset(now, 1)));
  return keys.map((key) => ({ page, key, href: route.href }));
}

// ── Is Lectio unavailable? ─────────────────────────────────────────────

export interface DocumentSignals {
  /** Navigation/response status when known (0/null = unknown). */
  status: number | null;
  hasMasterHeader: boolean;
  hasPasswordField: boolean;
  /** Path is login.aspx / login_list.aspx. */
  isLoginPath: boolean;
  /** `isLoginHtml` matched the markup. */
  loginHtml: boolean;
  /** Visible text (trimmed is fine). */
  text: string;
}

/** Wording seen on Lectio/IIS/proxy error and maintenance pages. */
const UNAVAILABLE_TEXT =
  /(service unavailable|bad gateway|gateway time-?out|server error|runtime error|internal server error|der opstod en (ukendt )?fejl|ikke tilgængelig|utilgængelig|vedligehold|nedetid|prøv igen senere|too many requests|temporarily unavailable)/i;

/**
 * Decide whether a document that arrived for a key page is "Lectio is not
 * answering properly" (show the last good copy) rather than a real page or
 * a login page (never cover it).
 */
export function isLectioUnavailableDocument(s: DocumentSignals): boolean {
  if (s.isLoginPath || s.hasPasswordField || s.loginHtml) return false;
  // A real Lectio page, even one with an error popup, is shown as is.
  if (s.hasMasterHeader) return false;
  if (s.status !== null && s.status >= 500) return true;
  if (s.status !== null && s.status >= 400) return false;
  return UNAVAILABLE_TEXT.test(s.text);
}

/**
 * For an in-page fetch (instant navigation): network error/timeout or a 5xx
 * means unavailable; a login/redirect/identity problem never does.
 */
export function isUnavailableFetch(outcome: { networkError: boolean; status?: number | null }): boolean {
  if (outcome.networkError) return true;
  return typeof outcome.status === 'number' && outcome.status >= 500;
}

// ── Owner (per-student wiping) ─────────────────────────────────────────

export function offlineOwnerKey(schoolId: string, studentId: string): string {
  return `${schoolId}:${studentId}`;
}

/** Another student's (or another school's) copies are stored: wipe first. */
export function shouldWipeForOwner(stored: string | null, current: string): boolean {
  return Boolean(stored) && stored !== current;
}

// ── Banner text ────────────────────────────────────────────────────────

export type BannerLocale = 'da' | 'en';

const WEEKDAYS: Record<BannerLocale, string[]> = {
  da: ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const MONTHS: Record<BannerLocale, string[]> = {
  da: ['jan.', 'feb.', 'mar.', 'apr.', 'maj', 'jun.', 'jul.', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "i dag 14:05", "i går 14:05", "mandag 14:05", "3. dec. 14:05". */
export function formatSavedAt(savedAt: number, now: number, locale: BannerLocale = 'da'): string {
  const d = new Date(savedAt);
  const days = Math.round((startOfDay(now) - startOfDay(savedAt)) / 86_400_000);
  const time = hhmm(d);
  if (locale === 'en') {
    if (days <= 0) return `today ${time}`;
    if (days === 1) return `yesterday ${time}`;
    if (days < 7) return `${WEEKDAYS.en[d.getDay()]} ${time}`;
    return `${MONTHS.en[d.getMonth()]} ${d.getDate()} ${time}`;
  }
  if (days <= 0) return `i dag ${time}`;
  if (days === 1) return `i går ${time}`;
  if (days < 7) return `${WEEKDAYS.da[d.getDay()]} ${time}`;
  return `${d.getDate()}. ${MONTHS.da[d.getMonth()]} ${time}`;
}

export interface BannerText {
  title: string;
  detail: string;
}

export function offlineBannerText(
  reason: OfflineReason,
  savedAt: number,
  now: number,
  locale: BannerLocale = 'da',
): BannerText {
  const when = formatSavedAt(savedAt, now, locale);
  if (locale === 'en') {
    return {
      title: reason === 'offline'
        ? `Showing saved data from ${when} – you are offline`
        : `Showing saved data from ${when} – Lectio is not responding right now`,
      detail: 'Actions won’t work until Lectio responds again.',
    };
  }
  return {
    title: reason === 'offline'
      ? `Viser gemt data fra ${when} – du er offline`
      : `Viser gemt data fra ${when} – Lectio svarer ikke lige nu`,
    detail: 'Handlinger virker ikke, før Lectio svarer igen.',
  };
}
