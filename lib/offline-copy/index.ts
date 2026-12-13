/**
 * "Last good copy" — content-script glue: record copies of the key pages
 * after they rendered successfully, and show them when Lectio is down or the
 * student is offline. Storage is the shared instant-nav snapshot cache.
 *
 * Three ways a copy is shown:
 * 1. Lectio answered a key page with an error/maintenance document (5xx,
 *    gateway page): `showOfflineCopyForErrorPage` replaces it (standalone).
 * 2. The student is offline and clicks a link to a key page in a live tab:
 *    `installOfflineIntercept` paints the copy in place (history entry with
 *    `blOffline`), instead of the browser's offline error page.
 * 3. An instant-navigation fetch fails with a network error/timeout/5xx:
 *    the controller calls `showOfflineCopy` (see content.tsx).
 * Never for a login page, a foreign student's page, or a page the remote
 * kill switch forces native (`isAllowed`).
 */

import { classifyInstantUrl, isInterceptableClick, type RouteContext } from '@/lib/instant-nav/routes';
import {
  captureRenderedSnapshot,
  getSharedSnapshotCache,
  purgePersistedSnapshots,
  snapshotId,
  type PageSnapshot,
} from '@/lib/instant-nav/snapshot-cache';
import { extractLoggedInStudentId } from '@/lib/instant-nav/swap';
import { isLoginHtml } from '@/lib/lectio-fetch';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { extractScheduleWeek } from '@/lib/notifications/parse';
import {
  isCacheableScheduleWeek,
  isLectioUnavailableDocument,
  isoWeekKeyFromDate,
  offlineOwnerKey,
  offlineRouteKeys,
  scheduleKey,
  type OfflinePage,
  type OfflineReason,
} from './policy';
import { isOfflineCopyShown, mountOfflineCopyIn } from './view';

export interface OfflineCopyContext {
  schoolId: string;
  studentId: string;
  /** Setting on, feature not killed, and page not forced native remotely. */
  isAllowed(page: OfflinePage): boolean;
}

function routeContext(ctx: OfflineCopyContext): RouteContext {
  return { origin: window.location.origin, schoolId: ctx.schoolId, ownStudentId: ctx.studentId };
}

function claim(ctx: OfflineCopyContext) {
  getSharedSnapshotCache().claimOwner(offlineOwnerKey(ctx.schoolId, ctx.studentId));
}

/** Wipe every saved copy (logout, setting turned off). */
export function purgeOfflineCopies(): void {
  purgePersistedSnapshots();
}

// ── Recording ──────────────────────────────────────────────────────────

/**
 * Save the parsed own schedule week. Must run on the pristine Lectio DOM
 * (before brick enhancement rewrites tooltips). Only this and next week.
 */
export function recordScheduleWeek(doc: Document, ctx: OfflineCopyContext, now = new Date()): boolean {
  try {
    const route = classifyInstantUrl(window.location.href, routeContext(ctx));
    if (route?.page !== 'skema' || !ctx.isAllowed('skema')) return false;
    if (doc.querySelector('input[type="password"]')) return false;
    if (isOtherSchoolYearSelected(doc, now)) return false;
    const pageStudent = extractLoggedInStudentId(doc);
    if (pageStudent && pageStudent !== ctx.studentId) return false;
    const parsed = extractScheduleWeek(doc, window.location.origin);
    if (!parsed.ok) return false;
    const week = isoWeekKeyFromDate(parsed.items.days[0] ?? '');
    if (!week || !isCacheableScheduleWeek(week, now)) return false;
    claim(ctx);
    const snapshot: PageSnapshot = {
      id: snapshotId(ctx.studentId, scheduleKey(route.pathname, week)),
      studentId: ctx.studentId,
      html: '',
      bodyClasses: [],
      title: doc.title,
      savedAt: now.getTime(),
      kind: 'schedule',
      schedule: { week, days: parsed.items.days, lessons: parsed.items.lessons },
    };
    getSharedSnapshotCache().put(snapshot);
    return true;
  } catch {
    return false;
  }
}

/**
 * Snapshot the rendered redesign of the current key page after it settled
 * (and again on pagehide). Used when instant navigation is not installed;
 * the controller records its own pages otherwise.
 */
export function startRenderedRecorder(
  ctx: OfflineCopyContext,
  isRedesignActive: (page: string) => boolean,
): void {
  const capture = () => {
    try {
      const route = classifyInstantUrl(window.location.href, routeContext(ctx));
      if (!route?.target || !ctx.isAllowed(route.page as OfflinePage)) return;
      if (!isRedesignActive(route.page) || isOfflineCopyShown()) return;
      const container = document.getElementById('il-lectio-content');
      const wrapper = document.getElementById('il-original-content');
      if (!container || !wrapper || container.classList.contains('bl-instant-snapshot-active')) return;
      const snapshot = captureRenderedSnapshot({
        container,
        wrapper,
        id: snapshotId(ctx.studentId, route.pathname),
        studentId: ctx.studentId,
        bodyClasses: Array.from(document.body.classList),
        title: document.title,
        now: Date.now(),
      });
      if (!snapshot) return;
      claim(ctx);
      getSharedSnapshotCache().put(snapshot);
    } catch { /* best effort */ }
  };
  setTimeout(capture, 2500);
  setTimeout(capture, 9000);
  window.addEventListener('pagehide', capture);
}

// ── Lookup ─────────────────────────────────────────────────────────────

export async function findLastGood(href: string, ctx: OfflineCopyContext, now = new Date()): Promise<{ page: OfflinePage; snapshot: PageSnapshot | null } | null> {
  const route = classifyInstantUrl(href, routeContext(ctx));
  const keys = offlineRouteKeys(route, now);
  if (keys.length === 0 || !ctx.isAllowed(keys[0].page)) return null;
  const cache = getSharedSnapshotCache();
  for (const key of keys) {
    const hit = await cache.getLastGood(snapshotId(ctx.studentId, key.key));
    if (hit && hit.studentId === ctx.studentId) return { page: key.page, snapshot: hit };
  }
  return { page: keys[0].page, snapshot: null };
}

// ── 1. Lectio error page (standalone) ──────────────────────────────────

function navigationStatus(): number | null {
  try {
    const entry = performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
    const status = entry?.responseStatus;
    return typeof status === 'number' && status > 0 ? status : null;
  } catch {
    return null;
  }
}

export interface ErrorPageResult {
  shown: boolean;
  page?: OfflinePage;
  ageMs?: number;
}

/**
 * The document for a key page is an error/maintenance page (no master
 * header): replace it with the saved copy. Resolves `shown: false` (and
 * leaves Lectio's page alone) for anything else.
 */
export async function showOfflineCopyForErrorPage(ctx: OfflineCopyContext): Promise<ErrorPageResult> {
  const html = document.documentElement?.outerHTML ?? '';
  const unavailable = isLectioUnavailableDocument({
    status: navigationStatus(),
    hasMasterHeader: Boolean(document.querySelector('.ls-master-header')),
    hasPasswordField: Boolean(document.querySelector('input[type="password"]')),
    isLoginPath: /\/login(?:_list)?\.aspx/i.test(window.location.pathname),
    loginHtml: isLoginHtml(html),
    text: (document.body?.innerText ?? '').slice(0, 4000),
  });
  if (!unavailable) return { shown: false };
  const found = await findLastGood(window.location.href, ctx);
  if (!found?.snapshot) return { shown: false };

  const root = document.createElement('div');
  root.id = 'il-root';
  const content = document.createElement('div');
  content.id = 'il-lectio-content';
  root.appendChild(content);
  document.body.appendChild(root);
  document.documentElement.classList.add('bl-offline-standalone');
  document.body.classList.add('il-dashboard-active');
  const unmount = mountOfflineCopyIn(content, {
    snapshot: found.snapshot,
    reason: navigator.onLine === false ? 'offline' : 'unavailable',
    onRetry: () => window.location.reload(),
    onShowNative: () => {
      unmount();
      root.remove();
      document.documentElement.classList.remove('bl-offline-standalone');
      document.body.classList.remove('il-dashboard-active');
    },
  });
  return { shown: true, page: found.page, ageMs: Date.now() - found.snapshot.savedAt };
}

// ── 2. Offline click intercept (live tab) ──────────────────────────────

let interceptInstalled = false;
let unmountCurrent: (() => void) | null = null;

function closeOverlay() {
  unmountCurrent?.();
  unmountCurrent = null;
}

async function showInPlace(href: string, ctx: OfflineCopyContext, reason: OfflineReason, onShown?: (page: OfflinePage, snapshot: PageSnapshot | null) => void): Promise<boolean> {
  const found = await findLastGood(href, ctx);
  if (!found) return false;
  const container = document.getElementById('il-lectio-content');
  if (!container) return false;
  closeOverlay();
  unmountCurrent = mountOfflineCopyIn(container, {
    snapshot: found.snapshot,
    reason,
    onRetry: () => window.location.reload(),
  });
  onShown?.(found.page, found.snapshot);
  return true;
}

/**
 * While the browser reports offline, a click on a link to a key page shows
 * its saved copy in place (or an honest "no saved copy" note) instead of the
 * browser's offline error page. Online clicks are never touched.
 */
export function installOfflineIntercept(
  ctx: OfflineCopyContext,
  onShown?: (page: OfflinePage, snapshot: PageSnapshot | null) => void,
): void {
  if (interceptInstalled) return;
  interceptInstalled = true;
  const rctx = routeContext(ctx);

  document.addEventListener('click', (event) => {
    if (navigator.onLine !== false) return;
    const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.closest('[inert]')) return;
    if (!isInterceptableClick(event, {
      hrefAttr: anchor.getAttribute('href'),
      target: anchor.getAttribute('target'),
      hasDownload: anchor.hasAttribute('download'),
      hasOnclick: anchor.hasAttribute('onclick'),
      optedOut: false,
    })) return;
    const route = classifyInstantUrl(anchor.href, rctx);
    const keys = offlineRouteKeys(route, new Date());
    if (!route || keys.length === 0 || !ctx.isAllowed(keys[0].page)) return;
    // Offline: the real navigation can only end on the browser error page.
    event.preventDefault();
    const href = route.href;
    void showInPlace(href, ctx, 'offline', onShown).then((shown) => {
      if (!shown) {
        window.location.assign(href);
        return;
      }
      try {
        if (history.state?.blOffline) history.replaceState({ blOffline: 1 }, '', href);
        else history.pushState({ blOffline: 1 }, '', href);
      } catch { /* ignore */ }
    });
  }, { capture: true });

  window.addEventListener('popstate', () => {
    if ((history.state as { blOffline?: number } | null)?.blOffline) {
      const reason: OfflineReason = navigator.onLine === false ? 'offline' : 'unavailable';
      void showInPlace(window.location.href, ctx, reason, onShown).then((shown) => {
        if (!shown) window.location.reload();
      });
      return;
    }
    // Back to a live entry: drop the copy (instant-nav handles its own entries).
    if (unmountCurrent && isOfflineCopyShown()) closeOverlay();
    else unmountCurrent = null;
  });
}
