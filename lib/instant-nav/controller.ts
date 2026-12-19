/**
 * Instant navigation (beta) — Turbo-style in-place page swaps for an
 * allowlist of read-only pages BetterLectio fully re-renders.
 *
 * Flow for a click on an eligible link:
 *   1. preventDefault; reuse a prefetched response or start a (serialized)
 *      credentialed GET of the target.
 *   2. If a fresh snapshot of the target exists: tear down the current page,
 *      pushState, paint the inert snapshot ("Opdaterer…") immediately.
 *      Otherwise keep the current page and show a thin progress bar.
 *   3. Validate the response (200, HTML, no login/redirect, master header,
 *      aspnetForm, same logged-in student). Any problem → real navigation.
 *   4. Swap native content (morphing #aspnetForm so ViewState is fresh),
 *      update history/title, re-run only that page's injector, then drop the
 *      snapshot once the injector has its real data.
 *
 * Any exception after the DOM has started changing falls back to
 * `location.replace(target)`: every target is a plain GET page, so a reload
 * is always a correct (if slower) outcome.
 */

import {
  canSwap,
  classifyInstantUrl,
  isInterceptableClick,
  type InstantRoute,
  type InstantTargetPage,
  type RouteContext,
} from './routes';
import { lectioFetch } from '@/lib/lectio-fetch';
import {
  assessFetchedPage,
  clearPageClasses,
  findPreactRoots,
  swapOriginalContent,
  type FetchedPageProblem,
} from './swap';
import { PageFetcher, type FetchedPage } from './page-fetcher';
import {
  SnapshotCache,
  buildInertSnapshot,
  captureRenderedSnapshot,
  getSharedSnapshotCache,
  purgePersistedSnapshots,
  snapshotId,
  SNAPSHOT_EXCLUDED_IDS,
  type PageSnapshot,
} from './snapshot-cache';
import { isUnavailableFetch, type OfflineReason } from '@/lib/offline-copy/policy';
import { isLectioLoggedOut, sessionProbeOutcome, type SessionProbeOutcome } from '@/lib/lectio-fetch';

export type InstantNavOutcome = 'success' | 'fallback';

export interface InstantNavMetric {
  page: InstantTargetPage;
  outcome: InstantNavOutcome;
  /** `logged_out`: a network error that the queue's probe found to be a login bounce. */
  reason?: FetchedPageProblem | 'network' | 'logged_out' | 'swap_error' | 'inject_timeout' | 'offline_copy';
  /** Set when the fetch failed with a network error and the queue classified it (`lectioFetch` probe). */
  probeOutcome?: SessionProbeOutcome;
  mode: 'push' | 'pop';
  /** Click → real page swapped in and injector started. */
  durationMs: number;
  /** Click → first useful paint (snapshot or real page). */
  firstPaintMs: number;
  /** Click → injector settled (async data loaded). */
  settledMs?: number;
  snapshotHit: boolean;
  prefetchHit: boolean;
}

export interface InstantNavDeps {
  schoolId: string;
  studentId: string;
  /** Run a page injector; may return a promise settling when data is ready. */
  inject(page: InstantTargetPage, schoolId: string): unknown;
  /** Unmount a Preact root (render(null, el)). */
  unmount(el: Element): void;
  /** Clear module-level globals of the page being left (timers, observers). */
  teardownGlobals(): void;
  /** Re-run per-page native DOM enrichment (hold codes, teacher names...). */
  afterSwap(wrapper: HTMLElement): void;
  /** Set title from the fetched page and apply BetterLectio's title rules. */
  updateTitle(fetchedTitle: string): void;
  onMetric(metric: InstantNavMetric): void;
  /** Hover/press prefetch must also pass the global read-only allowlist. */
  isSafePrefetchUrl(href: string): boolean;
  /**
   * Re-checked on every click/prefetch/popstate: false (e.g. the remote kill
   * switch forced that page native) means a real navigation instead.
   */
  isTargetAllowed?(page: InstantTargetPage): boolean;
  updatingLabel: string;
  /**
   * Lectio unreachable (network error/timeout/5xx): paint the last good copy
   * of `route` inside `container` instead of a real navigation (which would
   * end on the browser's error page). Returns false when there is nothing to
   * show (no copy, kill switch, setting off) so the caller navigates.
   */
  showOfflineCopy?(args: {
    snapshot: PageSnapshot;
    reason: OfflineReason;
    container: HTMLElement;
    href: string;
  }): boolean;
}

const SNAPSHOT_ID = 'bl-instant-snapshot';
const PROGRESS_ID = 'bl-instant-progress';
const SNAPSHOT_ACTIVE_CLASS = 'bl-instant-snapshot-active';
const SETTLE_TIMEOUT_MS = 6000;
const HOVER_DELAY_MS = 80;

let installed: InstantNavigation | null = null;

export function isInstantNavigationInstalled(): boolean {
  return installed !== null;
}

export function installInstantNavigation(deps: InstantNavDeps): InstantNavigation | null {
  if (installed) return installed;
  const nav = new InstantNavigation(deps);
  if (!nav.start()) return null;
  installed = nav;
  return nav;
}

/** For logout/login pages: never keep rendered student data around. */
export function purgeInstantNavData(): void {
  purgePersistedSnapshots();
}

function settleWithTimeout(value: unknown, ms: number): Promise<'settled' | 'timeout'> {
  if (!value || typeof (value as Promise<unknown>).then !== 'function') return Promise.resolve('settled');
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms);
    (value as Promise<unknown>).then(
      () => { clearTimeout(timer); resolve('settled'); },
      () => { clearTimeout(timer); resolve('settled'); },
    );
  });
}

export class InstantNavigation {
  private readonly ctx: RouteContext;
  private readonly fetcher: PageFetcher;
  private readonly cache: SnapshotCache;
  private current: InstantRoute | null = null;
  private currentDocKey = '';
  private token = 0;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  /** Navigation in progress or injector still loading: no prefetch. */
  private busy = false;
  /** The current view is an offline last-good copy: never snapshot it. */
  private offlineShown = false;

  constructor(private readonly deps: InstantNavDeps) {
    this.ctx = {
      origin: window.location.origin,
      schoolId: deps.schoolId,
      ownStudentId: deps.studentId,
    };
    // Every request goes through the shared serialized Lectio queue.
    this.fetcher = new PageFetcher(
      (input, init) => lectioFetch(input, { ...init, cacheTtlMs: 0 }),
      Date.now,
      () => document.cookie,
    );
    // Shared with the offline last-good copy (lib/offline-copy).
    this.cache = getSharedSnapshotCache();
  }

  start(): boolean {
    this.current = classifyInstantUrl(window.location.href, this.ctx);
    if (!this.current) return false; // not a page we know how to leave
    this.currentDocKey = window.location.pathname + window.location.search;
    try {
      history.replaceState({ ...(history.state ?? {}), blInstant: 1 }, '');
    } catch { /* ignore */ }
    document.addEventListener('click', this.onClick);
    window.addEventListener('popstate', this.onPopState);
    document.addEventListener('pointerover', this.onPointerOver, { passive: true });
    document.addEventListener('pointerout', this.onPointerOut, { passive: true });
    document.addEventListener('pointerdown', this.onPress, { passive: true, capture: true });
    document.addEventListener('focusin', this.onPress, { passive: true });
    window.addEventListener('pagehide', this.onPageHide);
    // Snapshot the initially loaded page once its redesign has settled.
    this.scheduleSnapshot(2500);
    return true;
  }

  // ── Event handlers ──────────────────────────────────────────────────

  private onClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.closest(`#${SNAPSHOT_ID}`)) return;
    if (!isInterceptableClick(event, {
      hrefAttr: anchor.getAttribute('href'),
      target: anchor.getAttribute('target'),
      hasDownload: anchor.hasAttribute('download'),
      hasOnclick: anchor.hasAttribute('onclick'),
      optedOut: Boolean(anchor.closest('[data-bl-no-instant]')),
    })) return;
    const route = classifyInstantUrl(anchor.href, this.ctx);
    if (!this.swappable(route)) return;
    event.preventDefault();
    void this.navigate(route!, 'push');
  };

  private onPopState = () => {
    // History entries pushed by the offline copy intercept are handled there.
    if ((history.state as { blOffline?: number } | null)?.blOffline) return;
    const key = window.location.pathname + window.location.search;
    if (key === this.currentDocKey) return; // hash-only change
    const route = classifyInstantUrl(window.location.href, this.ctx);
    if (this.swappable(route)) {
      void this.navigate(route!, 'pop');
    } else {
      // The URL already changed; load it for real.
      window.location.reload();
    }
  };

  private swappable(route: InstantRoute | null): boolean {
    if (!canSwap(this.current, route)) return false;
    try {
      return this.deps.isTargetAllowed?.(route!.page as InstantTargetPage) ?? true;
    } catch {
      return false;
    }
  }

  private intentRoute(event: Event): InstantRoute | null {
    const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute('download') || anchor.closest('[data-bl-no-instant]')) return null;
    if (!this.deps.isSafePrefetchUrl(anchor.href)) return null;
    const route = classifyInstantUrl(anchor.href, this.ctx);
    if (!this.swappable(route)) return null;
    if (route!.key === this.current?.key) return null;
    return route;
  }

  private prefetch(route: InstantRoute) {
    if (this.busy || document.hidden) return;
    this.fetcher.prefetch(route.key, route.href);
  }

  private onPointerOver = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const route = this.intentRoute(event);
    if (!route) return;
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.prefetch(route), HOVER_DELAY_MS);
  };

  private onPointerOut = () => {
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
  };

  private onPress = (event: Event) => {
    const route = this.intentRoute(event);
    if (route) this.prefetch(route);
  };

  private onPageHide = () => {
    this.captureSnapshot();
  };

  // ── Navigation ──────────────────────────────────────────────────────

  async navigate(route: InstantRoute, mode: 'push' | 'pop'): Promise<void> {
    if (!route.target) return;
    const page = route.page as InstantTargetPage;
    const token = ++this.token;
    const t0 = performance.now();
    this.busy = true;
    if (this.settleTimer) clearTimeout(this.settleTimer);

    const { promise, reused } = this.fetcher.get(route.key, route.href);
    const id = snapshotId(this.deps.studentId, route.pathname);
    let snapshot = this.cache.peek(id);
    if (!snapshot) {
      snapshot = await Promise.race([
        this.cache.get(id),
        new Promise<null>((r) => setTimeout(() => r(null), 40)),
      ]);
    }
    if (token !== this.token) return;

    let committed = false; // DOM/history already changed for this navigation
    let firstPaintMs = 0;
    const fail = async (reason: InstantNavMetric['reason'], status?: number, probeOutcome?: SessionProbeOutcome) => {
      if (token !== this.token) return;
      if (isUnavailableFetch({ networkError: reason === 'network', status: reason === 'http_error' ? status : null })) {
        const shown = await this.showLastGood(route, mode, committed, id);
        if (token !== this.token) return;
        if (shown) {
          this.hideProgress();
          this.deps.onMetric({
            page, outcome: 'fallback', reason: 'offline_copy', probeOutcome, mode,
            durationMs: performance.now() - t0, firstPaintMs: performance.now() - t0,
            snapshotHit: Boolean(snapshot), prefetchHit: reused,
          });
          return;
        }
      }
      this.hideProgress();
      this.deps.onMetric({
        page, outcome: 'fallback', reason, probeOutcome, mode,
        durationMs: performance.now() - t0, firstPaintMs,
        snapshotHit: Boolean(snapshot), prefetchHit: reused,
      });
      // Logged out: no offline copy; the real navigation shows Lectio's login.
      if (reason === 'login' || reason === 'logged_out' || reason === 'identity_changed') {
        this.cache.clear();
        this.fetcher.pausePrefetch();
      }
      if (committed || mode === 'pop') window.location.replace(route.href);
      else window.location.assign(route.href);
    };

    try {
      if (snapshot) {
        this.leaveCurrentPage();
        this.commitHistory(route.href, mode);
        this.showSnapshot(snapshot);
        committed = true;
        firstPaintMs = performance.now() - t0;
      } else {
        this.showProgress(token);
      }
    } catch {
      committed = true;
      return fail('swap_error');
    }

    let fetched: FetchedPage;
    try {
      fetched = await promise;
    } catch (err) {
      // lectioFetch already told a login bounce apart from being offline.
      return fail(isLectioLoggedOut(err) ? 'logged_out' : 'network', undefined, sessionProbeOutcome(err));
    }
    if (token !== this.token) return;

    const doc = /text\/html/i.test(fetched.contentType ?? '')
      ? new DOMParser().parseFromString(fetched.html, 'text/html')
      : null;
    const finalRoute = classifyInstantUrl(fetched.finalUrl, this.ctx);
    const sameRoute = Boolean(finalRoute && finalRoute.target && finalRoute.page === page);
    const problem = assessFetchedPage(fetched, doc, {
      sameRoute,
      expectedStudentId: this.deps.studentId,
    });
    if (problem || !doc || !finalRoute) return fail(problem ?? 'not_html', fetched.status);

    let durationMs = 0;
    let injected: unknown;
    try {
      if (!committed) {
        this.leaveCurrentPage();
        this.commitHistory(finalRoute.href, mode);
        committed = true;
      } else if (finalRoute.href !== route.href) {
        history.replaceState(history.state, '', finalRoute.href);
      }
      this.current = finalRoute;
      this.currentDocKey = window.location.pathname + window.location.search;
      this.offlineShown = false;

      const container = this.contentContainer();
      const wrapper = this.wrapper();
      if (!container || !wrapper) throw new Error('instant-nav: shell missing');
      const { title } = swapOriginalContent(wrapper, doc);
      // content.tsx's failsafe reloads instead of revealing this inert DOM.
      document.documentElement.dataset.blInstantSwapped = '1';
      wrapper.classList.remove('il-activity-rich-text');
      wrapper.hidden = false;
      (window as { __IL_CUSTOM_PAGE_TITLE__?: string | null }).__IL_CUSTOM_PAGE_TITLE__ = null;
      this.deps.afterSwap(wrapper);
      this.deps.updateTitle(title);
      if (mode === 'push') container.scrollTop = 0;
      window.dispatchEvent(new CustomEvent('betterlectio:navigated', { detail: { page } }));
      injected = this.deps.inject(page, this.deps.schoolId);
      this.hideProgress();
      durationMs = performance.now() - t0;
      if (!snapshot) firstPaintMs = durationMs;
      if (mode === 'pop') {
        const saved = (history.state as { blScroll?: number } | null)?.blScroll;
        if (typeof saved === 'number') requestAnimationFrame(() => { container.scrollTop = saved; });
      }
    } catch (err) {
      console.warn('[BetterLectio] Instant navigation swap failed, reloading:', err);
      committed = true;
      return fail('swap_error');
    }

    const settled = await settleWithTimeout(injected, SETTLE_TIMEOUT_MS);
    if (token !== this.token) return;
    this.removeSnapshot();
    this.busy = false;
    this.deps.onMetric({
      page,
      outcome: 'success',
      reason: settled === 'timeout' ? 'inject_timeout' : undefined,
      mode,
      durationMs,
      firstPaintMs,
      settledMs: performance.now() - t0,
      snapshotHit: Boolean(snapshot),
      prefetchHit: reused,
    });
    this.scheduleSnapshot(800);
  }

  /**
   * Lectio did not answer: show the last good copy (inert, with an age
   * banner) as if we had navigated, so history/back keep working.
   */
  private async showLastGood(route: InstantRoute, mode: 'push' | 'pop', committed: boolean, id: string): Promise<boolean> {
    if (!this.deps.showOfflineCopy) return false;
    let lastGood: PageSnapshot | null = null;
    try {
      lastGood = await this.cache.getLastGood(id);
    } catch {
      return false;
    }
    if (!lastGood || lastGood.kind === 'schedule') return false;
    try {
      if (!committed) {
        this.leaveCurrentPage();
        this.commitHistory(route.href, mode);
      } else {
        this.removeSnapshot();
      }
      this.current = route;
      this.currentDocKey = window.location.pathname + window.location.search;
      this.offlineShown = true;
      // Native DOM under the copy belongs to the previous page: any later
      // "show native" must reload.
      document.documentElement.dataset.blInstantSwapped = '1';
      const container = this.contentContainer();
      if (!container) return false;
      const reason: OfflineReason = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'unavailable';
      const shown = this.deps.showOfflineCopy({ snapshot: lastGood, reason, container, href: route.href });
      if (shown) this.busy = false;
      return shown;
    } catch {
      return false;
    }
  }

  private commitHistory(href: string, mode: 'push' | 'pop') {
    if (mode !== 'push') return;
    const container = this.contentContainer();
    try {
      history.replaceState({ ...(history.state ?? {}), blInstant: 1, blScroll: container?.scrollTop ?? 0 }, '');
    } catch { /* ignore */ }
    history.pushState({ blInstant: 1 }, '', href);
  }

  // ── Page lifecycle ──────────────────────────────────────────────────

  private contentContainer(): HTMLElement | null {
    return document.getElementById('il-lectio-content');
  }

  private wrapper(): HTMLElement | null {
    return document.getElementById('il-original-content');
  }

  /**
   * Snapshot (if useful) and fully tear down the current page: unmount every
   * Preact root inside the content region, drop injected containers, clear
   * page classes and module-level globals. Leaves only an empty-ish shell
   * with #il-original-content as the single child.
   */
  private leaveCurrentPage() {
    this.captureSnapshot();
    this.removeSnapshot();
    const container = this.contentContainer();
    const wrapper = this.wrapper();
    if (!container || !wrapper) throw new Error('instant-nav: shell missing');
    for (const root of findPreactRoots(container)) {
      try { this.deps.unmount(root); } catch { /* keep tearing down */ }
    }
    if (wrapper.parentElement !== container) container.appendChild(wrapper);
    for (const child of Array.from(container.children)) {
      if (child !== wrapper) child.remove();
    }
    // An offline last-good copy (lib/offline-copy) hid the live content.
    container.classList.remove('bl-offline-copy-active');
    this.offlineShown = false;
    clearPageClasses(document);
    try { this.deps.teardownGlobals(); } catch { /* ignore */ }
  }

  private scheduleSnapshot(delay: number) {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.busy = false;
      this.captureSnapshot();
    }, delay);
  }

  /** Save the rendered redesign of the current target page. */
  private captureSnapshot() {
    try {
      const route = this.current;
      if (!route?.target || this.offlineShown) return;
      const container = this.contentContainer();
      const wrapper = this.wrapper();
      if (!container || !wrapper || container.classList.contains(SNAPSHOT_ACTIVE_CLASS)) return;
      if (SNAPSHOT_EXCLUDED_IDS.some((excluded) => document.getElementById(excluded)?.parentElement === container)) return;
      const snapshot = captureRenderedSnapshot({
        container,
        wrapper,
        id: snapshotId(this.deps.studentId, route.pathname),
        studentId: this.deps.studentId,
        bodyClasses: Array.from(document.body.classList),
        title: document.title,
        now: Date.now(),
      });
      if (snapshot) this.cache.put(snapshot);
    } catch { /* snapshots are best-effort */ }
  }

  private showSnapshot(snapshot: PageSnapshot) {
    const container = this.contentContainer();
    const wrapper = this.wrapper();
    if (!container || !wrapper) throw new Error('instant-nav: shell missing');
    wrapper.hidden = true;
    const el = document.createElement('div');
    el.id = SNAPSHOT_ID;
    el.setAttribute('inert', '');
    el.setAttribute('aria-busy', 'true');
    el.dataset.blStale = 'true';
    const pill = document.createElement('div');
    pill.className = 'bl-instant-stale-pill';
    pill.setAttribute('role', 'status');
    pill.textContent = this.deps.updatingLabel;
    el.appendChild(pill);
    el.appendChild(buildInertSnapshot(snapshot.html, document));
    container.appendChild(el);
    container.classList.add(SNAPSHOT_ACTIVE_CLASS);
    for (const cls of snapshot.bodyClasses) document.body.classList.add(cls);
    if (snapshot.title) document.title = snapshot.title;
    container.scrollTop = 0;
  }

  private removeSnapshot() {
    const container = this.contentContainer();
    container?.classList.remove(SNAPSHOT_ACTIVE_CLASS);
    document.getElementById(SNAPSHOT_ID)?.remove();
  }

  private showProgress(token: number) {
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(() => {
      if (token !== this.token || document.getElementById(PROGRESS_ID)) return;
      const bar = document.createElement('div');
      bar.id = PROGRESS_ID;
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', this.deps.updatingLabel);
      document.body.appendChild(bar);
    }, 120);
  }

  private hideProgress() {
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = null;
    document.getElementById(PROGRESS_ID)?.remove();
  }
}
