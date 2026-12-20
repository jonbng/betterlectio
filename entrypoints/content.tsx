import { render } from "@/lib/i18n/render";
import { PageErrorBoundary } from "@/components/PageErrorBoundary";
import { getIsoWeek, parseLectioWeekParam } from "@/lib/iso-week";
import { toLocalISODate } from "@/lib/local-date";
import { toPathnameOnly } from "@/lib/telemetry-sanitize";
import type { ComponentChildren } from "preact";
import { AppSidebar } from "@/components/AppSidebar";
import { HorizontalNavbar } from "@/components/HorizontalNavbar";
import { AppOverlays } from "@/components/AppOverlays";
import { FindSkemaPage } from "@/components/FindSkemaPage";
import { ViewingScheduleHeader } from "@/components/ViewingScheduleHeader";
import { ProfilePage } from "@/components/ProfilePage";
import { ForsideGreeting } from "@/components/ForsideGreeting";
import { MembersPage, parseMembersFromDOM } from "@/components/MembersPage";
import { getGroupEditUrl, parseHoldGroupLinks } from "@/lib/group-admin";
import { LektierPage, parseLektierFromDOM } from "@/components/LektierPage";
import { OpgaverPage, parseOpgaverFromDOM, fetchAllOpgaver, type OpgaveEntry } from "@/components/OpgaverPage";
import { readOpgaverShowAll, writeOpgaverShowAll } from "@/lib/opgaver-show-all";
import { layoutDeadlines, readLessonSpans } from "@/lib/deadline-layout";
import { getCachedOpgaver, fetchAndCacheOpgaver } from "@/lib/opgaver-deadlines-cache";
import {
  OPEN_ABSENCE_EDIT_EVENT,
  SCHEDULE_ABSENCE_CHANGED_EVENT,
  clearAbsenceChips,
  decorateAbsenceBricks,
  fetchAndCacheScheduleAbsence,
  formatPct,
  getCachedScheduleAbsence,
  toFravaerRecord,
  type AbsenceChipLabels,
  type ScheduleAbsenceEntry,
} from "@/lib/schedule-absence";
import { parseBeskederFromDOM } from "@/lib/beskeder-parser";
import { BeskederApp } from "@/components/beskeder/BeskederApp";
import { clearLegacyComposeKeys } from "@/lib/beskeder-compose-nav";
import { continueNativeFlow, leaveNativeFlow } from "@/lib/beskeder-route";
import { beskederNativeDecision } from "@/lib/beskeder-native-state";
import { resolveFormAction } from "@/lib/beskeder-form";
import { readMessagesDomState, readPostbackMarker, shouldRedirectMessagesToNewest } from "@/lib/beskeder-navigation";
import {
  isThreadViewState,
  isComposeState,
  parseThreadFromDOM,
  parseComposeFromDOM,
} from "@/lib/beskeder-thread-parser";
import { FravaerPage } from "@/components/FravaerPage";
import { fetchCombinedFravaerData, resetFravaerFormCache } from "@/lib/fravaer-parse";
import { KaraktererPage, parseKaraktererFromDOM } from "@/components/KaraktererPage";
import { mountNativeSubnav, syncSchoolYearBanner } from "@/components/SchoolYearControls";
import { ModulregnskaberPage } from "@/components/ModulregnskaberPage";
import { LokalerPage } from "@/components/LokalerPage";
import { DokumenterPage } from "@/components/DokumenterPage";
import { parseDokumenterPage } from "@/lib/dokumenter-parser";
import { ProfilPage } from "@/components/ProfilPage";
import { MobileAppDrawer } from "@/components/MobileAppDrawer";
import { MobileAppInvitePopup } from "@/components/MobileAppInvitePopup";
import { parseProfilFromDOM } from "@/lib/profil-parser";
import { enhanceProeveholdPage } from "@/lib/proevehold-enhance";
import { parseForsideOpgaver } from "@/components/ForsideOpgaverCard";
import { ForsideDashboard, parseAktuelInfo, parseLektier, parseBeskeder, parseGenericIslands } from "@/components/ForsideDashboard";
import { ForsideSchedulePanel, fetchScheduleWeek, FORSIDE_COMPACT_QUERY } from "@/components/ForsideScheduleCard";
import { ElevAfleveringPage, parseElevAfleveringDocument } from "@/components/ElevAfleveringPage";
import {
  ELEVAFLEVERING_PAGE,
  consumePostbackAnswer,
  isElevAfleveringUrl,
  shouldInjectElevAflevering,
  startMarkedNativeFlow,
  watchPostbackAnswer,
  withoutOpenInLectioMarker,
} from "@/lib/elevaflevering-route";
import { countLessonsByDay, recordSchoolDays } from "@/lib/tonight/school-days";
import { Toaster } from "@/components/ui/sonner";
import { maybeShowNotificationPrompt, reportLectioPage, startNotificationDriver } from "@/lib/notifications/tab-driver";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { initPreloading, isSafePrefetchUrl } from "@/lib/preload";
import { getLectioQueue, installLectioFetchBridge } from "@/lib/lectio-fetch";
import { installInstantNavigation, isInstantNavigationInstalled, purgeInstantNavData, type InstantNavMetric } from "@/lib/instant-nav/controller";
import {
  installOfflineIntercept,
  purgeOfflineCopies,
  recordScheduleWeek,
  showOfflineCopyForErrorPage,
  startRenderedRecorder,
  type OfflineCopyContext,
} from "@/lib/offline-copy";
import { offlineKillKey, type OfflinePage } from "@/lib/offline-copy/policy";
import { mountOfflineCopyIn } from "@/lib/offline-copy/view";
import { classifyInstantUrl, type InstantTargetPage } from "@/lib/instant-nav/routes";
import {
  updateProfileCache,
  updateLoginState,
  getCachedProfile,
  getCachedProfileForSchool,
  extractViewedEntity,
  isViewingOwnPage,
  getViewedEntityId,
  getLoggedInUserId,
} from "@/lib/profile-cache";
import { maybeSyncCalendarFeed } from "@/lib/calendar-feed";
import { updatePageTitle, observeTitleChanges } from "@/lib/page-titles";
import { getSettings } from "@/lib/settings-storage";
import { parseLectioNavigation, type LectioNavigationSnapshot } from "@/lib/lectio-navigation";
import { getLocale } from "@/lib/i18n";
import { applyThemeForSchool, getThemePreferenceForSchool } from "@/lib/theme-storage";
import { loadTeacherNames, replaceTeacherInitialsInDOM, shortenTeacherDisplayName } from "@/lib/teacher-cache";
import { scanDOMForHolds, replaceHoldCodesInDOM, getHoldHue, getHoldDisplayName, getFullHoldDisplayName, learnHoldSubjectNames } from "@/lib/hold-mapping";
import { parseBrickParts, renderEnhancedBrick } from "@/lib/schedule-brick";
import { applyDayNotesMode, enhanceDayNotes, isDayNotesMode, type DayNotesMode } from "@/lib/schedule-day-notes";
import { hydrateHoldMappingsFromSupabase, seedKnownHoldMappingsToSupabase } from "@/lib/hold-mapping-sync";
import {
  hydrateSettingsFromSupabase,
  hydrateSchoolThemesFromSupabase,
  installSettingsHydrationLifecycle,
} from "@/lib/settings-sync";
import { initBrickTooltips } from "@/lib/brick-tooltip";
import { FeedbackWidget } from "@/components/FeedbackWidget";
import { AnnouncementHost } from "@/components/AnnouncementHost";
import { ProductPromptsHost } from "@/components/ProductPromptsHost";
import {
  ExtensionHealthAnnouncement,
  ExtensionHealthProvider,
} from "@/components/ExtensionHealth";
import { ScheduleToolbar, parseScheduleToolbar } from "@/components/ScheduleToolbar";
import { getSchoolYearFromClassName } from "@/lib/class-name";
import { capture, captureAnonymousEvent, captureException, captureFeatureUsedOncePerSession, captureLoadCompleted, captureOncePerSession, captureOncePerSessionByKey, captureOncePerSessionWindow, identifyIfNeeded, getDistinctId, getPageSlug, syncOptOutToExtensionStorage, isAnalyticsDisabled } from "@/lib/posthog";
import { consumeLifecycleEvents } from "@/lib/posthog-lifecycle";
import { installLectioErrorDetector } from "@/lib/lectio-error-popup";
import { describeLectioHttpError, isReportableLectioHttpStatus } from "@/lib/lectio-http-error";
import { pushUrlToHistory, getRecentUrls } from "@/lib/url-history";
import { isExtensionContextInvalidatedError, isNonActionableSupabaseError } from "@/lib/supabase-error-noise";
import { safeGetManifest, safeRuntimeUrl } from "@/lib/safe-runtime";
import { isBypassActive, disableBypass, getBypassRemainingMs } from "@/lib/bypass-redesigns";
import { mountBypassSurvey, takePendingSurvey } from "@/lib/bypass-survey";
import { ALL_PAGES_KEY, LAYOUT_KEY, getRemoteLenient, getRemoteOverride, isRemoteNative, refreshRemoteConfigMirror, resolveLayoutOverride } from "@/lib/remote-config";
import { checkBeskeder, checkBeskederThread, checkDokumenter, checkForside, checkFravaer, checkKarakterer, checkLektier, checkMembers, checkOpgaver, checkProfil, checkSchedule, isPageHealthError } from "@/lib/page-health";
import { parseScheduleWeekFor } from "@/lib/schedule-week-parse";
import { hasShowAnywayOverride, offersShowAnyway, reportPageFallback, setShowAnywayOverride, showNativeFallbackPill, type FallbackSource } from "@/lib/native-fallback";
import { assertParsedPage, clearParsedPages, parserGuardScope, takeParsedPage, viewedElevIdFromSearch, type GuardOptions } from "@/lib/parser-health";
import { reportParserRun } from "@/lib/parser-telemetry";
import { ParseRunTracker, fravaerSiblingDegraded, reportScheduleRun, scheduleOwnerFor } from "@/lib/parse-run";
import { watchCKEditorDarkMode } from "@/lib/ckeditor-dark";
import { markAdaptiveActivityText } from "@/lib/activity-detail";
import { t as tLocale } from "@/lib/i18n/t";
import { ensureActiveLocaleLoaded } from "@/lib/i18n/state";
import { toast } from "sonner";
import { applyExtendedHourMarks } from "@/lib/schedule-hour-marks";
import { calibrateTimeScale } from "@/lib/schedule-grid-overlays";
import { applyHiddenHolds, getHiddenHoldMatcher, tagBrickHolds } from "@/lib/schedule-hidden-holds";
import { installScheduleExtras, refreshScheduleExtras, teardownScheduleExtras } from "@/lib/schedule-extras";
import { extractDaySpans, recordDaySpans } from "@/lib/day-spans";
import { readNotifySnapshot } from "@/lib/tonight/storage";
import {
  clearLogoutIntent,
  getLastAuthenticatedActivity,
  getLastLogoutIntent,
  markLogoutIntent,
  recordAuthenticatedActivity,
} from "@/lib/logout-tracking";
import "@/styles/globals.css";

// Exam bricks (s2bgboxeksamen) always keep a warm yellow hue (matching Lectio's
// native #fbe570), regardless of the subject-colors setting or cancelled/changed
// states. Feeds the existing --brick-hue OKLCH brick styling.
const EXAM_BRICK_HUE = 95;

export default defineContentScript({
  matches: ["*://*.lectio.dk/*"],
  async main() {
    // Non-default UI dictionaries are fetched from the extension package
    // (lib/i18n/dictionaries). Start now; awaited before the first render.
    const localeReady = ensureActiveLocaleLoaded();

    // MAIN-world scripts (session-renew) reach the serialized Lectio request
    // queue through this bridge.
    installLectioFetchBridge();

    // Capture website-login intent ASAP — Lectio redirects often strip ?bl_login=.
    // Await so early bounces below cannot race past persistPending.
    try {
      const { captureWebsiteLoginFromUrl } = await import("@/lib/website-login");
      await captureWebsiteLoginFromUrl();
    } catch {
      // Non-critical.
    }

    // Listen for messages from background script (e.g., extension icon click)
    browser.runtime.onMessage.addListener((message) => {
      if (message.action === "openSettings") {
        window.dispatchEvent(new CustomEvent("betterlectio:openSettings"));
      }
    });

    // Referral attribution toast handoff. Background can't reliably push
    // to all Lectio tabs without `tabs` / lectio.dk host_permissions, so
    // it parks the payload in extension storage instead. We pick it up
    // via storage.onChanged, show the toast, and clear the key. The `ts`
    // gate prevents duplicate firings if multiple tabs see the change.
    let lastReferralToastTs = 0;
    const handleReferralToast = (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const payload = raw as {
        ts?: number;
        referrerName?: string | null;
        studentId?: string;
      };
      if (!payload.ts || payload.ts === lastReferralToastTs) return;
      lastReferralToastTs = payload.ts;
      const profile = getCachedProfile();
      // Skip if the toast is for someone other than the currently
      // identified student on this page.
      if (payload.studentId && profile?.studentId && payload.studentId !== profile.studentId) {
        return;
      }
      const name = payload.referrerName;
      toast.success(
        name
          ? `Tak, du blev inviteret af ${name}!`
          : "Tak, din invitation er registreret!",
        { duration: 8000 },
      );
      // Clear the key so it doesn't re-fire on the next page load. The
      // first tab to win the race clears it; other tabs already updated
      // their `lastReferralToastTs` from the same change event.
      browser.storage.local.remove("bl-referral-toast-pending").catch(() => {});
    };
    browser.storage.local
      .get("bl-referral-toast-pending")
      .then((r) => handleReferralToast(r["bl-referral-toast-pending"]))
      .catch(() => {});
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const change = changes["bl-referral-toast-pending"];
      if (!change || !change.newValue) return;
      handleReferralToast(change.newValue);
    });

    await localeReady;

    // Wait for DOM to be ready
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initLayout);
    } else {
      initLayout();
    }
  },
});

function replaceFavicon() {
  const faviconUrl = safeRuntimeUrl("/assets/favicon.ico");
  if (!faviconUrl) return;

  // Remove existing favicons
  document
    .querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]')
    .forEach((el) => {
      el.remove();
    });

  // Add our favicon
  const favicon = document.createElement("link");
  favicon.rel = "icon";
  favicon.type = "image/x-icon";
  favicon.href = faviconUrl;
  document.head.appendChild(favicon);
}

function trackFeatureUsed(feature: string, properties?: Record<string, unknown>) {
  const profile = getCachedProfile();
  if (!profile?.studentId) return;

  captureFeatureUsedOncePerSession(feature, getDistinctId(profile.studentId), properties);
}

const LECTIO_SESSION_LOST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const LOGOUT_INTENT_GRACE_MS = 10 * 60 * 1000;

function trackPotentialLectioSessionLoss(
  detectionSource: 'login_aspx',
): void {
  const lastActivity = getLastAuthenticatedActivity();
  if (!lastActivity?.studentId) return;

  const ageMs = Date.now() - lastActivity.timestamp;
  if (ageMs < 0 || ageMs > LECTIO_SESSION_LOST_MAX_AGE_MS) return;

  const lastLogoutIntent = getLastLogoutIntent();
  const hasRecentLogoutIntent =
    !!lastLogoutIntent &&
    Date.now() - lastLogoutIntent.timestamp <= LOGOUT_INTENT_GRACE_MS &&
    (!lastLogoutIntent.schoolId || lastLogoutIntent.schoolId === lastActivity.schoolId);

  if (hasRecentLogoutIntent) {
    clearLogoutIntent();
    return;
  }

  captureOncePerSessionByKey(
    `lectio-session-lost:${lastActivity.schoolId ?? 'unknown'}:${lastActivity.timestamp}`,
    'lectio session lost',
    getDistinctId(lastActivity.studentId),
    {
      school_id: lastActivity.schoolId,
      detection_source: detectionSource,
      previous_path: lastActivity.path,
      minutes_since_last_authenticated: Math.round(ageMs / 60000),
    },
  );
}

function installLogoutIntentTracking(): void {
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const anchor = target.closest('a[href*="logout.aspx"]');
      if (!(anchor instanceof HTMLAnchorElement)) return;

      const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1] ?? null;
      markLogoutIntent(schoolId);
      // Never keep saved copies of grades/absence past an explicit logout.
      purgeOfflineCopies();
    },
    { capture: true },
  );
}

function injectFont() {
  const preconnect1 = document.createElement("link");
  preconnect1.rel = "preconnect";
  preconnect1.href = "https://fonts.googleapis.com";

  const preconnect2 = document.createElement("link");
  preconnect2.rel = "preconnect";
  preconnect2.href = "https://fonts.gstatic.com";
  preconnect2.crossOrigin = "anonymous";

  const font = document.createElement("link");
  font.rel = "stylesheet";
  font.href =
    "https://fonts.googleapis.com/css2?family=Geist:wght@100..900&display=swap";

  document.head.append(preconnect1, preconnect2, font);
}

function DashboardExtras() {
  const profile = getCachedProfile();
  return (
    <>
      <AppOverlays />
      <MobileAppDrawer />
      <MobileAppInvitePopup />
      <AnnouncementHost />
      <ProductPromptsHost />
      <ExtensionHealthProvider>
        <FeedbackWidget
          schoolId={profile?.schoolId}
          studentId={profile?.studentId}
          browserInfo={getBrowserInfo()}
          lectioVersion={getLectioVersion()}
        />
        <ExtensionHealthAnnouncement />
      </ExtensionHealthProvider>
      <Toaster
        position="bottom-right"
        offset={{ bottom: 80, right: 20 }}
        mobileOffset={{ bottom: 80, right: 20 }}
      />
    </>
  );
}

function DashboardLayout({
  navigation,
  layout,
}: {
  navigation: LectioNavigationSnapshot;
  layout: 'sidebar' | 'horizontal';
}) {
  if (layout === 'horizontal') {
    return (
      <div className="il-horizontal-layout flex h-screen w-full min-w-0 flex-col bg-background">
        <HorizontalNavbar snapshot={navigation} />
        <main id="il-lectio-content" className="!h-auto !min-h-0" />
        <DashboardExtras />
      </div>
    );
  }

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <div id="il-lectio-content" />
      </SidebarInset>
      <DashboardExtras />
    </SidebarProvider>
  );
}

function applyDarkMode(enabled: boolean) {
  document.documentElement.classList.toggle("dark", enabled);
}

function getBrowserInfo(): string {
  const ua = navigator.userAgent;
  if (ua.includes("Firefox")) {
    const match = ua.match(/Firefox\/(\d+)/);
    return `Firefox ${match?.[1] ?? ""}`.trim();
  }
  if (ua.includes("Edg/")) {
    const match = ua.match(/Edg\/(\d+)/);
    return `Edge ${match?.[1] ?? ""}`.trim();
  }
  if (ua.includes("Chrome")) {
    const match = ua.match(/Chrome\/(\d+)/);
    return `Chrome ${match?.[1] ?? ""}`.trim();
  }
  if (ua.includes("Safari")) {
    const match = ua.match(/Version\/(\d+)/);
    return `Safari ${match?.[1] ?? ""}`.trim();
  }
  return "Ukendt browser";
}

function getLectioVersion(): string {
  return (
    (document.getElementById("s_m_VersionInfoLink") ??
      document.getElementById("m_VersionInfoLink"))
      ?.textContent?.replace(/^\s*Lectio\s+version\s*/i, "")
      ?.trim() || "Ukendt Lectio-version"
  );
}

let activityModalInterceptorInstalled = false;
let masonryResizeObserver: ResizeObserver | null = null;
let masonryRelayoutHandler: (() => void) | null = null;
let timeIndicatorIntervalId: number | null = null;

function isActivityDetailUrl(url: URL): boolean {
  return /\/lectio\/\d+\/aktivitet\/aktivitetforside2\.aspx$/i.test(url.pathname);
}

/** Check if a URL points to privat_aftale.aspx (create or edit) */
function isPrivatAftaleUrl(url: URL): boolean {
  return /\/lectio\/\d+\/privat_aftale\.aspx$/i.test(url.pathname);
}

/**
 * Build an aktivitetforside2.aspx URL for the current Lectio school and the
 * given absid. Returns null if the current pathname doesn't belong to a Lectio
 * school (so we can't build a safe URL).
 */
function buildActivityUrlFromAbsid(absid: string): string | null {
  const schoolMatch = window.location.pathname.match(/\/lectio\/(\d+)\//);
  if (!schoolMatch) return null;
  const prevurl = encodeURIComponent(window.location.pathname.replace(/^\/lectio\/\d+\//, '') + window.location.search);
  return `${window.location.origin}/lectio/${schoolMatch[1]}/aktivitet/aktivitetforside2.aspx?absid=${absid}${prevurl ? `&prevurl=${prevurl}` : ''}`;
}

/**
 * Extract an absid from a schedule brick's `data-brikid` attribute.
 * Lectio encodes the identifier as `ABS<numeric-id>` for activity bricks.
 */
function getAbsidFromBrick(brick: Element): string | null {
  const brikId = brick.getAttribute('data-brikid') || '';
  const match = brikId.match(/^ABS(\d+)$/);
  return match ? match[1] : null;
}

function installActivityModalClickInterceptor() {
  if (activityModalInterceptorInstalled) return;
  activityModalInterceptorInstalled = true;

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (target.closest("[data-no-activity-modal]")) return;
      if (window.location.pathname.toLowerCase().includes("/aktivitet/aktivitetforside2.aspx")) {
        return;
      }

      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = target.closest<HTMLAnchorElement>("a[href]");

      // Primary path: the click is on an anchor with a real href. This catches
      // 1-week schedule bricks, forside bricks, and the inline links we inject.
      if (anchor) {
        if (anchor.target && anchor.target !== "_self") return;
        if (anchor.hasAttribute("download")) return;

        const href = anchor.getAttribute("href");
        if (href && !href.startsWith("#") && !href.startsWith("javascript:")) {
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(href, window.location.origin);
          } catch {
            return;
          }

          // Intercept private appointment links (create from context menu + edit from bricks)
          if (isPrivatAftaleUrl(parsedUrl)) {
            event.preventDefault();
            event.stopPropagation();
            window.dispatchEvent(
              new CustomEvent("betterlectio:openPrivatAftale", {
                detail: { url: parsedUrl.href },
              }),
            );
            return;
          }

          if (isActivityDetailUrl(parsedUrl)) {
            event.preventDefault();
            event.stopPropagation();
            window.dispatchEvent(
              new CustomEvent("betterlectio:openActivityModal", {
                detail: { url: parsedUrl.href },
              }),
            );
            return;
          }
        }
      }

      // Fallback path: the 4-week / 16-week schedule grid renders its bricks
      // as `<a class="skemaweekSkemabrik">` elements that rely on a jQuery
      // delegated click handler + `__doPostBack` instead of a real href (so
      // the anchor branch above skips them). Reconstruct the activity URL
      // from `data-brikid` ("ABS<absid>") so clicks still open the sidebar.
      const brick = target.closest<HTMLElement>(
        ".skemaweekSkemabrik[data-brikid], .s2skemabrik[data-brikid]",
      );
      if (!brick) return;
      // Skip shadow/ambient bricks (placeholders) and non-activity bricks (e.g. PRH)
      if (brick.classList.contains("s2ambient")) return;

      const absid = getAbsidFromBrick(brick);
      if (!absid) return;

      const activityUrl = buildActivityUrlFromAbsid(absid);
      if (!activityUrl) return;

      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(
        new CustomEvent("betterlectio:openActivityModal", {
          detail: { url: activityUrl },
        }),
      );
    },
    true,
  );
}

function injectBypassReenableButton(): void {
  if (document.getElementById('il-bypass-reenable')) return;

  const mount = () => {
    if (document.getElementById('il-bypass-reenable')) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', mount, { once: true });
      return;
    }

    const wrap = document.createElement('div');
    wrap.id = 'il-bypass-reenable';
    wrap.setAttribute('style', [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:2147483647',
      'font-family:Geist,Inter,system-ui,sans-serif',
      'font-size:13px',
      'line-height:1.4',
      'color:#fff',
    ].join(';'));

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('style', [
      'all:unset',
      'box-sizing:border-box',
      'display:inline-flex',
      'align-items:center',
      'gap:8px',
      'padding:10px 14px',
      'border-radius:10px',
      'background:oklch(0.54 0.2 265)',
      'color:#fff',
      'font-weight:500',
      'cursor:pointer',
      'box-shadow:0 8px 24px oklch(0 0 0 / 0.25)',
      'transition:transform 120ms ease, box-shadow 120ms ease',
    ].join(';'));

    const label = document.createElement('span');
    label.textContent = tLocale('sidebar.bypassReenableLabel');
    btn.appendChild(label);
    wrap.appendChild(btn);

    const checkExpiry = () => {
      if (getBypassRemainingMs() <= 0) {
        wrap.remove();
        if (timer) clearInterval(timer);
      }
    };

    btn.addEventListener('mouseenter', () => {
      btn.style.transform = 'translateY(-1px)';
      btn.style.boxShadow = '0 10px 28px oklch(0 0 0 / 0.3)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.transform = '';
      btn.style.boxShadow = '0 8px 24px oklch(0 0 0 / 0.25)';
    });
    btn.addEventListener('click', () => {
      disableBypass();
      window.location.reload();
    });
    btn.title = tLocale('sidebar.bypassReenableTitle');

    checkExpiry();
    const timer = window.setInterval(checkExpiry, 1000);
    document.body.appendChild(wrap);
  };

  mount();
}

/**
 * One-tap "Hvorfor skiftede du til Lectio?" after a schedule bypass. Shown on
 * the native page that follows the bypass reload; see lib/bypass-survey.ts.
 */
function maybeShowBypassSurvey(): void {
  try {
    if (isAnalyticsDisabled()) return;
    const page = takePendingSurvey();
    if (!page) return;
    const show = () => {
      mountBypassSurvey(
        document,
        {
          title: tLocale("sidebar.bypassSurvey.title"),
          subtitle: tLocale("sidebar.bypassSurvey.subtitle"),
          options: {
            missing_info: tLocale("sidebar.bypassSurvey.missingInfo"),
            hard_to_read: tLocale("sidebar.bypassSurvey.hardToRead"),
            broken: tLocale("sidebar.bypassSurvey.broken"),
            habit: tLocale("sidebar.bypassSurvey.habit"),
            other: tLocale("sidebar.bypassSurvey.other"),
          },
          otherPlaceholder: tLocale("sidebar.bypassSurvey.otherPlaceholder"),
          send: tLocale("sidebar.bypassSurvey.send"),
          close: tLocale("sidebar.bypassSurvey.close"),
          thanks: tLocale("sidebar.bypassSurvey.thanks"),
        },
        (answer) => {
          captureAnonymousEvent("schedule_bypass_reason", {
            page,
            reason: answer.reason,
            ...(answer.freeText ? { free_text: answer.freeText } : {}),
          });
        },
      );
    };
    // Let the native page settle first so the prompt is not the first thing.
    const delayed = () => window.setTimeout(show, 1200);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", delayed, { once: true });
    } else {
      delayed();
    }
  } catch {
    // Never let the prompt affect the native page
  }
}

// ── Blank-page failsafe ──────────────────────────────────────────────────
// hide-flash keeps <html> invisible until `il-ready`. If anything in the
// layout pipeline throws (or never finishes), the student would see a blank
// page. These helpers make every failure fall back to native Lectio instead.

const REVEAL_TIMEOUT_MS = 2500;
let failsafeOriginalNodes: Node[] | null = null;
let failsafeTriggered = false;

function reportFailsafe(stage: string, error: unknown, extra?: Record<string, unknown>) {
  try {
    captureException(error instanceof Error ? error : new Error(String(error)), undefined, {
      source: 'blank-page-failsafe',
      failsafe_stage: stage,
      ...extra,
    });
  } catch { /* never let reporting break the fallback */ }
}

/**
 * Tear down the BetterLectio shell and put the native Lectio DOM back in
 * <body>, then reveal the page. Used when the core layout fails.
 */
function revealNativeLectio(stage: string, error: unknown) {
  if (failsafeTriggered) return;
  failsafeTriggered = true;
  console.warn('[BetterLectio] Layout failed, showing native Lectio:', stage, error);
  reportFailsafe(stage, error);
  try {
    const root = document.getElementById('il-root');
    const wrapper = document.getElementById('il-original-content');
    const nodes = wrapper
      ? Array.from(wrapper.childNodes)
      : failsafeOriginalNodes ?? [];
    // Move native nodes back first: unmounting the Preact shell would
    // otherwise remove them together with #il-lectio-content.
    for (const node of nodes) {
      if (node.parentNode !== document.body) document.body.appendChild(node);
    }
    if (root) {
      try { render(null, root); } catch { /* ignore */ }
      root.remove();
    }
    for (const cls of Array.from(document.body.classList)) {
      if (cls.startsWith('il-')) document.body.classList.remove(cls);
    }
    document.documentElement.classList.remove('dark');
  } catch (restoreError) {
    console.warn('[BetterLectio] Failed to restore native Lectio:', restoreError);
  } finally {
    document.documentElement.classList.add('il-ready', 'il-failsafe');
  }
}

/**
 * Reveal native Lectio if the layout has not become ready within
 * REVEAL_TIMEOUT_MS of visible time. Background tabs and prerendered pages
 * don't run rAF, so the clock only runs while the document is visible.
 */
function armRevealFailsafe() {
  const html = document.documentElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isPaused = () => document.hidden || !!(document as any).prerendering;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    document.removeEventListener('visibilitychange', arm);
    document.removeEventListener('prerenderingchange', arm);
  };
  const check = () => {
    if (html.classList.contains('il-ready') || failsafeTriggered) return cleanup();
    if (isPaused()) return;
    cleanup();
    revealNativeLectio('timeout', new Error('BetterLectio layout not ready before reveal timeout'));
  };
  function arm() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (html.classList.contains('il-ready') || failsafeTriggered) return cleanup();
    if (!isPaused()) timer = setTimeout(check, REVEAL_TIMEOUT_MS);
  }
  document.addEventListener('visibilitychange', arm);
  document.addEventListener('prerenderingchange', arm);
  arm();
}

/**
 * Background shell features that generate their own Lectio traffic
 * (notifications, calendar sync) can be stopped by an exact remote rule.
 * Unlike page keys, the `*` wildcard does not cover them: they are not
 * redesigned pages.
 */
function isRemoteFeatureOff(key: string): boolean {
  const override = getRemoteOverride(key);
  return override.mode === 'native' && override.matchedKey !== ALL_PAGES_KEY;
}

/**
 * Run a non-critical enhancement step; report and continue on failure.
 * `remoteKeys` lets the remote kill switch disable it (the step name is
 * always a key too, e.g. "initPreloading").
 */
function safeStep(name: string, fn: () => unknown, remoteKeys: string[] = []) {
  for (const key of [name, ...remoteKeys]) {
    if (key !== ALL_PAGES_KEY && isRemoteNative(key)) {
      console.info(`[BetterLectio] ${name} disabled remotely (${key})`);
      return;
    }
  }
  try {
    const result = fn();
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch((err) => reportFailsafe(`step:${name}`, err));
    }
  } catch (err) {
    console.warn(`[BetterLectio] ${name} failed:`, err);
    reportFailsafe(`step:${name}`, err);
  }
}

/** Body classes injectors add besides the generic `il-*-page-active`. */
const PAGE_BODY_CLASSES = ['il-findskema', 'il-forside', 'bl-beskeder-compose-active'];

/**
 * Remove an injected redesign (its container + page-active body classes)
 * so the native Lectio page underneath becomes visible again.
 */
function restoreNativePage(addedNodes: Element[]) {
  // After an instant-navigation swap the native DOM is inert (Lectio's page
  // scripts never ran for it), so "show native Lectio" means a real reload.
  if (document.documentElement.dataset.blInstantSwapped === '1') {
    window.location.reload();
    return;
  }
  for (const el of addedNodes) {
    try { render(null, el); } catch { /* ignore */ }
    el.remove();
  }
  for (const cls of Array.from(document.body.classList)) {
    if (/^il-.+-page-active$/.test(cls) || PAGE_BODY_CLASSES.includes(cls)) {
      document.body.classList.remove(cls);
    }
  }
  // Native islands the forside dashboard hid while taking over their rendering.
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-il-hidden-by-redesign]'))) {
    el.style.display = '';
    el.removeAttribute('data-il-hidden-by-redesign');
  }
}

/**
 * Restore callbacks for pages injected on the current page view (remote
 * live-apply). An instant-navigation swap starts a new page view: it clears
 * both collections and bumps `injectGeneration` (see teardownPageGlobals).
 */
const injectedPages = new Map<string, () => void>();
const nativePages = new Set<string>();
let injectGeneration = 0;

/**
 * Show native Lectio for `page`: tear down whatever was injected, show the
 * pill and send one `page_fallback` event. After an instant-navigation swap
 * the native DOM is inert, so the restore becomes a real reload — the same
 * health-check/fallback path then runs as a full page load.
 */
function fallBackToNative(
  page: string,
  source: FallbackSource,
  reason: string,
  message?: string | null,
  ruleId?: string | null,
) {
  if (nativePages.has(page)) return;
  nativePages.add(page);
  const restore = injectedPages.get(page);
  injectedPages.delete(page);
  // A failed health check may be our mistake: let the student override it
  // for this tab (session-scoped). Remote kills, crashes and pages with
  // nothing to render (offersShowAnyway) get no button.
  const showAnyway = offersShowAnyway(source, reason)
    ? () => {
        setShowAnywayOverride(page);
        // GET the same page (never re-submit a postback).
        window.location.assign(window.location.href);
      }
    : undefined;
  showNativeFallbackPill(message, { onShowAnyway: showAnyway });
  reportPageFallback(page, source, reason, { ruleId });
  if (restore) restore();
  else if (document.documentElement.dataset.blInstantSwapped === '1') restoreNativePage([]);
}

/** A remote `native` rule matched `page`: skip/undo the redesign and report it. */
function fallBackRemotely(page: string, override: { matchedKey: string | null; message: string | null; ruleId: string | null }) {
  if (nativePages.has(page)) return;
  const { source, reason } = parseRuns.remote(page, override.matchedKey);
  fallBackToNative(page, source, reason, override.message, override.ruleId);
}

/**
 * Health-check → outcome bookkeeping for parser_run, including the remote
 * `lenient` rules and the session "Vis BetterLectio alligevel" override
 * (lib/parse-run.ts). Reset on every new page view.
 */
const parseRuns = new ParseRunTracker({
  assert: assertParsedPage,
  takeRows: (page) => takeParsedPage(page)?.rows,
  lenient: getRemoteLenient,
  showAnyway: hasShowAnywayOverride,
  report: reportParserRun,
  log: (message) => console.info(message),
});

/** One parser_run for page `skema` from a SkemaNy document (see reportScheduleRun). */
function measureSchedule(doc: Document, owner: NonNullable<ReturnType<typeof scheduleOwnerFor>>, layout: string) {
  return reportScheduleRun(doc, owner, layout, { parse: parseScheduleWeekFor, check: checkSchedule, report: reportParserRun });
}

/** Resolves when the main thread is idle (at most ~2 s later). */
function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 2000 });
    else setTimeout(resolve, 200);
  });
}

/** Injectors call this instead of `assertParsedPage` (see ParseRunTracker.check). */
function checkParsedPage(
  page: string,
  result: Parameters<typeof assertParsedPage>[1],
  rows: number,
  guard?: GuardOptions,
  layout?: string,
): void {
  parseRuns.check(page, result, rows, guard, layout);
}

/**
 * Run a page injector.
 * - Remote config says `native` → skip it entirely, Lectio's page stays.
 * - The injector throws `PageHealthError` (parsed data failed its contract)
 *   or any other error, sync or async → restore the native page.
 */
function safeInject(page: string, fn: () => unknown): Promise<unknown> | void {
  const generation = injectGeneration;
  const override = getRemoteOverride(page);
  if (override.mode === 'native') {
    console.info(`[BetterLectio] ${page} set to native remotely (${override.matchedKey})`);
    fallBackRemotely(page, override);
    return;
  }

  const container = document.getElementById('il-lectio-content');
  const before = new Set(container ? Array.from(container.children) : []);
  const restore = () => {
    const added = container
      ? Array.from(container.children).filter((el) => !before.has(el) && el.id !== 'il-original-content')
      : [];
    restoreNativePage(added);
  };
  injectedPages.set(page, restore);

  const fail = (err: unknown) => {
    // Instant navigation already swapped this page away: its restore
    // callback is gone and a fallback would hit the wrong page.
    if (generation !== injectGeneration) {
      if (!isPageHealthError(err)) reportFailsafe(`inject:${page}`, err, { page_component: page });
      return;
    }
    if (isPageHealthError(err)) {
      console.warn(`[BetterLectio] ${page} parser health check failed (${err.reason}), showing native page`);
    } else {
      console.warn(`[BetterLectio] ${page} redesign failed, showing native page:`, err);
      reportFailsafe(`inject:${page}`, err, { page_component: page });
    }
    const { source, reason } = parseRuns.failed(page, err);
    fallBackToNative(page, source, reason);
  };
  // Rendered without throwing: one parser_run (ok runs are sampled).
  const succeed = () => {
    if (generation !== injectGeneration) return;
    parseRuns.succeeded(page);
  };
  try {
    const result = fn();
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      return (result as Promise<unknown>).then(succeed, fail);
    }
    succeed();
  } catch (err) {
    fail(err);
  }
}

/**
 * Was-non-empty guard options for a page layout. The scope (school +
 * student) only keys local storage; it is never sent anywhere.
 */
function parserGuard(key: string, schoolId: string): GuardOptions | undefined {
  try {
    // Scoped by the *viewed* student too (elevid), see parserGuardScope.
    const scope = parserGuardScope({
      schoolId,
      viewerId: getCachedProfile()?.studentId,
      viewedElevId: viewedElevIdFromSearch(window.location.search),
    });
    return { key, scope, storage: localStorage, root: document };
  } catch {
    return undefined;
  }
}

/**
 * Pull a fresh remote config (background throttles to one fetch per 10 min)
 * and apply newly-native pages to this page view right away.
 */
function revalidateRemoteConfig() {
  void refreshRemoteConfigMirror().then((config) => {
    if (!config) return;
    for (const page of Array.from(injectedPages.keys())) {
      const override = getRemoteOverride(page);
      if (override.mode === 'native') fallBackRemotely(page, override);
    }
  }).catch(() => {});
}

/** Render a redesigned page inside an error boundary with a native fallback. */
function renderPage(page: string, vnode: ComponentChildren, container: Element) {
  render(
    <PageErrorBoundary page={page} onShowNative={() => restoreNativePage([container])}>
      {vnode}
    </PageErrorBoundary>,
    container,
  );
}

function initLayout() {
  try {
    initLayoutUnsafe();
  } catch (err) {
    revealNativeLectio('init', err);
  }
}

function initLayoutUnsafe() {
  // Escape hatch: user armed `bl-bypass-redesigns` from the sidebar. The flag
  // stays active for 60 minutes (auto-expiry) or until the user clicks the
  // floating re-enable button injected below. `hide-flash.content.ts` already
  // skipped the CSS layer-wrap, so Lectio's native DOM renders with its
  // original styles. We skip all other injection here.
  if (isBypassActive()) {
    document.documentElement.classList.add("il-ready");
    injectBypassReenableButton();
    maybeShowBypassSurvey();
    return;
  }

  // Remote kill switch for the whole redesign (shell included). Behaves like
  // bypass but without the re-enable button; hide-flash already skipped the
  // CSS layer-wrap from the same local mirror. Still revalidate so flipping
  // it back takes effect on the next navigation.
  revalidateRemoteConfig();
  // Follow hide-flash's decision for this page view (it already did or didn't
  // wrap Lectio's CSS); the mirror may have changed since document_start.
  const layoutOverride = resolveLayoutOverride(document.documentElement.dataset.blLayout, () => getRemoteOverride(LAYOUT_KEY));
  if (layoutOverride.mode === "native") {
    document.documentElement.classList.add("il-ready");
    showNativeFallbackPill(layoutOverride.message);
    reportPageFallback(LAYOUT_KEY, "remote", `remote:${LAYOUT_KEY}`, { ruleId: layoutOverride.ruleId });
    return;
  }

  // Push the current URL into the per-tab breadcrumb trail so error reports
  // (e.g. lectio-error-popup) can include recent navigation context. Runs
  // unconditionally so even bounces through integration/login pages are tracked.
  pushUrlToHistory();

  // Sync analytics opt-out to extension storage so background script can read it
  try {
    const stored = localStorage.getItem('bl-feature-settings') ?? localStorage.getItem('il-feature-settings');
    const optedOut = stored ? JSON.parse(stored)?.behavior?.analyticsOptOut === true : false;
    syncOptOutToExtensionStorage(optedOut);
  } catch { /* non-critical */ }

  // If this page was prerendered and is now activating, it's already set up
  const wasPrerendered =
    (window as any).__IL_PRERENDERED__ && !(document as any).prerendering;

  // Skip injection on integration/callback pages (UniLogin OAuth, etc.)
  const isIntegrationPage = /\/lectio\/integration\//i.test(window.location.pathname);
  if (isIntegrationPage) {
    document.documentElement.classList.add("il-ready");
    return;
  }

  // Check if this is the login.aspx page (session expired redirect, e.g. /lectio/94/login.aspx)
  const isLoginAspx = /\/lectio\/\d+\/login\.aspx/.test(
    window.location.pathname,
  );
  if (isLoginAspx) {
    // Logged out: no background Lectio requests from this document.
    getLectioQueue().pauseBackground('login');
    // Never keep rendered student data (instant-nav snapshots) past a logout.
    purgeInstantNavData();
    const hasReturnUrl = new URLSearchParams(window.location.search).has('ReturnUrl');
    if (hasReturnUrl) {
      // Auth redirect in progress, keeping state
    } else {
      trackPotentialLectioSessionLoss('login_aspx');
      updateLoginState(); // This will detect not logged in and clear the cache
    }
    // A real login form is relevant here. Keep the pending broker state, but
    // don't cover the credentials UI; the next authenticated page completes it.
    void import('@/lib/website-login').then(({ hideWebsiteLoginOverlay }) => {
      hideWebsiteLoginOverlay();
    }).catch(() => {});
    document.documentElement.classList.add("il-ready");
    return;
  }

  // Don't inject on login page, print pages, or other non-app pages
  const isPrintPage = window.location.pathname.includes("print.aspx");
  const hasMainHeader = !!document.querySelector(".ls-master-header");

  if (!hasMainHeader || isPrintPage) {
    // Homepage / login_list have no master header — still run the website-login
    // broker so a pending ?bl_login= can toast / complete after Lectio sign-in.
    if (!isPrintPage) {
      void import('@/lib/website-login').then(({ bootWebsiteLogin }) => {
        bootWebsiteLogin({ schoolId: null, studentId: null });
      }).catch(() => {});
      // Lectio answered a key page with an error/maintenance page: show the
      // last good copy (with its age banner) instead. Reveals the page itself.
      if (maybeShowOfflineCopyForErrorPage()) return;
    }

    // Still reveal the page
    document.documentElement.classList.add("il-ready");
    return;
  }

  // Get settings for feature checks
  const settings = getSettings();

  applyDarkMode(settings.visual.darkMode ?? false);
  const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1] ?? null;
  applyThemeForSchool(schoolId);
  installActivityModalClickInterceptor();

  // Redirect messages page to "Nyeste" folder by default. The Beskeder app
  // shows Nyeste client-side (replaceState, no reload); this page-load
  // redirect is only for page-per-state mode (kill switch `beskeder-spa`).
  if (isRemoteNative("beskeder-spa") && shouldRedirectMessagesToNewest(
    window.location.pathname,
    window.location.search,
    settings.behavior.messagesAutoRedirect ?? true,
    { dom: readMessagesDomState(document), lastPostbackAt: readPostbackMarker() },
  )) {
    window.location.href = window.location.pathname + "?mappeid=-70";
    return;
  }

  // Viewing someone else's documents does not work on Lectio's
  // "Nyeste dokumenter" pseudo-folder (`__5`). Bounce to their
  // regular root documents folder instead.
  if (
    /\/dokumentoversigt\.aspx$/i.test(window.location.pathname) &&
    !isViewingOwnPage()
  ) {
    const url = new URL(window.location.href);
    const folderId = url.searchParams.get("folderid");
    if (folderId?.endsWith("__5")) {
      url.searchParams.set("folderid", folderId.slice(0, -1));
      window.location.replace(url.toString());
      return;
    }
  }

  // Update login state and profile cache
  updateLoginState();
  updateProfileCache();
  installLogoutIntentTracking();

  const currentProfile = getCachedProfile();
  if (currentProfile) {
    recordAuthenticatedActivity({
      schoolId: currentProfile.schoolId,
      studentId: currentProfile.studentId,
      path: window.location.pathname,
      timestamp: Date.now(),
    });
  }

  // Lectio change notifications (in-tab only, no extension permissions). Every
  // authenticated page load re-arms the poller's session-freshness gate; the
  // poller itself does nothing unless the user turned the feature on.
  // Remote kill switch: an exact `notifications` rule stops the poller.
  if (currentProfile?.schoolId && currentProfile.studentId && !isRemoteFeatureOff("notifications")) {
    try {
      reportLectioPage({
        schoolId: String(currentProfile.schoolId),
        elevId: String(currentProfile.studentId),
        locale: getLocale() === 'en' ? 'en' : 'da',
      });
      startNotificationDriver();
      const welcomeSeen = localStorage.getItem('bl-welcome-popup-seen-v1') === 'true'
        || localStorage.getItem('il-welcome-popup-seen-v1') === 'true';
      if (welcomeSeen) void maybeShowNotificationPrompt().catch(() => {});
    } catch {
      // Notifications are optional; never let them affect page boot.
    }
  }

  // Website "Log ind med BetterLectio" broker — capture ?bl_login= and
  // complete redirect once Lectio identity + Supabase session are ready.
  void import('@/lib/website-login').then(({ bootWebsiteLogin }) => {
    bootWebsiteLogin({
      schoolId: schoolId ?? currentProfile?.schoolId ?? null,
      studentId: currentProfile?.studentId ?? null,
    });
  }).catch(() => {});

  // Auto-authenticate with Supabase (fire-and-forget, never blocks UI)
  if (schoolId) {
    const bootstrapStudentId = currentProfile?.studentId ?? undefined;
    import('@/lib/supabase/session').then(({ ensureSupabaseSession }) => {
      void ensureSupabaseSession(schoolId, 'bootstrap', bootstrapStudentId).then((authenticated) => {
        if (!authenticated) return;

        // Do not race authenticated RPCs against session bootstrap. When these
        // ran in parallel, PostgREST received the heartbeat as `anon` and
        // logged `permission denied for function touch_student_last_seen`.
        if (bootstrapStudentId) {
          void import('@/lib/supabase/resources/student-activity').then(({ maybeTouchLastSeen }) => {
            void maybeTouchLastSeen(bootstrapStudentId, schoolId);
          }).catch(() => {});
        }

        // Retry website login after session bootstrap in case we raced.
        void import('@/lib/website-login').then(({ maybeCompleteWebsiteLogin }) => {
          void maybeCompleteWebsiteLogin({
            schoolId: schoolId ?? currentProfile?.schoolId ?? null,
            studentId: currentProfile?.studentId ?? null,
          });
        }).catch(() => {});
      });
    }).catch(() => {});
  }

  // Update page title to cleaner format
  updatePageTitle();

  // Set cached profile data on window for AppSidebar to use
  const cachedProfile = getCachedProfile();
  const currentSettings = getSettings();
  const currentTheme = getThemePreferenceForSchool(schoolId);
  const schoolYear = cachedProfile?.className
    ? getSchoolYearFromClassName(cachedProfile.className)
    : null;
  const extensionVersion = safeGetManifest()?.version;
  const pageProps = {
    school_id: schoolId,
    page: getPageSlug(),
    extension_version: extensionVersion,
  };

  // Identify and emit the canonical cross-platform activity heartbeat. This is
  // the denominator for active users, retention, platform health and errors.
  if (cachedProfile?.studentId) {
    const phDistinctId = getDistinctId(cachedProfile.studentId);
    // No name or class: PostHog must not hold student PII.
    identifyIfNeeded(phDistinctId, {
      school_id: cachedProfile.schoolId,
      school_name: cachedProfile.schoolName,
      school_year: schoolYear,
      dark_mode: currentSettings.visual.darkMode,
      theme_id: currentTheme.themeId,
      language: getLocale(),
      extension_version: extensionVersion,
      lectio_version: getLectioVersion(),
    });
    captureOncePerSessionWindow('app_active', phDistinctId, {
      ...pageProps,
      platform: 'extension',
      auth_state: 'authenticated',
    });
    captureOncePerSessionWindow('app_load_completed', phDistinctId, {
      ...pageProps,
      platform: 'extension',
      outcome: 'success',
      duration_ms: Math.round(performance.now()),
    });
    captureLoadCompleted(
      `page:${getPageSlug()}`,
      'success',
      performance.now(),
      phDistinctId,
      {
        ...pageProps,
        navigation_mode: 'full',
        instant_nav_enabled: currentSettings.behavior.instantNavigation ?? false,
      },
    );
    void consumeLifecycleEvents().then((events) => {
      for (const lifecycleEvent of events) {
        captureOncePerSession(
          lifecycleEvent.event,
          phDistinctId,
          {
            ...lifecycleEvent.properties,
            school_id: cachedProfile.schoolId,
          },
        );
      }
    }).catch(() => {});

    const isIgnorableCapturedError = (value: unknown) =>
      isNonActionableSupabaseError(value)
      || isExtensionContextInvalidatedError(value);

    // Capture uncaught errors and console.error to PostHog
    window.addEventListener('error', (e) => {
      if (isIgnorableCapturedError(e.error)) return;
      const err =
        e.error instanceof Error
          ? e.error
          : typeof e.error === 'string'
            ? new Error(e.error)
            : new Error(typeof e.message === 'string' && e.message ? e.message : 'window.error');
      captureException(err, phDistinctId, {
        source: 'window.error',
        error_filename: e.filename || undefined,
        error_lineno: e.lineno || undefined,
        error_colno: e.colno || undefined,
      });
    });
    window.addEventListener('unhandledrejection', (e) => {
      if (isIgnorableCapturedError(e.reason)) return;
      captureException(e.reason, phDistinctId, { source: 'unhandledrejection' });
    });
    let _blConsoleErrorCaptures = 0;
    const _origConsoleError = console.error;
    const MAX_CONSOLE_ERROR_REPORTS = 12;
    console.error = (...args: unknown[]) => {
      const joined = args.map(String).join(' ');
      if (
        _blConsoleErrorCaptures < MAX_CONSOLE_ERROR_REPORTS &&
        !isIgnorableCapturedError(joined) &&
        !args.some(isIgnorableCapturedError)
      ) {
        _blConsoleErrorCaptures++;
        captureException(new Error(joined), phDistinctId, {
          source: 'console.error',
          console_error_index: _blConsoleErrorCaptures,
        });
      }
      _origConsoleError.apply(console, args);
    };

    // Native popups often describe transient Lectio incidents. Keep them as a
    // sanitized operational event; a generic popup is not a BetterLectio
    // exception and its free-form HTML/body may contain student data.
    installLectioErrorDetector((payload) => {
      const recentUrls = getRecentUrls(3);
      const normalizedText = `${payload.title} ${payload.body}`.toLowerCase();
      const errorProps = {
        source: 'lectio-native-error-popup',
        error_class: normalizedText.includes('vedligehold')
          ? 'maintenance'
          : normalizedText.includes('log ind') || normalizedText.includes('session')
            ? 'session'
            : normalizedText.includes('adgang')
              ? 'permission'
              : 'generic',
        recent_pathnames: recentUrls.map((url) => {
          try { return new URL(url, window.location.origin).pathname; } catch { return undefined; }
        }).filter(Boolean),
        school_id: cachedProfile.schoolId,
        page: pageProps.page,
        trigger_path: window.location.pathname,
      };
      capture('lectio_native_error', phDistinctId, errorProps);
      try {
        toast.info("Fejlen er rapporteret", {
          description: "Tak for hjælpen. Vi kigger på det.",
        });
      } catch { /* non-critical */ }
    });

    // Capture failed HTTP requests to Lectio URLs
    const isLectioUrl = (url: string) => url.includes('lectio.dk');

    const describeBody = (body: unknown): Record<string, unknown> => {
      if (!body) return { request_body_kind: 'empty' };
      if (typeof body === 'string') return { request_body_kind: 'string', request_body_bytes: body.length };
      if (body instanceof URLSearchParams) {
        return { request_body_kind: 'url_search_params', request_field_count: Array.from(body.keys()).length };
      }
      if (body instanceof FormData) {
        let fieldCount = 0;
        let fileCount = 0;
        let fileBytes = 0;
        const fileTypes = new Set<string>();
        body.forEach((value) => {
          fieldCount += 1;
          if (value instanceof File) {
            fileCount += 1;
            fileBytes += value.size;
            if (value.type) fileTypes.add(value.type.slice(0, 80));
          }
        });
        return {
          request_body_kind: 'form_data',
          request_field_count: fieldCount,
          request_file_count: fileCount,
          request_file_bytes: fileBytes,
          request_file_types: [...fileTypes].slice(0, 5),
        };
      }
      return { request_body_kind: 'other' };
    };

    const _origFetch = window.fetch;
    const _patchedFetch = async (...args: Parameters<typeof fetch>) => {
      const res = await _origFetch(...args);
      if (res.status >= 400) {
        const req = args[0] instanceof Request ? args[0] : null;
        const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : req!.url;
        // Drop transient Lectio gateway/availability failures (502–504).
        // Keep 4xx and other 5xx responses: those may expose a bad request
        // made by extension code.
        if (isLectioUrl(url) && isReportableLectioHttpStatus(res.status)) {
          const opts = args[1];
          const method = opts?.method ?? req?.method ?? 'GET';
          const bodyMetadata = describeBody(opts?.body ?? req?.body);
          const { message, fingerprint } = describeLectioHttpError(res.status, url, window.location.origin);
          captureException(new Error(message), phDistinctId, {
            endpoint: new URL(url, window.location.origin).pathname.split('/').pop(),
            status: res.status,
            method,
            ...bodyMetadata,
            response_content_type: res.headers.get('content-type')?.split(';', 1)[0] ?? undefined,
            $exception_fingerprint: fingerprint,
          });
        }
      }
      // Detect fetch redirected to login.aspx (session loss via 302 -> 200)
      if (res.redirected && res.url.includes('login.aspx') && isLectioUrl(res.url)) {
        const reqUrl = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : (args[0] as Request).url;
        // Session expiry is user state, not an extension exception. Keep it as
        // an explicit product event so the rate remains measurable without
        // creating a fresh error-tracking issue for each minified build.
        capture('auth_session_lost', phDistinctId, {
          source: 'fetch-session-loss',
          original_url: toPathnameOnly(reqUrl),
          redirected_url: toPathnameOnly(res.url),
          method: args[1]?.method ?? (args[0] instanceof Request ? args[0].method : 'GET'),
          session_expired: true,
        });
      }
      return res;
    };
    // Firefox content scripts mark window.fetch as read-only; use defineProperty as fallback
    try { window.fetch = _patchedFetch; } catch {
      try { Object.defineProperty(window, 'fetch', { value: _patchedFetch, writable: true, configurable: true }); } catch { /* give up — fetch monitoring won't work */ }
    }

    const _origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest & { __blMethod?: string; __blUrl?: string }, method: string, url: string | URL, ...rest: any[]) {
      this.__blMethod = method;
      this.__blUrl = typeof url === 'string' ? url : url.href;
      return _origXhrOpen.apply(this, [method, url, ...rest] as any);
    };
    const _origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __blMethod?: string; __blUrl?: string }, ...args: any[]) {
      const bodyMetadata = describeBody(args[0]);
      this.addEventListener('loadend', () => {
        // Drop transient Lectio gateway/availability failures (502–504), while
        // retaining statuses that may expose a bad extension request.
        if (isReportableLectioHttpStatus(this.status) && isLectioUrl(this.__blUrl ?? '')) {
          const { message, fingerprint } = describeLectioHttpError(this.status, this.__blUrl ?? '', window.location.origin);
          captureException(new Error(message), phDistinctId, {
            endpoint: (() => { try { return new URL(this.__blUrl!, window.location.origin).pathname.split('/').pop(); } catch { return 'unknown'; } })(),
            status: this.status,
            method: this.__blMethod ?? 'GET',
            ...bodyMetadata,
            response_content_type: this.getResponseHeader('content-type')?.split(';', 1)[0] ?? undefined,
            $exception_fingerprint: fingerprint,
          });
        }
      }, { once: true });
      return _origXhrSend.apply(this, args as any);
    };

    // Capture CSP violations
    document.addEventListener('securitypolicyviolation', (e) => {
      captureException(new Error(`CSP violation: ${e.violatedDirective}`), phDistinctId, {
        source: 'csp-violation',
        blocked_uri: e.blockedURI,
        violated_directive: e.violatedDirective,
        original_policy: e.originalPolicy?.slice(0, 500),
        source_file: e.sourceFile,
        line_number: e.lineNumber,
        column_number: e.columnNumber,
      });
    });

    // Capture unexpected navigation errors (redirect loops, unexpected login redirects)
    const _origLocationAssign = window.location.assign;
    const _currentPage = window.location.pathname;
    const navigationObserver = new MutationObserver(() => {
      // Check if the page unexpectedly navigated to login.aspx (session loss)
      // This complements the existing `lectio session lost` event with error tracking
      try {
        const formAction = (document.getElementById('aspnetForm') as HTMLFormElement)?.getAttribute('action') ?? '';
        if (formAction.includes('login.aspx') && !_currentPage.includes('login.aspx')) {
          captureException(new Error('Unexpected navigation to login page'), phDistinctId, {
            source: 'navigation-error',
            from_page: _currentPage,
            form_action: formAction,
          });
          navigationObserver.disconnect();
        }
      } catch { /* ignore */ }
    });
    navigationObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (cachedProfile) {
    (window as any).__IL_CACHED_PROFILE__ = cachedProfile;
  }

  // Extract profile picture URL before modifying DOM (for immediate use)
  // Only do this when viewing our own page, not someone else's schedule
  if (isViewingOwnPage()) {
    const profileImg = document.querySelector(
      "#s_m_HeaderContent_picctrlthumbimage",
    ) as HTMLImageElement;
    if (profileImg?.src) {
      const url = new URL(profileImg.src, window.location.origin);
      url.searchParams.set("fullsize", "1");
      (window as any).__IL_PROFILE_PIC__ = url.toString();
    }
  }

  // Replace Lectio's favicon with our logo
  replaceFavicon();

  // Inject Geist font
  injectFont();

  // Capture Lectio's role/page-specific navigation while it is still in the
  // document. Horizontal mode renders these exact contextual rows.
  const lectioNavigation = parseLectioNavigation(document);
  const navigationLayout = getSettings().interface?.navigationLayout ?? 'sidebar';

  // Offline last-good copy of the own schedule week: parse the pristine DOM
  // before schedule enhancements rewrite bricks/tooltips.
  const offlineStudentId = cachedProfile?.studentId;
  if (
    schoolId &&
    offlineStudentId &&
    /\/skemany\.aspx$/i.test(window.location.pathname) &&
    isViewingOwnPage()
  ) {
    safeStep("offlineCopy", () => recordScheduleWeek(document, offlineCopyContext(schoolId, offlineStudentId)));
  }

  // Schedule parser health (parser_run page `skema`): snapshot the pristine
  // week now (the brick transforms below rewrite it) and measure the shared
  // week parser against Lectio's own bricks when the page is idle.
  if (schoolId && /\/skemany\.aspx$/i.test(window.location.pathname)) {
    safeStep("scheduleHealth", () => {
      const owner = scheduleOwnerFor(window.location.search, cachedProfile?.studentId);
      if (!owner || !document.querySelector("table.s2skema")) return;
      const snapshot = document.cloneNode(true) as Document;
      return whenIdle().then(() => measureSchedule(snapshot, owner, "skema:week"));
    });
  }

  // Collect all original body children (as actual nodes, not innerHTML)
  // This preserves event handlers and form connections
  armRevealFailsafe();
  const originalNodes: Node[] = [];
  failsafeOriginalNodes = originalNodes;
  while (document.body.firstChild) {
    originalNodes.push(document.body.removeChild(document.body.firstChild));
  }

  // Add our wrapper class
  document.body.classList.add("il-dashboard-active");
  document.body.classList.toggle('il-horizontal-navigation', navigationLayout === 'horizontal');
  document.body.classList.toggle('il-sidebar-navigation', navigationLayout === 'sidebar');

  // Create our root container
  const root = document.createElement("div");
  root.id = "il-root";
  document.body.appendChild(root);

  // Disable Lectio's Combokeys keyboard shortcuts (o c, o d, alt+x, ?, etc.).
  // Combokeys binds on document.documentElement in the bubble phase. Stopping
  // propagation at <body> prevents key events from ever reaching it. Our own
  // bubble-phase key listeners therefore attach to <body> via keyEventRoot()
  // (lib/key-events.ts) — same-node listeners still run after this — or use
  // the capture phase. Never add bubble-phase key listeners to document/window.
  for (const evt of ["keydown", "keypress", "keyup"] as const) {
    document.body.addEventListener(evt, (e) => e.stopPropagation());
  }

  // Render the dashboard layout
  render(<DashboardLayout navigation={lectioNavigation} layout={navigationLayout} />, root);

  // Wait for the render and then move the original content into our content area
  requestAnimationFrame(() => {
    try {
      layoutAfterRender(settings, schoolId, originalNodes);
    } catch (err) {
      revealNativeLectio('layout', err);
    }
  });
}

function layoutAfterRender(
  settings: ReturnType<typeof getSettings>,
  schoolId: string | null,
  originalNodes: Node[],
) {
  {
    const contentContainer = document.getElementById("il-lectio-content");
    if (!contentContainer) throw new Error('il-lectio-content missing after render');
    {
      // Create a wrapper for the original content
      const wrapper = document.createElement("div");
      wrapper.id = "il-original-content";

      // Move actual DOM nodes (preserves event handlers and form connections)
      for (const node of originalNodes) {
        wrapper.appendChild(node);
      }

      contentContainer.appendChild(wrapper);

      // Scan DOM for hold codes, register them, and replace with display names
      // Show class prefix (e.g. "1x Matematik") when viewing non-student schedules
      const showClassPrefix = !isViewingOwnPage();
      scanDOMForHolds(wrapper);
      const holdReplacements = replaceHoldCodesInDOM(wrapper, showClassPrefix);
      if (holdReplacements > 0) {
        console.log(`[BetterLectio] Replaced ${holdReplacements} hold codes with subject names`);
      }

      void hydrateHoldMappingsFromSupabase().then((changed) => {
        if (!changed) return;
        replaceHoldCodesInDOM(wrapper, showClassPrefix);
      }).catch(() => {});
      void seedKnownHoldMappingsToSupabase().catch(() => {});

      // Settings + per-school theme sync (cross-device). Hydrate is
      // fire-and-forget; if it changes anything, applySettingsSideEffects
      // re-applies the live DOM/event side effects, dispatches
      // `betterlectio:settings-hydrated` so the sidebar re-reads, and
      // shows a reload toast for settings that need it.
      void hydrateSettingsFromSupabase().catch(() => {});

      // Kalender-abonnement: no-op unless enabled; when enabled, refreshes
      // the current + next 3 schedule weeks in Supabase at most every 3h.
      // (`schoolId` is re-declared later in this block, so derive it here.)
      // Remote kill switch: an exact `calendarFeed` rule stops the sync.
      if (!isRemoteFeatureOff("calendarFeed")) {
        maybeSyncCalendarFeed(
          window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1],
          getLoggedInUserId(),
        );
      }
      void hydrateSchoolThemesFromSupabase().then((activeChanged) => {
        if (activeChanged) applyThemeForSchool(schoolId ?? null);
      }).catch(() => {});

      const cleanupSettingsHydrationLifecycle = installSettingsHydrationLifecycle();
      window.addEventListener('pagehide', cleanupSettingsHydrationLifecycle, { once: true });

      const pathnameLower = window.location.pathname.toLowerCase();
      const isSchedulePage =
        pathnameLower.includes("skemany.aspx") ||
        pathnameLower.includes("/skema/skema1dag.aspx") ||
        pathnameLower.includes("findskema.aspx");
      const isForsidePage = pathnameLower.includes("forside.aspx");
      const isActivityPage = pathnameLower.includes("/aktivitet/aktivitetforside2.aspx");

      // Direct activity URLs keep Lectio's native rich-text DOM instead of
      // opening our activity sheet. Apply the same adaptive foreground marker
      // to that surface so CKEditor's persisted black text remains readable in
      // dark mode as well.
      if (isActivityPage) {
        wrapper.classList.add("il-activity-rich-text");
        markAdaptiveActivityText(wrapper);
      }

      // Only run schedule brick transforms on schedule pages.
      // Running these on lektier can mutate activity bricks we parse.
      if (isSchedulePage) {
        // Remember which days have lessons (own schedule, before any brick
        // transforms) so the forside "I aften" card can skip holidays and
        // empty days. Reads the page we already have; no request.
        safeStep("recordSchoolDays", () => {
          if (!isViewingOwnPage() || /findskema/i.test(window.location.pathname)) return;
          const schoolIdForDays = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
          if (schoolIdForDays) recordSchoolDays(schoolIdForDays, getLoggedInUserId(), countLessonsByDay(document));
          // Lesson times per day for the "I morgen 08:15–15:30" line.
          if (schoolIdForDays) recordDaySpans(schoolIdForDays, getLoggedInUserId(), extractDaySpans(document));
        }, ["schedule"]);

        // Merge cancelled+replacement brick pairs into combined bricks
        safeStep("mergeReplacedBricks", () => mergeReplacedBricks(), ["schedule"]);

        // Remember each brick's holds (before enhancement relabels them) and
        // hide the student's hidden holds before the overlap layout, so a
        // hidden lesson never takes half a column.
        safeStep("hideHolds", () => {
          const root = document.getElementById("il-original-content") ?? document;
          tagBrickHolds(root);
          if (!isViewingOwnPage() || !/skemany\.aspx/i.test(window.location.pathname)) return;
          const schoolIdForHolds = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
          if (schoolIdForHolds) applyHiddenHolds(root, getHiddenHoldMatcher(schoolIdForHolds));
        }, ["schedule"]);

        // Layout overlapping bricks side-by-side at equal widths
        safeStep("layoutOverlappingBricks", () => layoutOverlappingBricks(), ["schedule"]);

        // Enhance schedule brick layout with subject hierarchy and hold colors
        safeStep("enhanceScheduleBricks", () => enhanceScheduleBricks(), ["schedule"]);

        // Replace Lectio's cluetip tooltips with custom tooltip cards
        safeStep("initBrickTooltips", () => initBrickTooltips(), ["schedule"]);

        // Render assignment-deadline bricks from the cached opgaver list,
        // then refresh in the background.
        safeStep("injectDeadlineBricks", () => injectDeadlineBricks(), ["schedule"]);
        // Background refresh only when deadline bricks are enabled (default
        // off) and the cache is older than its refresh interval — each
        // refresh costs Lectio a GET and usually a filter POST. Skipped when
        // remote config forces the schedule (or this step) native.
        const refreshDeadlines = () => {
          if (!isViewingOwnPage()) return;
          if (isRemoteNative("schedule") || isRemoteNative("injectDeadlineBricks")) return;
          if (!(getSettings().schedule?.opgaveDeadlines ?? false)) return;
          const schoolIdForDeadlines = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
          if (!schoolIdForDeadlines) return;
          void fetchAndCacheOpgaver(schoolIdForDeadlines).then((fetched) => {
            if (fetched) {
              injectDeadlineBricks();
              refreshScheduleExtras();
            }
          }).catch(() => {});
        };
        refreshDeadlines();
        window.addEventListener(
          "betterlectio:opgaveDeadlinesToggled",
          () => {
            // Instant navigation may have swapped the schedule away since.
            if (!/skemany\.aspx|\/skema\/skema1dag\.aspx/i.test(window.location.pathname)) return;
            injectDeadlineBricks();
            refreshDeadlines();
          },
        );

        // Fravær chips on lessons the student was absent for, from the cached
        // Fraværsårsager records; refreshed in the background at most every
        // few hours (remote key `scheduleAbsence`, setting schedule.absence).
        if (!/findskema/i.test(window.location.pathname)) {
          safeStep("scheduleAbsence", () => {
            decorateScheduleAbsence();
            refreshScheduleAbsence();
            bindScheduleAbsenceListeners();
          }, ["schedule"]);
        }
      }

      // Forside contains activity bricks too, but does not need schedule-specific
      // cancelled/replacement merging logic.
      if (isForsidePage) {
        safeStep("enhanceScheduleBricks", () => enhanceScheduleBricks());
        safeStep("initBrickTooltips", () => initBrickTooltips());
      }

      // Reveal the page now that our UI is ready
      document.documentElement.classList.add("il-ready");

      // Initialize preloading for faster navigation
      const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
      if (schoolId) {
        const instantNavEnabled =
          (settings.behavior.instantNavigation ?? false) &&
          (settings.interface?.navigationLayout ?? 'sidebar') === 'sidebar' &&
          !isRemoteNative("installInstantNavigation");
        const instantStudentId = getCachedProfile()?.studentId ?? null;
        safeStep("initPreloading", () => initPreloading(schoolId, {
          // Instant navigation prefetches its own targets; remote-native
          // pages are never targets, so they keep the normal hover prefetch.
          skipHover: instantNavEnabled && instantStudentId
            ? (href) => {
                const route = classifyInstantUrl(href, {
                  origin: window.location.origin,
                  schoolId,
                  ownStudentId: instantStudentId,
                });
                return Boolean(route?.target && isInstantTargetAllowed(route.page as InstantTargetPage));
              }
            : undefined,
        }));

        // Inject FindSkema page
        if (window.location.pathname.toLowerCase().includes("findskema.aspx")) {
          safeInject("findskema", () => injectFindSkemaPage(schoolId));
        }

        // Inject greeting on forside page — unless it's our custom
        // overlay (forside.aspx?bl=…), which reuses forside as a safe
        // container URL
        const urlParams = new URLSearchParams(window.location.search);
        const blOverlay = urlParams.get("bl");
        if (window.location.pathname.toLowerCase().includes("forside.aspx")) {
          if (blOverlay === "modulregnskaber") {
            safeInject("modulregnskaber", () => injectModulregnskaberPage(schoolId));
          } else if (blOverlay === "lokaler") {
            safeInject("lokaler", () => injectLokalerPage(schoolId));
          } else {
            safeInject("forside", () => injectForsideGreeting(schoolId));
          }
        }

        // Inject members page UI
        if (window.location.pathname.toLowerCase().includes("members.aspx")) {
          safeInject("members", () => injectMembersPage(schoolId));
        }

        // Inject lektier page UI
        if (window.location.pathname.toLowerCase().includes("material_lektieoversigt")) {
          safeInject("lektier", () => injectLektierPage(schoolId));
        }

        // Inject opgaver page UI
        if (window.location.pathname.toLowerCase().includes("opgaverelev")) {
          safeInject("opgaver", () => injectOpgaverPage(schoolId));
        }

        // Direct ElevAflevering links (messages, notifications, bookmarks):
        // our assignment page on a GET load. A postback answer stays native
        // (it carries Lectio's own confirmation/validation), and so does the
        // rest of a flow opened with "Åbn i Lectio".
        if (isElevAfleveringUrl(window.location.href)) {
          // "Åbn i Lectio" from the sheet/modal opens this tab with
          // #bl-native: start the native flow here and drop the marker.
          if (startMarkedNativeFlow(window.location.href)) {
            try {
              history.replaceState(history.state, "", withoutOpenInLectioMarker(window.location.href));
            } catch {
              // The marker just stays in the address bar.
            }
          }
          const href = window.location.href;
          const formAction = resolveFormAction(document, href);
          const postbackAnswer = consumePostbackAnswer(href);
          watchPostbackAnswer(document, window, formAction);
          if (continueNativeFlow(href, formAction)) {
            fallBackToNative(ELEVAFLEVERING_PAGE, "user", "user:open_in_lectio");
            watchNativeFlowExit();
          } else if (shouldInjectElevAflevering(href, { postbackAnswer })) {
            safeInject("elevaflevering", () => injectElevAfleveringPage(schoolId));
          }
        }

        // Inject beskeder page UI
        if (window.location.pathname.toLowerCase().includes("beskeder2.aspx")) {
          // Remote config can target thread/compose separately; "beskeder" covers all.
          const beskederKey = isRemoteNative("beskeder")
            ? "beskeder"
            : isThreadViewState()
              ? "beskeder-thread"
              : isComposeState()
                ? "beskeder-compose"
                : "beskeder";
          const beskederState = isThreadViewState() ? "thread" : isComposeState() ? "compose" : "list";
          // Pages the redesign could only answer with "do it in Lectio"
          // (send/reply killed, unexpected form) stay native, also on the
          // answer to every native postback (add recipient, Besvar).
          const nativeDecision = beskederNativeDecision(
            document,
            window.location.href,
            schoolId,
            beskederState,
            isRemoteNative,
          );
          // "Åbn i Lectio": native for the rest of that flow (its postbacks too).
          if (continueNativeFlow(window.location.href, resolveFormAction(document, window.location.href))) {
            fallBackToNative(beskederKey, "user", "user:open_in_lectio");
            watchNativeFlowExit();
          } else if (nativeDecision?.kind === "killed") {
            fallBackRemotely(
              beskederKey,
              nativeDecision.key === "beskeder-send"
                ? getRemoteOverride("beskeder-send")
                : getRemoteOverride("beskeder-reply"),
            );
          } else if (nativeDecision?.kind === "form" && !hasShowAnywayOverride(beskederKey)) {
            fallBackToNative(beskederKey, "guard", nativeDecision.reason);
          } else {
            safeInject(beskederKey, () => injectBeskederPage(schoolId));
          }
        }

        // Inject fravær page redesign
        if (
          /\/subnav\/fravaerelev(_fravaersaarsager)?\.aspx/i.test(
            window.location.pathname,
          )
        ) {
          safeInject("fravaer", () => injectFravaerPage(schoolId));
        }

        // Inject karakterer page UI
        if (window.location.pathname.toLowerCase().includes("grade_report.aspx")) {
          safeInject("karakterer", () => injectKaraktererPage(schoolId));
        }

        // Inject dokumenter page UI
        if (window.location.pathname.toLowerCase().includes("dokumentoversigt.aspx")) {
          safeInject("dokumenter", () => injectDokumenterPage(schoolId));
        }

        // Inject profil page UI
        if (window.location.pathname.toLowerCase().includes("studentindstillinger.aspx")) {
          safeInject("profil", () => injectProfilPage(schoolId));
        }

        // Enhance prøvehold (exam team) page — native DOM stays, light polish only
        if (window.location.pathname.toLowerCase().includes("proevehold.aspx")) {
          safeStep("enhanceProeveholdPage", () => enhanceProeveholdPage());
        }

        // Studieplan (year calendar): the native year-table can be wider than the
        // viewport. Lectio's own TableScroll bails on mobile and our content
        // scroller clips horizontally, so the table got cut off. A page-scoping
        // class lets globals.css make it fit-or-scroll sideways.
        if (window.location.pathname.toLowerCase().includes("studieplan.aspx")) {
          document.documentElement.classList.add("il-studieplan-page");
        }

        // Lectio's second-row tabs (Karaktermeddelelse, Studieretning, Valgfag,
        // Fagvalg) are hidden with the native subnav; give native pages in
        // those families our tab strip back (sidebar layout), plus the
        // school-year picker on grades pages. grade_report renders its own.
        if (!/\/grades\/grade_report\.aspx$/i.test(window.location.pathname)) {
          safeStep("nativeSubnav", () => mountNativeSubnav());
        }

        // Lectio keeps the chosen skoleår in the session: say so on every page
        // that shows another year, with a one-click switch back. Re-checked
        // after instant-navigation swaps (they rebuild the content area).
        safeStep("schoolYearBanner", () => {
          syncSchoolYearBanner();
          window.addEventListener("betterlectio:navigated", () => {
            requestAnimationFrame(() => {
              try { syncSchoolYearBanner(); } catch { /* optional */ }
            });
          });
        });

        // Native pages we don't rebuild: scope classes for the density/contrast
        // fixes in globals.css (Lectio sizes them for a 12px root while
        // #il-root inherits 16px into the native DOM).
        {
          const nativePath = window.location.pathname.toLowerCase();
          if (nativePath.includes("/subnav/modulregnskab.aspx")) {
            document.documentElement.classList.add("il-modulregnskab-native-page");
          }
          if (nativePath.includes("/aktivitet/aktivitetforside2.aspx")) {
            document.documentElement.classList.add("il-aktivitet-native-page");
          }
          // Spørgeskema list/answer/results pages: CSS-only restyle (globals.css).
          // Lectio's own form and postback stay untouched.
          if (nativePath.includes("/spoergeskema/")) {
            document.documentElement.classList.add("il-spoergeskema-page");
          }
        }

        // Inject "viewing schedule" header when looking at someone else's schedule
        if (!isViewingOwnPage()) {
          safeInject("viewing-header", () => injectViewingScheduleHeader(schoolId));

          // Add body class for entity schedules (non-person types like hold, class, room)
          // This enables showing the Lectio subnavigation for these pages
          const viewedEntity = getViewedEntityId();
          if (
            viewedEntity &&
            viewedEntity.type !== "student" &&
            viewedEntity.type !== "teacher"
          ) {
            document.body.classList.add("il-entity-schedule");
          }
        }

        // Replace teacher initials with full names in original Lectio DOM
        loadTeacherNames(schoolId).then(cache => {
          if (!cache) return;
          const originalContent = document.getElementById("il-original-content");
          if (originalContent) {
            const count = replaceTeacherInitialsInDOM(cache, originalContent);
            if (count > 0) {
              console.log(`[BetterLectio] Replaced ${count} teacher initials with full names`);
            }
          }
        });
      }

      // Set up title observer for dynamic updates (e.g., unread message count)
      safeStep("observeTitleChanges", () => observeTitleChanges());

      // Set up schedule table column widths, clean labels, and highlight today
      safeStep("injectScheduleColgroup", () => injectScheduleColgroup(), ["schedule"]);
      safeStep("cleanUpModuleLabels", () => cleanUpModuleLabels(), ["schedule"]);
      safeStep("addExtendedHourMarks", () => addExtendedHourMarks(), ["schedule"]);
      // Inject "I dag" button into native toolbar (needed for current-week detection)
      safeStep("injectTodayButton", () => injectTodayButton(), ["schedule"]);
      // Replace native schedule toolbar with custom Preact component
      // Show on own schedule and non-student entities (hold, lærere, grupper, etc.)
      // Only skip for other students' schedules (they get ProfilePage instead)
      if (window.location.pathname.toLowerCase().includes("skemany.aspx")) {
        const viewedForToolbar = getViewedEntityId();
        const isOtherStudent = viewedForToolbar && viewedForToolbar.type === 'student' && !isViewingOwnPage();
        if (!isOtherStudent) {
          safeStep("injectScheduleToolbar", () => injectScheduleToolbar(), ["schedule"]);
        }
      }
      // Dagsbemærkninger: full / compact / hidden (Settings → Skema)
      safeStep("enhanceDayNotes", () => injectDayNotes(), ["schedule"]);
      safeStep("setupWeekendCollapse", () => setupWeekendCollapse(), ["schedule"]);
      if (settings.schedule.todayHighlight ?? true) {
        safeStep("highlightTodayInSchedule", () => highlightTodayInSchedule(), ["schedule"]);
        if (settings.schedule.currentTimeIndicator ?? true) {
          safeStep("injectCurrentTimeIndicator", () => injectCurrentTimeIndicator(settings.schedule.currentTimeLabel ?? false), ["schedule"]);
        }
      }
      // Own-schedule extras: hidden holds, mellemtimer, workload, next school
      // day, compare (lib/schedule-extras.ts). After highlightTodayInSchedule,
      // which rewrites the day header text.
      if (/skemany\.aspx/i.test(window.location.pathname) && isViewingOwnPage() && schoolId) {
        safeStep("scheduleExtras", () => {
          installScheduleExtras({
            schoolId,
            studentId: getLoggedInUserId(),
            relayout: relayoutOverlappingBricks,
            readSnapshot: readNotifySnapshot,
          });
        }, ["schedule"]);
      }

      // Remove redundant tooltip on activity page title
      safeStep("removeActivityTitleTooltip", () => removeActivityTitleTooltip());

      // Inject dark mode into CKEditor iframes (activity/elevfeedback pages)
      safeStep("initCKEditorDarkMode", () => initCKEditorDarkMode());

      if (schoolId) {
        safeStep("installInstantNavigation", () => maybeInstallInstantNavigation(settings, schoolId));
        safeStep("offlineCopy", () => installOfflineCopy(schoolId));
      }

      console.log("[BetterLectio] Dashboard layout injected");
    }
  }
}

// ── Instant navigation (beta) ───────────────────────────────────────────
// Behind `behavior.instantNavigation` (default off). See
// lib/instant-nav/controller.ts for the swap model and its fallbacks.

/** Clear module-level state of the page being swapped away. */
function teardownPageGlobals() {
  // New page view: forget the previous page's injected/native state so remote
  // live-apply and health fallbacks only ever act on the page now shown.
  injectGeneration++;
  injectedPages.clear();
  nativePages.clear();
  clearParsedPages();
  parseRuns.reset();
  if (timeIndicatorIntervalId !== null) {
    window.clearInterval(timeIndicatorIntervalId);
    timeIndicatorIntervalId = null;
  }
  timeCalibration = null;
  teardownScheduleExtras();
  masonryResizeObserver?.disconnect();
  masonryResizeObserver = null;
  if (masonryRelayoutHandler) {
    window.removeEventListener('betterlectio:relayoutMasonry', masonryRelayoutHandler);
    masonryRelayoutHandler = null;
  }
  // Brick tooltip cards live on <body> (schedule/forside); hide any open one.
  // Source-only pages are never swapped back in without a reload.
  for (const id of ['bl-brick-tooltip', 'bl-brick-tooltip-bridge']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
}

/**
 * A page the remote kill switch forces native (its own key or `*`) must
 * never be an instant-navigation target: it gets a real navigation so the
 * native Lectio page loads with its scripts.
 */
function isInstantTargetAllowed(page: InstantTargetPage): boolean {
  return !isRemoteNative(page);
}

function runInstantInjector(page: InstantTargetPage, schoolId: string): unknown {
  switch (page) {
    case 'lektier':
      return safeInject('lektier', () => injectLektierPage(schoolId));
    case 'karakterer':
      return safeInject('karakterer', () => injectKaraktererPage(schoolId));
    case 'opgaver':
      return safeInject('opgaver', () => injectOpgaverPage(schoolId));
    case 'fravaer':
      resetFravaerFormCache();
      return safeInject('fravaer', () => injectFravaerPage(schoolId));
  }
}

function reportInstantNavigation(metric: InstantNavMetric, schoolId: string) {
  const studentId = getCachedProfile()?.studentId;
  if (!studentId) return;
  const pathname = window.location.pathname;
  captureLoadCompleted(
    // One sample per page and paint mode (cold vs stale-while-revalidate).
    `instant_nav:${metric.page}:${metric.snapshotHit ? 'swr' : 'cold'}`,
    metric.outcome === 'success' ? 'success' : 'failure',
    metric.durationMs,
    getDistinctId(studentId),
    {
      school_id: schoolId,
      page: getPageSlug(pathname),
      navigation_mode: 'instant',
      history_mode: metric.mode,
      fallback_reason: metric.reason,
      first_paint_ms: Math.round(metric.firstPaintMs),
      settled_ms: metric.settledMs !== undefined ? Math.round(metric.settledMs) : undefined,
      snapshot_hit: metric.snapshotHit,
      prefetch_hit: metric.prefetchHit,
      extension_version: safeGetManifest()?.version,
      // $current_url/$pathname come from posthog.ts auto properties, which
      // are pathname-only (no query string, no elevid).
    },
  );
}

function maybeInstallInstantNavigation(
  settings: ReturnType<typeof getSettings>,
  schoolId: string,
) {
  if (!(settings.behavior.instantNavigation ?? false)) return;
  // The horizontal navbar renders a per-page snapshot of Lectio's native
  // navigation rows; it is not swap-aware yet, so keep full reloads there.
  if ((settings.interface?.navigationLayout ?? 'sidebar') !== 'sidebar') return;
  if (!isViewingOwnPage()) return;
  const studentId = getCachedProfile()?.studentId;
  if (!studentId) return;
  installInstantNavigation({
    schoolId,
    studentId,
    inject: runInstantInjector,
    unmount: (el) => render(null, el),
    teardownGlobals: teardownPageGlobals,
    afterSwap: (wrapper) => {
      scanDOMForHolds(wrapper);
      replaceHoldCodesInDOM(wrapper, false);
      pushUrlToHistory();
      recordAuthenticatedActivity({
        schoolId,
        studentId,
        path: window.location.pathname,
        timestamp: Date.now(),
      });
      void loadTeacherNames(schoolId).then((cache) => {
        if (cache && wrapper.isConnected) replaceTeacherInitialsInDOM(cache, wrapper);
      }).catch(() => {});
    },
    updateTitle: (fetchedTitle) => {
      if (fetchedTitle) document.title = fetchedTitle;
      updatePageTitle();
    },
    onMetric: (metric) => reportInstantNavigation(metric, schoolId),
    isSafePrefetchUrl: (href) => isSafePrefetchUrl(href, window.location.origin),
    isTargetAllowed: isInstantTargetAllowed,
    updatingLabel: tLocale('instantNav.updating'),
    showOfflineCopy: ({ snapshot, reason, container, href }) => {
      const page = classifyInstantUrl(href, {
        origin: window.location.origin,
        schoolId,
        ownStudentId: studentId,
      })?.page as OfflinePage | undefined;
      if (!page || !offlineCopyContext(schoolId, studentId).isAllowed(page)) return false;
      mountOfflineCopyIn(container, { snapshot, reason, onRetry: () => window.location.reload() });
      trackOfflineCopy(page, reason, 'instant', Date.now() - snapshot.savedAt);
      return true;
    },
  });
}

// ── Offline "last good copy" ────────────────────────────────────────────
// See lib/offline-copy. Saved copies live in the instant-nav snapshot store.

function offlineCopyContext(schoolId: string, studentId: string): OfflineCopyContext {
  return {
    schoolId,
    studentId,
    isAllowed: (page) =>
      (getSettings().behavior?.offlineCopy ?? true) &&
      !isRemoteFeatureOff("offlineCopy") &&
      !isRemoteNative(offlineKillKey(page)),
  };
}

function trackOfflineCopy(page: OfflinePage, reason: string, mode: string, ageMs: number) {
  try {
    trackFeatureUsed("offline_copy", {
      page,
      reason,
      mode,
      age_hours: Math.max(0, Math.round(ageMs / 3_600_000)),
    });
  } catch { /* analytics never matter here */ }
}

/** Record key pages and catch offline clicks on this (authenticated) page. */
function installOfflineCopy(schoolId: string) {
  const studentId = getCachedProfile()?.studentId;
  if (!studentId) return;
  const ctx = offlineCopyContext(schoolId, studentId);
  window.addEventListener("betterlectio:offlineCopyToggled", () => {
    if (!(getSettings().behavior?.offlineCopy ?? true)) purgeOfflineCopies();
  });
  if (!(getSettings().behavior?.offlineCopy ?? true)) return;
  installOfflineIntercept(ctx, (page, snapshot) => {
    trackOfflineCopy(page, snapshot ? "offline" : "offline_none", "intercept", snapshot ? Date.now() - snapshot.savedAt : 0);
  });
  // Instant navigation records its own pages (same store, same ids).
  if (isViewingOwnPage() && !isInstantNavigationInstalled()) {
    startRenderedRecorder(ctx, (page) => injectedPages.has(page) && !nativePages.has(page));
  }
}

/**
 * On a document without Lectio's master header: if it is an error page for
 * one of the student's key pages and a saved copy exists, show it. Returns
 * true when it took over revealing the page (adds `il-ready` itself).
 */
function maybeShowOfflineCopyForErrorPage(): boolean {
  try {
    const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
    if (!schoolId) return false;
    const studentId = getCachedProfileForSchool(schoolId)?.studentId;
    if (!studentId) return false;
    if (!(getSettings().behavior?.offlineCopy ?? true) || isRemoteNative("offlineCopy")) return false;
    const ctx = offlineCopyContext(schoolId, studentId);
    const route = classifyInstantUrl(window.location.href, {
      origin: window.location.origin,
      schoolId,
      ownStudentId: studentId,
    });
    if (!route || !["lektier", "opgaver", "karakterer", "fravaer", "skema"].includes(route.page)) return false;
    const reveal = () => document.documentElement.classList.add("il-ready");
    // Never keep the page hidden long waiting for IndexedDB.
    const cap = setTimeout(reveal, 600);
    void showOfflineCopyForErrorPage(ctx)
      .then((result) => {
        if (!result.shown || !result.page) return;
        applyDarkMode(getSettings().visual.darkMode ?? false);
        trackOfflineCopy(result.page, "unavailable", "error_page", result.ageMs ?? 0);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(cap);
        reveal();
      });
    return true;
  } catch {
    return false;
  }
}

function removeActivityTitleTooltip() {
  // On activity pages, the title has a tooltip that duplicates all info already shown on page
  const activityHeader = document.getElementById(
    "s_m_Content_Content_tocAndToolbar_actHeader",
  );
  if (!activityHeader) return;

  // Remove native browser tooltip from activity note textarea
  const activityNote = document.getElementById(
    "s_m_Content_Content_tocAndToolbar_ActNoteTB_tb",
  );
  if (activityNote) {
    activityNote.removeAttribute("title");
  }
}

/** Inject dark mode styles into CKEditor iframe bodies */
function initCKEditorDarkMode() {
  if (!document.documentElement.classList.contains("dark")) return;
  watchCKEditorDarkMode(document);
}

function highlightTodayInSchedule() {
  const today = new Date();
  const isoDate = toLocalISODate(today); // local "YYYY-MM-DD"

  // Find all cells with today's date and mark them
  const todayCells = document.querySelectorAll(
    `.s2skema td[data-date="${isoDate}"]`,
  );
  if (todayCells.length === 0) return;

  todayCells.forEach((td) => {
    td.classList.add("is-today");

    // Find the column index to highlight the header too
    const cellIndex = (td as HTMLTableCellElement).cellIndex;
    const table = td.closest("table");
    if (!table) return;

    // Find and mark the day header cell in the same column
    const headerRow = table.querySelector("tr.s2dayHeader");
    if (headerRow) {
      const headerCell = headerRow.children[cellIndex] as HTMLTableCellElement;
      if (headerCell) {
        headerCell.classList.add("is-today");
        // Change text to "I dag" with the date
        const dateMatch = headerCell.textContent?.match(/\((\d+\/\d+)\)/);
        if (dateMatch) {
          headerCell.textContent = `I dag (${dateMatch[1]})`;
        }
      }
    }

    // Also mark the info header cell (row with announcements)
    const infoHeaderRow = table.querySelector("tr:has(.s2infoHeader)");
    if (infoHeaderRow) {
      const infoCell = infoHeaderRow.children[
        cellIndex
      ] as HTMLTableCellElement;
      if (infoCell) {
        infoCell.classList.add("is-today");
      }
    }
  });
}

function injectCurrentTimeIndicator(showTimeLabel: boolean) {
  const today = new Date();
  const isoDate = toLocalISODate(today);
  const todayCell = document.querySelector(
    `.s2skema td[data-date="${isoDate}"]`,
  );
  if (!todayCell) return;

  const container = todayCell.querySelector(".s2skemabrikcontainer");
  if (!container) return;

  // Reset previous indicator/interval/calibration before creating a new one
  const existing = container.querySelector('#il-time-indicator');
  if (existing) existing.remove();
  if (timeIndicatorIntervalId !== null) {
    window.clearInterval(timeIndicatorIntervalId);
    timeIndicatorIntervalId = null;
  }
  timeCalibration = null;

  // Create the time indicator line
  const indicator = document.createElement("div");
  indicator.id = "il-time-indicator";
  indicator.innerHTML = showTimeLabel
    ? '<span class="il-time-label"></span><div class="il-time-dot"></div>'
    : '<div class="il-time-dot"></div>';
  container.appendChild(indicator);

  // Update position immediately and every minute
  updateTimeIndicatorPosition();
  timeIndicatorIntervalId = window.setInterval(updateTimeIndicatorPosition, 60000);
}

// Cached calibration data for the time indicator (derived from DOM once)
let timeCalibration: { startMinutes: number; endMinutes: number; startEm: number; emPerMin: number } | null = null;

function calibrateTimeMapping() {
  // Module positions/times from the schedule's info column (shared with the
  // schedule extras overlays).
  return calibrateTimeScale(document);
}

function updateTimeIndicatorPosition() {
  const indicator = document.getElementById("il-time-indicator");
  if (!indicator) return;

  // Calibrate once from DOM
  if (!timeCalibration) {
    timeCalibration = calibrateTimeMapping();
  }
  // Fallback to hardcoded values if DOM parsing fails
  const cal = timeCalibration ?? {
    startMinutes: 490,
    endMinutes: 1200,
    startEm: 0.636,
    emPerMin: 0.0636,
  };

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  // Hide if outside schedule hours
  if (currentMinutes < cal.startMinutes || currentMinutes > cal.endMinutes) {
    indicator.style.display = "none";
    return;
  }

  const topEm = cal.startEm + (currentMinutes - cal.startMinutes) * cal.emPerMin;

  indicator.style.display = "";
  indicator.style.top = `${topEm}em`;

  // Update time label (when enabled)
  const timeLabel = indicator.querySelector(".il-time-label");
  if (timeLabel) {
    const hours = now.getHours().toString().padStart(2, "0");
    const minutes = now.getMinutes().toString().padStart(2, "0");
    timeLabel.textContent = `${hours}:${minutes}`;
  }
}

// ── Opgave deadline bricks ─────────────────────────────────────────────

function clearDeadlineBricks() {
  document
    .querySelectorAll<HTMLElement>("#il-original-content .il-deadline-brick")
    .forEach((el) => el.remove());
}

function renderDeadlineBrick(
  entry: OpgaveEntry,
  topEm: number,
  atEdge: boolean,
  mode: "full" | "marker" = "full",
  slot = 0,
): HTMLAnchorElement {
  const brick = document.createElement("a");
  brick.className = "il-deadline-brick" + (atEdge ? " il-deadline-brick--edge" : "");
  if (mode === "marker") {
    // Over a lesson: compact marker that expands on hover/focus (lib/deadline-layout.ts).
    brick.classList.add("il-deadline-brick--marker");
    brick.style.setProperty("--deadline-slot", String(slot));
  }
  brick.href = entry.url || "#";
  brick.style.top = `${topEm}em`;

  const hue = entry.hold ? getHoldHue(entry.hold) : 265;
  brick.style.setProperty("--brick-hue", String(hue));

  if (entry.status === "mangler") brick.classList.add("il-deadline-brick--missing");
  if (entry.status === "afleveret") brick.classList.add("il-deadline-brick--done");

  const hh = entry.deadline.getHours().toString().padStart(2, "0");
  const mm = entry.deadline.getMinutes().toString().padStart(2, "0");
  const subjectLabel = entry.hold ? getHoldDisplayName(entry.hold) : "";

  const time = document.createElement("span");
  time.className = "il-deadline-brick__time";
  time.textContent = `${hh}:${mm}`;

  const title = document.createElement("span");
  title.className = "il-deadline-brick__title";
  title.textContent = subjectLabel ? `${subjectLabel} · ${entry.title}` : entry.title;

  brick.appendChild(time);
  brick.appendChild(title);

  brick.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(
      new CustomEvent("betterlectio:openOpgaveDetail", { detail: { entry } }),
    );
  });

  // Tooltip text the native cluetip won't replace (we don't add a data-tooltip)
  brick.title = `${entry.title}\nFrist: ${hh}:${mm}${subjectLabel ? ` · ${subjectLabel}` : ""}`;
  brick.setAttribute("aria-label", `${subjectLabel ? `${subjectLabel} · ` : ""}${entry.title}, frist ${hh}:${mm}`);

  return brick;
}

const scheduleAbsenceLabels: AbsenceChipLabels = {
  absent: (pct) => tLocale("scheduleAbsence.absent", { pct }),
  missing: tLocale("scheduleAbsence.missing"),
  credited: tLocale("scheduleAbsence.credited"),
  title: (entry: ScheduleAbsenceEntry) => {
    const pct = formatPct(entry.fravaerPct);
    const parts = [
      entry.fravaerType === "godskrevet"
        ? tLocale("scheduleAbsence.titleCredited", { pct })
        : entry.missing
          ? tLocale("scheduleAbsence.titleMissing", { pct })
          : tLocale("scheduleAbsence.titleAbsent", { pct }),
    ];
    if (entry.aarsag) parts.push(tLocale("scheduleAbsence.reason", { reason: entry.aarsag }));
    if (entry.editUrl) parts.push(tLocale(entry.missing ? "scheduleAbsence.clickToEdit" : "scheduleAbsence.clickToChange"));
    return parts.join(" · ");
  },
};

/** Own schedule, feature on, not remotely disabled: who the chips are for. */
function scheduleAbsenceContext(): { schoolId: string; studentId: string } | null {
  if (!(getSettings().schedule?.absence ?? true)) return null;
  if (isRemoteNative("schedule") || isRemoteNative("scheduleAbsence")) return null;
  if (!isViewingOwnPage()) return null;
  const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
  const studentId = getLoggedInUserId();
  if (!schoolId || !studentId) return null;
  return { schoolId, studentId };
}

/** Schedule surfaces that carry absence chips on this page. */
function scheduleAbsenceRoots(): HTMLElement[] {
  const roots: HTMLElement[] = [];
  const path = window.location.pathname;
  if (/skemany\.aspx|\/skema\/skema1dag\.aspx/i.test(path)) {
    const main = document.getElementById("il-original-content");
    if (main) roots.push(main);
  }
  const panel = document.getElementById("il-forside-schedule-panel");
  if (panel) roots.push(panel);
  return roots;
}

function decorateScheduleAbsence(root?: HTMLElement) {
  const roots = root ? [root] : scheduleAbsenceRoots();
  const ctx = scheduleAbsenceContext();
  const entries = ctx ? getCachedScheduleAbsence(ctx.schoolId, ctx.studentId) : null;
  for (const target of roots) {
    if (!ctx || !entries) {
      clearAbsenceChips(target);
      continue;
    }
    decorateAbsenceBricks(target, entries, scheduleAbsenceLabels, (entry) => {
      window.dispatchEvent(
        new CustomEvent(OPEN_ABSENCE_EDIT_EVENT, {
          detail: { record: toFravaerRecord(entry), schoolId: ctx.schoolId, studentId: ctx.studentId },
        }),
      );
    });
  }
}

/** One background GET when the cache is older than its refresh interval. */
function refreshScheduleAbsence() {
  const ctx = scheduleAbsenceContext();
  if (!ctx) return;
  void fetchAndCacheScheduleAbsence(ctx.schoolId, ctx.studentId).catch(() => {});
}

let scheduleAbsenceListenersBound = false;
function bindScheduleAbsenceListeners() {
  if (scheduleAbsenceListenersBound) return;
  scheduleAbsenceListenersBound = true;
  // Fresh records (background refresh, Fravær visit, saved reason).
  window.addEventListener(SCHEDULE_ABSENCE_CHANGED_EVENT, () => decorateScheduleAbsence());
  // Setting switched in this tab or hydrated from another device.
  window.addEventListener("betterlectio:scheduleAbsenceToggled", () => {
    decorateScheduleAbsence();
    refreshScheduleAbsence();
  });
}

function injectDeadlineBricks() {
  // Always remove first so toggling off / re-runs leave a clean slate.
  clearDeadlineBricks();

  if (!isViewingOwnPage()) return;

  const pathname = window.location.pathname.toLowerCase();
  if (pathname.includes("findskema.aspx")) return;

  const settings = getSettings();
  if (!(settings.schedule?.opgaveDeadlines ?? false)) return;

  // Resolve schoolId from URL
  const schoolMatch = pathname.match(/\/lectio\/(\d+)\//);
  const schoolId = schoolMatch?.[1];
  if (!schoolId) return;

  const entries = getCachedOpgaver(schoolId);
  if (!entries || entries.length === 0) return;

  if (!timeCalibration) timeCalibration = calibrateTimeMapping();
  const cal = timeCalibration ?? {
    startMinutes: 490,
    endMinutes: 1200,
    startEm: 0.636,
    emPerMin: 0.0636,
  };

  const brickHeightEm = 1.6;

  // Group entries by ISO date (local) for fast lookup.
  const byDate = new Map<string, OpgaveEntry[]>();
  for (const entry of entries) {
    if (entry.status === "afleveret") continue; // hide submitted
    const d = entry.deadline;
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let bucket = byDate.get(iso);
    if (!bucket) {
      bucket = [];
      byDate.set(iso, bucket);
    }
    bucket.push(entry);
  }

  const dateCells = document.querySelectorAll<HTMLElement>(
    "#il-original-content .s2skema td[data-date]",
  );

  dateCells.forEach((cell) => {
    const iso = cell.getAttribute("data-date");
    if (!iso) return;
    const bucket = byDate.get(iso);
    if (!bucket || bucket.length === 0) return;

    const container = cell.querySelector<HTMLElement>(".s2skemabrikcontainer");
    if (!container) return;

    const placedTimes: { entry: OpgaveEntry; topEm: number; atEdge: boolean }[] = [];
    bucket.forEach((entry) => {
      const minutes = entry.deadline.getHours() * 60 + entry.deadline.getMinutes();
      // Keep using the module-derived em/min rate past the last class —
      // the day column continues until ~20:00, and most deadlines are 21:00.
      let topEm = cal.startEm + (minutes - cal.startMinutes) * cal.emPerMin;
      let atEdge = minutes < cal.startMinutes || minutes > cal.endMinutes;

      const containerHeightEm = parseFloat(container.style.height) || 0;
      const minTop = 0;
      const maxTop = containerHeightEm > brickHeightEm
        ? containerHeightEm - brickHeightEm
        : topEm;

      if (topEm < minTop) {
        topEm = minTop;
        atEdge = true;
      } else if (containerHeightEm > brickHeightEm && topEm > maxTop) {
        topEm = maxTop;
        atEdge = true;
      }

      placedTimes.push({ entry, topEm, atEdge });
    });

    // Keep lesson text readable: full bricks only in free space, markers over lessons.
    const containerHeightEm = parseFloat(container.style.height) || 0;
    const layout = layoutDeadlines(
      placedTimes.map((p, i) => ({ key: String(i), topEm: p.topEm })),
      readLessonSpans(container),
      containerHeightEm,
      brickHeightEm,
    );
    placedTimes.forEach((p, i) => {
      const place = layout[i];
      container.appendChild(renderDeadlineBrick(p.entry, place.topEm, p.atEdge, place.mode, place.slot));
    });
  });
}

let dayNotesModeListenerBound = false;

function currentDayNotesMode(): DayNotesMode {
  const mode = getSettings().schedule?.dayNotes;
  return isDayNotesMode(mode) ? mode : "full";
}

function injectDayNotes() {
  const table = document.querySelector<HTMLElement>("#il-original-content table.s2skema");
  if (!table) return;
  enhanceDayNotes(table, currentDayNotesMode(), {
    count: (n) => (n === 1 ? tLocale("scheduleDayNotes.countOne") : tLocale("scheduleDayNotes.countMany", { count: n })),
    badgeTitle: (n) => tLocale("scheduleDayNotes.badgeTitle", { count: n }),
  });
  if (!dayNotesModeListenerBound) {
    dayNotesModeListenerBound = true;
    window.addEventListener("betterlectio:dayNotesModeChanged", () => {
      const live = document.querySelector<HTMLElement>("#il-original-content table.s2skema");
      if (live) applyDayNotesMode(live, currentDayNotesMode());
    });
  }
}

function injectScheduleColgroup() {
  const tables = document.querySelectorAll(".s2skema");
  tables.forEach((table) => {
    // Skip if colgroup already exists
    if (table.querySelector("colgroup")) return;

    // Count day columns (cells with data-date attribute in content row)
    const contentRow = table.querySelector("tr:has(td[data-date])");
    if (!contentRow) return;

    const dayColumns = contentRow.querySelectorAll("td[data-date]").length;

    // Create colgroup with proper widths
    const colgroup = document.createElement("colgroup");

    // First column (module times) - fixed narrow width
    const firstCol = document.createElement("col");
    firstCol.style.width = "3.8em";
    colgroup.appendChild(firstCol);

    // Day columns - equal distribution of remaining space
    for (let i = 0; i < dayColumns; i++) {
      const col = document.createElement("col");
      colgroup.appendChild(col);
    }

    // Insert colgroup at the beginning of the table
    table.insertBefore(colgroup, table.firstChild);
  });
}

function injectTodayButton() {
  // Find the schedule toolbar's first div (contains week nav + view buttons)
  const toolbar = document.querySelector(
    ".display-grid-skemany > .ls-std-rowblock > div",
  );
  if (!toolbar) return;

  // Don't add if already present
  if (toolbar.querySelector(".il-today-btn")) return;

  // Build the URL: current page without ?week= param (defaults to current week)
  const url = new URL(window.location.href);
  url.searchParams.delete("week");

  // Current week if no ?week= param, or if it matches the current ISO week.
  // Lectio zero-pads the week (e.g. 012027), so compare parsed values.
  const current = getIsoWeek(new Date());
  const urlWeek = parseLectioWeekParam(new URLSearchParams(window.location.search).get("week"));
  const isCurrentWeek =
    !urlWeek || (urlWeek.week === current.week && urlWeek.year === current.year);

  // Create a .buttonlink wrapper to match Lectio's view buttons
  const wrapper = document.createElement("span");
  wrapper.className = "buttonlink il-today-btn";

  const link = document.createElement("a");
  link.textContent = "I dag";

  if (isCurrentWeek) {
    link.setAttribute("disabled", "disabled");
  } else {
    link.href = url.href;
  }

  wrapper.appendChild(link);

  // Insert after the datepicker (before the first view button)
  const datepicker = toolbar.querySelector(".ls-datepicker");
  if (datepicker?.nextSibling) {
    toolbar.insertBefore(wrapper, datepicker.nextSibling);
  } else {
    toolbar.appendChild(wrapper);
  }
}

function injectScheduleToolbar() {
  const nativeToolbar = document.querySelector(
    "#il-original-content .display-grid-skemany > .ls-std-rowblock",
  );
  if (!nativeToolbar) return;

  // Parse data from the native toolbar before hiding it
  const data = parseScheduleToolbar(nativeToolbar);
  if (!data) return;

  // Hide native toolbar (keep in DOM so print commands still work)
  (nativeToolbar as HTMLElement).style.display = "none";

  // Create container and render our component
  const container = document.createElement("div");
  container.id = "il-schedule-toolbar";
  nativeToolbar.parentElement!.insertBefore(container, nativeToolbar);

  render(<ScheduleToolbar data={data} />, container);
}

function setupWeekendCollapse() {
  const tables = document.querySelectorAll<HTMLTableElement>(".s2skema");
  if (tables.length === 0) return;

  // Collect weekend column indices across all schedule tables
  let weekendIndices: number[] = [];

  tables.forEach((table) => {
    const contentRow = table.querySelector("tr:has(td[data-date])");
    if (!contentRow) return;

    const dateCells = contentRow.querySelectorAll<HTMLTableCellElement>("td[data-date]");
    dateCells.forEach((td) => {
      const dateStr = td.getAttribute("data-date");
      if (!dateStr) return;
      const day = new Date(dateStr + "T12:00:00").getDay(); // 0=Sun, 6=Sat
      if (day === 0 || day === 6) {
        weekendIndices.push(td.cellIndex);
      }
    });
  });

  // Deduplicate indices
  weekendIndices = [...new Set(weekendIndices)];

  if (weekendIndices.length === 0) return;

  // Read persisted state (default: collapsed)
  const weekendCollapsedKey = "bl-weekend-collapsed";
  const legacyWeekendCollapsedKey = "il-weekend-collapsed";
  const stored =
    localStorage.getItem(weekendCollapsedKey) ??
    localStorage.getItem(legacyWeekendCollapsedKey);
  if (!localStorage.getItem(weekendCollapsedKey) && stored !== null) {
    localStorage.setItem(weekendCollapsedKey, stored);
  }
  // Default: collapsed, unless the weekend actually has activities (Lectio
  // 24.092 can render 7-day weeks, e.g. weekend exams) and the user has never
  // chosen explicitly.
  // All-day activities and day notes in the info row count too.
  const weekendHasBricks = Array.from(tables).some((table) =>
    Array.from(table.querySelectorAll<HTMLTableCellElement>("td[data-date], td.s2infoHeader")).some(
      (td) =>
        weekendIndices.includes(td.cellIndex) &&
        !!td.querySelector(td.hasAttribute("data-date") ? ".s2skemabrik.s2bgbox" : "a.s2skemabrik"),
    ),
  );
  let isCollapsed = stored !== null ? stored !== "false" : !weekendHasBricks;

  function applyState() {
    tables.forEach((table) => {
      table.classList.toggle("il-weekend-collapsed", isCollapsed);

      const colgroup = table.querySelector("colgroup");
      if (!colgroup) return;
      const cols = colgroup.querySelectorAll("col");
      weekendIndices.forEach((idx) => {
        if (cols[idx]) {
          cols[idx].setAttribute("data-il-weekend", isCollapsed ? "collapsed" : "expanded");
        }
      });
    });
  }

  function toggle() {
    isCollapsed = !isCollapsed;
    localStorage.setItem(weekendCollapsedKey, String(isCollapsed));
    applyState();
  }

  // Mark all weekend cells, colgroup cols, and make day headers clickable
  tables.forEach((table) => {
    const colgroup = table.querySelector("colgroup");
    if (!colgroup) return;

    // Mark all cells in weekend columns
    const rows = table.querySelectorAll("tr");
    rows.forEach((row) => {
      weekendIndices.forEach((idx) => {
        const cell = row.children[idx] as HTMLTableCellElement | undefined;
        if (!cell) return;
        cell.classList.add("il-weekend-col");

        // For day header row, set abbreviated label and make clickable
        if (row.classList.contains("s2dayHeader")) {
          const text = cell.textContent?.trim() || "";
          // "Lørdag (7/3)" → "Lør" ; "Søndag (8/3)" → "Søn"
          const abbrev = text.slice(0, 3);
          cell.setAttribute("data-il-weekend-abbrev", abbrev);
          if (!cell.hasAttribute("data-il-weekend-toggle")) {
            cell.addEventListener("click", toggle);
            cell.setAttribute("data-il-weekend-toggle", "1");
          }
        }
      });
    });
  });

  // Apply initial state
  applyState();
}

function cleanUpModuleLabels() {
  const moduleInfos = document.querySelectorAll<HTMLElement>(
    "#il-original-content .s2module-info",
  );

  moduleInfos.forEach((info) => {
    const innerDiv = info.querySelector<HTMLElement>("div");
    if (!innerDiv) return;

    // Extract times from text like "1. modul\n8:10 - 9:50"
    const text = innerDiv.textContent || "";
    const timeMatch = text.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
    if (!timeMatch) return;

    const startTime = timeMatch[1];
    const endTime = timeMatch[2];

    // Get the matching module-bg height for this module
    const top = info.style.top;
    const container = info.parentElement;
    const matchingBg = container?.querySelector<HTMLElement>(
      `.s2module-bg[style*="top:${top}"], .s2module-bg[style*="top: ${top}"]`,
    );
    const bgHeight = matchingBg?.style.height || "6.364em";

    // Set height on module-info to match the module-bg
    info.style.height = bgHeight;

    // Replace inner content with start/end times
    innerDiv.style.cssText =
      "display:flex;flex-direction:column;justify-content:space-between;height:117%;padding:0.15em 0.35em 0;box-sizing:border-box;";
    innerDiv.innerHTML = `<span class="il-module-time">${startTime}</span><span class="il-module-time il-module-time-end">${endTime}</span>`;
  });
}

/**
 * Weeks with evening events make Lectio's columns taller than the last module,
 * but the time column only labels modules. Add whole-hour marks for the
 * extension (19:00, 20:00, …) on the same linear em scale, and hide Lectio's
 * lone end-of-day mark in that column since the marks replace it.
 */
function addExtendedHourMarks() {
  document
    .querySelectorAll<HTMLElement>("#il-original-content .s2skema td:first-child .s2skemabrikcontainer")
    .forEach(applyExtendedHourMarks);
}

/**
 * Lay out overlapping bricks side-by-side at equal widths within a single container.
 */
function layoutOverlappingBricksInContainer(container: HTMLElement) {
  // A re-layout (hidden holds changed) starts from the widths we found.
  container.querySelectorAll<HTMLElement>(".s2skemabrik.s2bgbox[data-bl-orig-layout]").forEach((brick) => {
    try {
      const orig = JSON.parse(brick.dataset.blOrigLayout ?? "{}") as { width?: string; maxWidth?: string; left?: string };
      brick.style.width = orig.width ?? "";
      brick.style.maxWidth = orig.maxWidth ?? "";
      brick.style.left = orig.left ?? "";
    } catch { /* keep current */ }
    brick.classList.remove("il-narrow");
  });

  const bricks = Array.from(
    container.querySelectorAll<HTMLElement>(".s2skemabrik.s2bgbox"),
  ).filter((b) => b.style.display !== "none" && !b.classList.contains("bl-hold-hidden"));

  if (bricks.length < 2) return;

  // Parse each brick's vertical extent
  const parsed = bricks.map((brick) => {
    const top = parseFloat(brick.style.top) || 0;
    const height = parseFloat(brick.style.height) || 0;
    return { brick, top, bottom: top + height };
  });

  // Build overlap groups using interval overlap detection
  // A brick overlaps another if their vertical ranges intersect
  const visited = new Set<number>();
  const groups: (typeof parsed)[] = [];

  for (let i = 0; i < parsed.length; i++) {
    if (visited.has(i)) continue;

    const group = [parsed[i]];
    visited.add(i);

    // Find all bricks that overlap with any brick in this group
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < parsed.length; j++) {
        if (visited.has(j)) continue;
        const b = parsed[j];
        const overlaps = group.some(
          (g) => b.top < g.bottom && b.bottom > g.top,
        );
        if (overlaps) {
          group.push(b);
          visited.add(j);
          changed = true;
        }
      }
    }

    if (group.length > 1) {
      groups.push(group);
    }
  }

  // Layout each overlap group using greedy column assignment
  // so non-overlapping bricks within the same group can share a column
  for (const group of groups) {
    // Sort by top position so we assign columns top-to-bottom
    group.sort((a, b) => a.top - b.top || a.bottom - b.bottom);

    // Greedy interval graph coloring: assign each brick the lowest
    // column that doesn't conflict with any overlapping brick
    const columns: number[] = new Array(group.length);
    for (let i = 0; i < group.length; i++) {
      const usedCols = new Set<number>();
      for (let j = 0; j < i; j++) {
        // Check if brick j overlaps brick i
        if (group[j].bottom > group[i].top && group[j].top < group[i].bottom) {
          usedCols.add(columns[j]);
        }
      }
      // Find lowest available column
      let col = 0;
      while (usedCols.has(col)) col++;
      columns[i] = col;
    }

    const numCols = Math.max(...columns) + 1;
    // Share the column's inner width (0.55em margin each side) with a thin
    // 0.3em gutter between side-by-side bricks instead of a full 1.1em each,
    // so overlapping bricks keep as much room as possible.
    const gutterEm = 0.3;
    const slot = `((100% - 1.1em - ${(numCols - 1) * gutterEm}em) / ${numCols})`;
    for (let i = 0; i < group.length; i++) {
      const { brick } = group[i];
      if (!brick.dataset.blOrigLayout) {
        brick.dataset.blOrigLayout = JSON.stringify({
          width: brick.style.width,
          maxWidth: brick.style.maxWidth,
          left: brick.style.left,
        });
      }
      brick.style.width = `calc(${slot})`;
      brick.style.maxWidth = `calc(${slot})`;
      brick.style.left = `calc(0.55em + ${columns[i]} * (${slot} + ${gutterEm}em))`;
      brick.classList.add("il-narrow");
    }
  }
}

/**
 * Detect overlapping schedule bricks and lay them out side-by-side at half width.
 * Runs after mergeReplacedBricks so hidden cancelled bricks are excluded.
 */
function layoutOverlappingBricks() {
  const containers = document.querySelectorAll<HTMLElement>(
    "#il-original-content .s2skemabrikcontainer",
  );
  containers.forEach(layoutOverlappingBricksInContainer);
}

/** Re-run the overlap layout on the week grid (hidden holds changed). */
function relayoutOverlappingBricks() {
  document
    .querySelectorAll<HTMLElement>("#il-original-content .s2skema td[data-date] .s2skemabrikcontainer")
    .forEach(layoutOverlappingBricksInContainer);
}

/**
 * Find cancelled+replacement brick pairs in the same time slot and merge them.
 * The cancelled brick is hidden, the replacement expands to full width,
 * and a subtle note shows what was replaced.
 */
function mergeReplacedBricks() {
  const containers = document.querySelectorAll<HTMLElement>(
    "#il-original-content .s2skemabrikcontainer",
  );

  containers.forEach((container) => {
    const bricks = Array.from(
      container.querySelectorAll<HTMLElement>(".s2skemabrik.s2bgbox"),
    );

    // Group bricks by their top position (same time slot)
    const byTop = new Map<string, HTMLElement[]>();
    for (const brick of bricks) {
      const top = brick.style.top;
      if (!top) continue;
      const group = byTop.get(top) || [];
      group.push(brick);
      byTop.set(top, group);
    }

    for (const [, group] of byTop) {
      if (group.length !== 2) continue;

      const cancelled = group.find((b) => b.classList.contains("s2cancelled"));
      const replacement = group.find(
        (b) => !b.classList.contains("s2cancelled"),
      );

      if (!cancelled || !replacement) continue;

      // Extract subject info from the cancelled brick
      const cancelledHold = cancelled.querySelector<HTMLElement>(
        'span[data-lectiocontextcard^="HE"]',
      );
      const cancelledCode =
        cancelledHold?.getAttribute("title") ||
        cancelledHold?.textContent?.trim() ||
        "";
      const cancelledName = cancelledCode
        ? (!isViewingOwnPage() ? getFullHoldDisplayName(cancelledCode) : getHoldDisplayName(cancelledCode))
        : "";

      // Hide the cancelled brick
      cancelled.style.display = "none";

      // Expand replacement to full width
      replacement.style.width = "calc(100% - 1.1em)";
      replacement.style.left = "0.55em";

      // Store info for the enhancement pass
      replacement.dataset.replacesName =
        cancelledName !== cancelledCode ? cancelledName : "";
      replacement.dataset.replacesCode = cancelledCode;
    }
  });
}

function enhanceScheduleBricks() {
  const bricks = document.querySelectorAll<HTMLElement>(
    "#il-original-content .s2skemabrik.s2bgbox",
  );
  const subjectColorsEnabled = getSettings().schedule?.subjectColors ?? false;

  bricks.forEach((brick) => {
    // Skip bricks hidden by merge (cancelled bricks absorbed into replacements)
    if (brick.style.display === "none") return;

    const innerContainer = brick.querySelector<HTMLElement>(
      ".s2skemabrikInnerContainer",
    );
    if (!innerContainer || innerContainer.classList.contains("il-enhanced"))
      return;

    const content = innerContainer.querySelector<HTMLElement>(
      ".s2skemabrikcontent",
    );
    if (!content) return;

    // Detect narrow bricks (side-by-side overlap) — set by layoutOverlappingBricks()
    // or from inline width for forside bricks not processed by the overlap layout
    if (!brick.classList.contains("il-narrow")) {
      const inlineWidth = brick.style.width;
      if (inlineWidth && parseFloat(inlineWidth) < 8) {
        brick.classList.add("il-narrow");
      }
    }

    const timeline = innerContainer.querySelector<HTMLElement>(".s2timeline");
    const icons = innerContainer.querySelector<HTMLElement>(
      ".s2skemabrikIcons",
    );
    const parts = parseBrickParts(content, brick.getAttribute("data-tooltip") ?? "");

    // Colour follows the first hold (title attr keeps the original code).
    const firstHold = parts.holdEls[0];
    const holdCode =
      firstHold?.getAttribute("title") || firstHold?.textContent?.trim() || "";

    // Apply hold color as CSS custom property
    let hue: number;
    if (brick.classList.contains("s2bgboxeksamen")) {
      // Exam bricks always render yellow, like Lectio's native exam color
      hue = EXAM_BRICK_HUE;
    } else if (!subjectColorsEnabled) {
      brick.classList.add('il-no-subject-colors');
      if (brick.classList.contains('s2cancelled')) {
        hue = 25;
      } else if (brick.classList.contains('s2changed')) {
        hue = 145;
      } else {
        hue = 265;
      }
    } else {
      hue = holdCode ? getHoldHue(holdCode) : 265;
    }
    brick.style.setProperty("--brick-hue", String(hue));

    // Lectio's own title ("Prøve", "Ekskursion", "Omlagt…") leads when it
    // exists; holds, teachers and status follow. See lib/schedule-brick.ts.
    const replacesCode = brick.dataset.replacesCode;
    renderEnhancedBrick(brick, innerContainer, parts, {
      holdName: (code) => (!isViewingOwnPage() ? getFullHoldDisplayName(code) : getHoldDisplayName(code)),
      timeline,
      icons,
      replacesName: replacesCode ? brick.dataset.replacesName || replacesCode : undefined,
    });
  });
}

function injectFindSkemaPage(schoolId: string) {
  trackFeatureUsed("findskema", { school_id: schoolId });

  // Add body class for FindSkema-specific CSS
  document.body.classList.add("il-findskema");

  // Find the content container
  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  // Get search type from URL (e.g., ?type=lokale)
  const urlParams = new URLSearchParams(window.location.search);
  const searchType = urlParams.get("type") as
    | "elev"
    | "laerer"
    | "stamklasse"
    | "lokale"
    | "ressource"
    | "hold"
    | "gruppe"
    | undefined;

  // Create container for our FindSkema page
  const findSkemaContainer = document.createElement("div");
  findSkemaContainer.id = "il-findskema-page";

  // Insert at the beginning of the content container
  contentContainer.insertBefore(
    findSkemaContainer,
    contentContainer.firstChild,
  );

  // Render the FindSkema page component
  renderPage(
    "findskema",
    <FindSkemaPage schoolId={schoolId} searchType={searchType || "elev"} />,
    findSkemaContainer,
  );

  console.log(
    "[BetterLectio] FindSkema page injected with type:",
    searchType || "elev",
  );
}

function injectForsideGreeting(schoolId: string) {
  trackFeatureUsed("forside_dashboard", { school_id: schoolId });

  // Parse the native cards first and check the health contract before
  // touching the DOM, so a failure leaves native Lectio untouched.
  const forsideCards = parseForsideCards();
  checkParsedPage("forside", checkForside(document, forsideCards),
    forsideCards.aktuelInfo.length + forsideCards.lektier.length + forsideCards.opgaver.length + forsideCards.beskeder.length);

  // Add body class for forside-specific CSS
  document.body.classList.add("il-forside");

  // Find the content container
  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  // Create container for the greeting
  const greetingContainer = document.createElement("div");
  greetingContainer.id = "il-forside-greeting";

  // Insert at the beginning of the content container
  contentContainer.insertBefore(greetingContainer, contentContainer.firstChild);

  // Render the greeting component
  render(<ForsideGreeting schoolId={schoolId} />, greetingContainer);

  // Parse data from the 4 native cards before hiding them
  injectForsideDashboard(schoolId, contentContainer, forsideCards);

  // Hide native schedule island and inject side panel with full schedule
  enhanceForsideSchedule(schoolId);

  // Apply masonry layout to remaining dashboard cards
  applyMasonryLayout();

  console.log("[BetterLectio] Forside greeting injected");
}

/** IDs of the 4 specific forside cards to parse and replace */
const FORSIDE_CARD_IDS = [
  's_m_Content_Content_AktuelInformationIsland_pa',
  's_m_Content_Content_LektierIsland_pa',
  's_m_Content_Content_ElevOpgaveAfleveringerIsland_pa',
  's_m_Content_Content_kommIsland_pa',
] as const;

function parseForsideCards() {
  // Aktuel Information
  const aktuelIsland = document.getElementById('s_m_Content_Content_AktuelInformationIsland_pa');
  const aktuelInfo = aktuelIsland ? parseAktuelInfo(aktuelIsland) : [];

  // Lektier
  const lektierIsland = document.getElementById('s_m_Content_Content_LektierIsland_pa');
  const lektier = lektierIsland ? parseLektier(lektierIsland) : [];

  // Opgaver
  const opgaverIsland = document.getElementById('s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa');
  const opgaver = opgaverIsland ? parseForsideOpgaver(opgaverIsland) : [];

  // Beskeder
  const beskederIsland = document.getElementById('s_m_Content_Content_kommIsland_pa');
  const { entries: beskeder, unreadCount } = beskederIsland
    ? parseBeskeder(beskederIsland)
    : { entries: [], unreadCount: 0 };

  return { aktuelInfo, lektier, opgaver, beskeder, unreadCount };
}

function injectForsideDashboard(
  schoolId: string,
  contentContainer: HTMLElement,
  { aktuelInfo, lektier, opgaver, beskeder, unreadCount }: ReturnType<typeof parseForsideCards>,
) {
  const holdGroups = parseHoldGroupLinks(document, window.location.href);

  // Parse any other (unsupported) native dashboard islands so they can be
  // re-rendered into the same dashboard layout with consistent styling.
  // Exclude the 4 we have custom versions for + the schedule island
  // (rendered in a side panel) + holdgruppe (different shape, hidden via CSS).
  const extras = parseGenericIslands(document, [
    ...FORSIDE_CARD_IDS,
    's_m_Content_Content_skemaIsland_pa',
    's_m_Content_Content_holdgruppeIsland_pa',
  ]);

  // ── Hide ONLY these 4 specific cards ──
  for (const id of FORSIDE_CARD_IDS) {
    const islandContent = document.getElementById(id);
    if (islandContent) {
      const island = islandContent.closest<HTMLElement>('.lf-island');
      if (island) {
        island.style.display = 'none';
        island.setAttribute('data-il-hidden-by-redesign', '');
      }
    }
  }

  // Hide the native versions of the extras now that we own their rendering.
  for (const extra of extras) {
    if (!extra.id) continue;
    const islandContent = document.getElementById(extra.id);
    if (islandContent) {
      const island = islandContent.closest<HTMLElement>('.lf-island');
      if (island) {
        island.style.display = 'none';
        island.setAttribute('data-il-hidden-by-redesign', '');
      }
    }
  }

  // ── Inject redesigned dashboard ──
  const dashboardContainer = document.createElement("div");
  dashboardContainer.id = "il-forside-dashboard";

  // Insert after the greeting
  const greeting = document.getElementById("il-forside-greeting");
  if (greeting?.nextSibling) {
    contentContainer.insertBefore(dashboardContainer, greeting.nextSibling);
  } else {
    contentContainer.appendChild(dashboardContainer);
  }

  render(
    <ForsideDashboard
      aktuelInfo={aktuelInfo}
      lektier={lektier}
      opgaver={opgaver}
      beskeder={beskeder}
      unreadCount={unreadCount}
      schoolId={schoolId}
      extras={extras}
      holdGroups={holdGroups}
    />,
    dashboardContainer,
  );
}

function enhanceForsideSchedule(schoolId: string) {
  // Hide the native schedule island from the masonry layout
  const islandContent = document.getElementById('s_m_Content_Content_skemaIsland_pa');
  if (islandContent) {
    const island = islandContent.closest<HTMLElement>('.lf-island');
    if (island) {
      island.style.display = 'none';
    }
  }

  // Own the forside's page-level layout inside the scroll container. Appending
  // the panel beside #il-lectio-content only worked in sidebar mode because
  // SidebarInset happens to be a row; the horizontal shell is a column and
  // therefore placed the schedule below the dashboard.
  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const layoutShell = document.createElement("div");
  layoutShell.id = "il-forside-layout";

  const mainColumn = document.createElement("div");
  mainColumn.id = "il-forside-main";

  while (contentContainer.firstChild) {
    mainColumn.appendChild(contentContainer.firstChild);
  }

  layoutShell.appendChild(mainColumn);
  contentContainer.appendChild(layoutShell);

  const panel = document.createElement("div");
  panel.id = "il-forside-schedule-panel";
  // Hidden below md until the week is rendered; then `placePanel` puts it
  // after the greeting there (one-day compact panel) instead of hiding it.
  panel.className = "flex min-w-0 flex-col overflow-hidden max-md:hidden";
  // Inner card with rounding and border
  const inner = document.createElement("div");
  inner.className = "il-forside-schedule-card flex flex-1 flex-col overflow-hidden border border-border bg-card";
  panel.appendChild(inner);
  layoutShell.appendChild(panel);

  // Fetch schedule from SkemaNy.aspx and render the panel. The fetched week
  // also feeds the schedule parser health run (parser_run page `skema`).
  const panelOwner = scheduleOwnerFor("", getCachedProfile()?.studentId);
  const measurePanelWeek = panelOwner && !isRemoteNative("scheduleHealth")
    ? (doc: Document) => { void whenIdle().then(() => measureSchedule(doc, panelOwner, "skema:forside")); }
    : undefined;
  fetchScheduleWeek(schoolId, undefined, { onDocument: measurePanelWeek }).then((weekData) => {
    if (!weekData || weekData.days.length === 0) return;

    const enhanceBricks = (container: HTMLElement) => {
      // Layout overlapping bricks side-by-side before enhancing
      container.querySelectorAll<HTMLElement>('.s2skemabrikcontainer').forEach(layoutOverlappingBricksInContainer);
      // If the container itself holds bricks directly (no sub-containers)
      if (container.querySelector('.s2skemabrik.s2bgbox') && !container.querySelector('.s2skemabrikcontainer')) {
        layoutOverlappingBricksInContainer(container);
      }

      container.querySelectorAll<HTMLElement>('.s2skemabrik.s2bgbox').forEach((brick) => {
        if (brick.style.display === 'none') return;

        const innerContainer = brick.querySelector<HTMLElement>('.s2skemabrikInnerContainer');
        if (!innerContainer || innerContainer.classList.contains('il-enhanced')) return;

        const content = innerContainer.querySelector<HTMLElement>('.s2skemabrikcontent');
        if (!content) return;

        // Detect narrow bricks
        const inlineWidth = brick.style.width;
        if (inlineWidth && parseFloat(inlineWidth) < 8) {
          brick.classList.add('il-narrow');
        }

        const icons = innerContainer.querySelector<HTMLElement>('.s2skemabrikIcons');
        const parts = parseBrickParts(content, brick.getAttribute('data-tooltip') ?? '');
        const firstHold = parts.holdEls[0];
        const holdCode = firstHold?.getAttribute('title') || firstHold?.textContent?.trim() || '';

        // Apply hold color (exam bricks always render yellow)
        const hue = brick.classList.contains('s2bgboxeksamen')
          ? EXAM_BRICK_HUE
          : holdCode
            ? getHoldHue(holdCode)
            : 265;
        brick.style.setProperty('--brick-hue', String(hue));

        renderEnhancedBrick(brick, innerContainer, parts, {
          holdName: getHoldDisplayName,
          icons,
        });
      });

      // Intercept brick clicks for activity modal / privat aftale dialog
      container.querySelectorAll<HTMLAnchorElement>('.s2skemabrik.s2bgbox[href]').forEach((brick) => {
        brick.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const href = brick.getAttribute('href') || '';
          const fullUrl = href.startsWith('/') ? `${window.location.origin}${href}` : href;

          // Route private appointment bricks to the PA dialog
          try {
            const parsed = new URL(fullUrl);
            if (isPrivatAftaleUrl(parsed)) {
              window.dispatchEvent(
                new CustomEvent('betterlectio:openPrivatAftale', {
                  detail: { url: fullUrl },
                }),
              );
              return;
            }
            // Exam bricks (s2bgboxeksamen) and other non-activity bricks link
            // to proevehold.aspx etc. — let those navigate normally.
            if (!isActivityDetailUrl(parsed)) {
              window.location.href = fullUrl;
              return;
            }
          } catch { /* fall through to activity modal */ }

          window.dispatchEvent(
            new CustomEvent('betterlectio:openActivityModal', {
              detail: { url: fullUrl },
            }),
          );
        });
      });

      // Scan holds, replace teacher initials, init hovercards
      scanDOMForHolds(container);
      initBrickTooltips(container);
      safeStep("scheduleAbsence", () => {
        decorateScheduleAbsence(container);
        refreshScheduleAbsence();
        bindScheduleAbsenceListeners();
      }, ["schedule"]);
      loadTeacherNames(schoolId).then(cache => {
        if (!cache) return;
        replaceTeacherInitialsInDOM(cache, container);
      });
    };

    const scheduleSettings = getSettings().schedule || {};
    const showTimeIndicator = scheduleSettings.currentTimeIndicator ?? true;
    const showTimeLabel = scheduleSettings.currentTimeLabel ?? false;

    const renderTarget = panel.querySelector('.rounded-2xl') || panel;
    render(
      <ForsideSchedulePanel
        initialWeekData={weekData}
        schoolId={schoolId}
        onBricksInjected={enhanceBricks}
        showTimeIndicator={showTimeIndicator}
        showTimeLabel={showTimeLabel}
      />,
      renderTarget,
    );

    // Narrow screens: the same panel (same week fetch) in the main column's
    // normal flow right after the greeting; wide screens keep the side column.
    const compactQuery = typeof window.matchMedia === "function" ? window.matchMedia(FORSIDE_COMPACT_QUERY) : null;
    const placePanel = () => {
      if (compactQuery?.matches) {
        const greeting = document.getElementById("il-forside-greeting");
        if (greeting && greeting.parentElement === mainColumn) {
          if (greeting.nextElementSibling !== panel) greeting.after(panel);
        } else if (mainColumn.firstElementChild !== panel) {
          mainColumn.prepend(panel);
        }
        panel.classList.add("il-forside-schedule-compact");
      } else {
        if (panel.parentElement !== layoutShell || layoutShell.lastElementChild !== panel) layoutShell.appendChild(panel);
        panel.classList.remove("il-forside-schedule-compact");
      }
    };
    placePanel();
    panel.classList.remove("max-md:hidden");
    compactQuery?.addEventListener("change", placePanel);

  });
}

function applyMasonryLayout() {
  // Delay to ensure CSS has been applied and container has proper width
  setTimeout(() => {
    const container = document.querySelector(
      "#il-original-content .ls-std-island-layout-ltr",
    ) as HTMLElement;
    if (!container) return;

    // Get all cards (they're inside column wrappers with display: contents)
    const cards = Array.from(
      container.querySelectorAll(".lf-island"),
    ) as HTMLElement[];
    if (cards.length === 0) return;

    const layoutMasonry = () => {
      // Only cards that are still shown: the redesign hides the islands it
      // re-renders, and counting them (0 px + gap each) used to leave an empty
      // ~60 px block behind, visible as a grey band in dark mode.
      const visibleCards = cards.filter(
        (card) => card.style.display !== "none" && getComputedStyle(card).display !== "none",
      );
      if (visibleCards.length === 0) {
        container.style.setProperty("height", "0px", "important");
        container.style.setProperty("width", "100%", "important");
        container.style.marginTop = "0";
        return;
      }
      container.style.marginTop = "1rem";

      // Lay out within the column the container actually lives in (the
      // forside main column), not the whole scroll container — that made the
      // block overflow underneath the schedule panel.
      const containerWidth = container.parentElement?.clientWidth || container.clientWidth;
      const gap = 16; // 1rem
      const minCardWidth = 280; // Minimum card width before reducing columns

      // Calculate number of columns based on container width
      let numColumns = Math.floor(
        (containerWidth + gap) / (minCardWidth + gap),
      );
      numColumns = Math.max(1, Math.min(numColumns, 3)); // Between 1 and 3 columns

      // For very narrow screens, force single column if width is less than 600px
      if (containerWidth < 600) {
        numColumns = 1;
      } else if (containerWidth < 900) {
        numColumns = Math.min(numColumns, 2);
      }

      const cardWidth = (containerWidth - (numColumns - 1) * gap) / numColumns;

      // Set container width explicitly to match the calculated width
      // Use setProperty with !important to override any CSS rules
      container.style.setProperty("width", `${containerWidth}px`, "important");

      // Track the height of each column
      const columnHeights = new Array(numColumns).fill(0);
      const cardHeights: number[] = [];

      // First pass: apply size styles and measure once to avoid layout thrash.
      visibleCards.forEach((card) => {
        card.style.position = "absolute";
        card.style.width = `${cardWidth}px`;
        card.style.left = "0px";
        card.style.top = "0px";
      });
      visibleCards.forEach((card) => {
        cardHeights.push(card.offsetHeight);
      });

      visibleCards.forEach((card, idx) => {
        // Find the shortest column
        const shortestColumn = columnHeights.indexOf(
          Math.min(...columnHeights),
        );

        // Position the card
        card.style.left = `${shortestColumn * (cardWidth + gap)}px`;
        card.style.top = `${columnHeights[shortestColumn]}px`;

        // Update the column height
        columnHeights[shortestColumn] += cardHeights[idx] + gap;
      });

      // Set container height to tallest column
      container.style.setProperty(
        "height",
        `${Math.max(...columnHeights)}px`,
        "important",
      );

    };

    // Make container relative for absolute positioning
    container.style.position = "relative";

    // Initial layout after a frame to ensure styles are applied
    requestAnimationFrame(() => {
      layoutMasonry();
    });

    // Relayout on resize - observe the scroll container for width changes
    const scrollContainer = document.getElementById("il-lectio-content");
    if (scrollContainer) {
      masonryResizeObserver?.disconnect();
      masonryResizeObserver = new ResizeObserver(() => {
        layoutMasonry();
      });
      masonryResizeObserver.observe(scrollContainer);
    }

    // Relayout when card content changes (e.g. async-fetched missing assignments)
    if (masonryRelayoutHandler) {
      window.removeEventListener('betterlectio:relayoutMasonry', masonryRelayoutHandler);
    }
    masonryRelayoutHandler = () => layoutMasonry();
    window.addEventListener('betterlectio:relayoutMasonry', masonryRelayoutHandler);
  }, 50);
}

function injectViewingScheduleHeader(schoolId: string) {
  trackFeatureUsed("profile_page", { school_id: schoolId });

  const viewedEntity = extractViewedEntity();
  if (!viewedEntity) return;

  // Find the content container
  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  // Create container for the header
  const headerContainer = document.createElement("div");
  headerContainer.id = "il-viewing-schedule-header";

  // Insert at the beginning of the content container
  contentContainer.insertBefore(headerContainer, contentContainer.firstChild);

  // Use ProfilePage for students only, ViewingScheduleHeader for teachers and other types
  const isPersonType =
    viewedEntity.type === "student";

  const renderHeader = (headerName: string) => {
    if (isPersonType) {
      render(
        <ProfilePage
          name={headerName}
          subtitle={viewedEntity.subtitle}
          pictureUrl={viewedEntity.pictureUrl}
          type={viewedEntity.type}
          schoolId={schoolId}
          entityId={viewedEntity.id}
        />,
        headerContainer,
      );
    } else {
      render(
        <ViewingScheduleHeader
          name={headerName}
          subtitle={viewedEntity.subtitle}
          pictureUrl={viewedEntity.pictureUrl}
          type={viewedEntity.type}
          schoolId={schoolId}
          entityId={viewedEntity.id}
        />,
        headerContainer,
      );
    }
  };

  // Render immediately with extracted name, then refine teacher names from cache.
  renderHeader(viewedEntity.name);

  if (viewedEntity.type === "teacher") {
    loadTeacherNames(schoolId).then((cache) => {
      const teacherName = cache?.byId[viewedEntity.id]?.fullName;
      if (teacherName && teacherName !== viewedEntity.name) {
        renderHeader(shortenTeacherDisplayName(teacherName));
      }
    });
  }

  console.log(
    "[BetterLectio] Viewing schedule header injected for",
    viewedEntity.type,
  );
}

function injectMembersPage(schoolId: string) {
  trackFeatureUsed("members_page", { school_id: schoolId });

  const url = new URL(window.location.href);
  const reportType = url.searchParams.get("reporttype");

  // Redirect to withpics format if not already there (gives us pictures in the table)
  if (reportType !== "withpics") {
    url.searchParams.set("reporttype", "withpics");
    window.location.replace(url.toString());
    return;
  }

  // Parse members from the existing table
  const members = parseMembersFromDOM();
  checkParsedPage("members", checkMembers(document, members), members.length);
  if (members.length === 0) {
    console.log("[BetterLectio] No members found on page");
    return;
  }

  // Find the content container
  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const editGroupUrl = getGroupEditUrl(document, window.location.href);

  // Create container for our members page
  const membersContainer = document.createElement("div");
  membersContainer.id = "il-members-page";

  // Append to content container (after the viewing header if present)
  contentContainer.appendChild(membersContainer);

  // Add class to hide the original Lectio content
  document.body.classList.add("il-members-page-active");

  // Render the members page component
  renderPage(
    "members",
    <MembersPage schoolId={schoolId} members={members} editGroupUrl={editGroupUrl} />,
    membersContainer,
  );

  console.log(
    "[BetterLectio] Members page injected with",
    members.length,
    "members",
  );
}

/**
 * On a native "Åbn i Lectio" page: tell the flow whether the student leaves
 * through a postback (Lectio's __doPostBack fills __EVENTTARGET; submit
 * buttons fire "submit") or through a plain navigation, which ends it.
 */
function watchNativeFlowExit() {
  let submitted = false;
  document.addEventListener(
    "submit",
    (event) => {
      submitted = true;
      // A handler that cancels the submit (validation) means no postback.
      setTimeout(() => {
        if (event.defaultPrevented) submitted = false;
      }, 0);
    },
    true,
  );
  window.addEventListener(
    "pagehide",
    () => {
      const target = document.querySelector<HTMLInputElement>('input[name="__EVENTTARGET"]')?.value ?? "";
      leaveNativeFlow(submitted || target.trim() !== "");
    },
    { once: true },
  );
}

/**
 * The native page as Lectio served it, without our shell: a detached copy of
 * #il-original-content, so parsing never sees our own DOM.
 */
function nativeDocumentSnapshot(): Document {
  const root = document.getElementById("il-original-content");
  if (!root) return document;
  const snapshot = document.implementation.createHTMLDocument("");
  snapshot.body.appendChild(snapshot.importNode(root, true));
  return snapshot;
}

function injectElevAfleveringPage(schoolId: string) {
  trackFeatureUsed("elevaflevering_page", { school_id: schoolId });
  // First paint from this document (no extra GET); a page we cannot read
  // throws `elevaflevering_parse` and safeInject keeps native Lectio.
  const detail = parseElevAfleveringDocument(nativeDocumentSnapshot(), window.location.href);

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;
  const container = document.createElement("div");
  container.id = "il-elevaflevering-page";
  contentContainer.appendChild(container);
  document.body.classList.add("il-elevaflevering-page-active");
  renderPage("elevaflevering", <ElevAfleveringPage detail={detail} schoolId={schoolId} />, container);
}

function injectBeskederPage(schoolId: string) {
  // Older versions handed compose over between pages through sessionStorage
  // and auto-posted Lectio's new-message/add-recipient postbacks on the list
  // page. Compose is a plain GET of ?type=nybesked[&sendids=] now: nothing is
  // ever posted on load, the old keys are only cleared.
  clearLegacyComposeKeys();

  const state = isThreadViewState() ? "thread" : isComposeState() ? "compose" : "list";
  if (state === "thread") {
    trackFeatureUsed("beskeder_thread", { school_id: schoolId });
    const data = parseThreadFromDOM();
    checkParsedPage("beskeder-thread", checkBeskederThread(document, data), data.messages.length);
  } else if (state === "compose") {
    trackFeatureUsed("beskeder_compose", { school_id: schoolId });
    if (!parseComposeFromDOM()) {
      // Lectio's compose form is not what we expect: show it natively.
      throw new Error("beskeder_compose_unparsed");
    }
  } else {
    trackFeatureUsed("beskeder_list", { school_id: schoolId });
    const data = parseBeskederFromDOM();
    checkParsedPage("beskeder", checkBeskeder(document, data), data.threads.length);
  }

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;
  const container = document.createElement("div");
  container.id = "il-beskeder-app";
  contentContainer.appendChild(container);
  document.body.classList.add("il-beskeder-page-active");

  // The app works on a detached copy of Lectio's page: our own UI never ends
  // up in the document whose form we post, and the live form stays untouched.
  const initialDoc = document.cloneNode(true) as Document;
  const settings = getSettings();
  renderPage(
    state === "thread" ? "beskeder-thread" : state === "compose" ? "beskeder-compose" : "beskeder",
    <BeskederApp
      schoolId={schoolId}
      initialDoc={initialDoc}
      initialUrl={window.location.href}
      spa={!isRemoteNative("beskeder-spa")}
      autoRedirect={settings.behavior.messagesAutoRedirect ?? true}
    />,
    container,
  );
}

function injectLektierPage(_schoolId: string) {
  trackFeatureUsed("lektier_page");

  const entries = parseLektierFromDOM();
  checkParsedPage("lektier", checkLektier(document, entries), entries.length);

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const lektierContainer = document.createElement("div");
  lektierContainer.id = "il-lektier-page";
  contentContainer.appendChild(lektierContainer);

  document.body.classList.add("il-lektier-page-active");

  renderPage("lektier", <LektierPage entries={entries} />, lektierContainer);

  if (entries.length === 0) {
    console.log("[BetterLectio] Lektier page injected in empty state");
  } else {
    console.log(
      "[BetterLectio] Lektier page injected with",
      entries.length,
      "entries",
    );
  }
}

async function injectOpgaverPage(schoolId: string) {
  trackFeatureUsed("opgaver_page", { school_id: schoolId });

  const initialEntries = parseOpgaverFromDOM();
  checkParsedPage("opgaver", checkOpgaver(document, initialEntries), initialEntries.length, parserGuard("opgaver", schoolId));

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const opgaverContainer = document.createElement("div");
  opgaverContainer.id = "il-opgaver-page";
  contentContainer.appendChild(opgaverContainer);

  document.body.classList.add("il-opgaver-page-active");

  // Lectio's "Vis kun aktuelle" / "indeværende skoleår" filters. Our "Vis alle
  // opgaver" toggle (ON by default, remembered per school; a student who turns
  // it off keeps that) unticks them with a postback from THIS page only, while
  // the student is on Opgaver. Background features (forside missing scan,
  // schedule deadline cache, notifications) never post back: they GET and
  // reuse the full list this page caches.
  const isChecked = (id: string) => !!document.querySelector<HTMLInputElement>(`#${id}`)?.checked;
  const lectioFiltered =
    isChecked("s_m_Content_Content_CurrentExerciseFilterCB") || isChecked("s_m_Content_Content_ShowThisTermOnlyCB");

  let allEntries: OpgaveEntry[] | null = null;
  const autoShowAll = lectioFiltered && readOpgaverShowAll(schoolId);
  let showAll = autoShowAll;
  let loading = autoShowAll;
  const draw = () => {
    const entries = showAll && allEntries ? allEntries : initialEntries;
    renderPage(
      "opgaver",
      <OpgaverPage
        entries={entries}
        schoolId={schoolId}
        lectioFilter={lectioFiltered ? { showAll: showAll && !!allEntries, loading, onChange: (on) => void setShowAll(on, "user") } : undefined}
      />,
      opgaverContainer,
    );
  };
  async function setShowAll(on: boolean, lane: "user" | "page") {
    // Only an explicit click is stored; the default stays implicit.
    if (lane === "user") writeOpgaverShowAll(schoolId, on);
    showAll = on;
    if (on && !allEntries) {
      loading = true;
      draw();
      const fetched = await fetchAllOpgaver(lane);
      loading = false;
      if (fetched && fetched.length > 0) allEntries = fetched;
      else showAll = false;
    }
    draw();
  }

  // Render immediately with what Lectio shows on the page, then load the full
  // list when the toggle is on.
  draw();
  if (autoShowAll) await setShowAll(true, "page");
}

async function injectFravaerPage(schoolId: string) {
  trackFeatureUsed("fravaer_page", { school_id: schoolId });

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const fravaerContainer = document.createElement("div");
  fravaerContainer.id = "il-fravaer-page";
  contentContainer.appendChild(fravaerContainer);

  document.body.classList.add("il-fravaer-page-active");

  // Show a loading state while we fetch both pages
  fravaerContainer.innerHTML = '<div class="il-fravaer-initial-loading"><div class="il-fravaer-spinner"></div><span>Henter fraværsdata...</span></div>';

  // Any failure (fetch, parse or health contract) rejects, and safeInject
  // puts the native fravær page back: it is right underneath and still works.
  const data = await fetchCombinedFravaerData();
  const isOversigt = /\/subnav\/fravaerelev\.aspx/i.test(window.location.pathname);
  const fravaerLayout = isOversigt ? "fravaer:oversigt" : "fravaer:aarsager";
  checkParsedPage(
    "fravaer",
    checkFravaer(document, data, isOversigt),
    // Missing-reason rows are registrations too (moved out of `records`).
    isOversigt ? data.holds.length : data.records.length + data.missingReasons.length,
    parserGuard(fravaerLayout, schoolId),
    fravaerLayout,
  );
  // The other fravær page is fetched; when it could not be fetched or failed
  // its own contract, say so instead of showing its part as empty.
  const sibling = fravaerSiblingDegraded(data);
  if (sibling) parseRuns.markDegraded("fravaer", sibling);
  renderPage(
    "fravaer",
    <>
      {sibling && <PartialDataNotice />}
      <FravaerPage data={data} schoolId={schoolId} />
    </>,
    fravaerContainer,
  );
}

/** Visible "some data is missing" notice above a page rendered from partial data. */
function PartialDataNotice() {
  return (
    <div
      role="status"
      className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground"
    >
      <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-[oklch(0.75_0.15_75)]" />
      Kunne ikke hente alle data. Nogle tal kan mangle – Lectios egen side viser det hele.
    </div>
  );
}

function injectModulregnskaberPage(schoolId: string) {
  trackFeatureUsed("modulregnskaber_page", { school_id: schoolId });

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const container = document.createElement("div");
  container.id = "il-modulregnskaber-page";
  contentContainer.insertBefore(container, contentContainer.firstChild);

  document.body.classList.add("il-modulregnskaber-page-active");

  renderPage("modulregnskaber", <ModulregnskaberPage schoolId={schoolId} />, container);
}

function injectLokalerPage(schoolId: string) {
  trackFeatureUsed("lokaler_page", { school_id: schoolId });

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const container = document.createElement("div");
  container.id = "il-lokaler-page";
  contentContainer.insertBefore(container, contentContainer.firstChild);

  document.body.classList.add("il-lokaler-page-active");

  renderPage("lokaler", <LokalerPage schoolId={schoolId} />, container);
}

function injectKaraktererPage(schoolId: string) {
  trackFeatureUsed("karakterer_page");

  const data = parseKaraktererFromDOM();
  checkParsedPage("karakterer", checkKarakterer(document, data), data.grades.length, parserGuard("karakterer", schoolId));
  // Lectio's own "Fag" names settle ambiguous hold codes (e.g. `er`) and
  // name holds the subject dictionary does not know. Only the student's own
  // report: another student's subjects say nothing about this student.
  if (isViewingOwnPage()) {
    try {
      learnHoldSubjectNames(data.grades.map((row) => ({ hold: row.hold, fag: row.fag })));
    } catch {
      // Optional enrichment; never block the grades page.
    }
  }

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const container = document.createElement("div");
  container.id = "il-karakterer-page";
  contentContainer.appendChild(container);

  document.body.classList.add("il-karakterer-page-active");

  renderPage("karakterer", <KaraktererPage data={data} schoolId={schoolId} />, container);

  console.log(
    "[BetterLectio] Karakterer page injected with",
    data.grades.length,
    "grade entries",
  );
}

function injectDokumenterPage(schoolId: string) {
  trackFeatureUsed("dokumenter_page", { school_id: schoolId });

  const pageData = parseDokumenterPage();
  // Files + folders: the root folder often has no files of its own.
  checkParsedPage("dokumenter", checkDokumenter(document, pageData), pageData.files.length + pageData.folders.length);

  const viewedEntity = getViewedEntityId();
  const viewingOtherStudentDocs =
    viewedEntity?.type === "student" && !isViewingOwnPage();
  const viewedStudentInfo = viewingOtherStudentDocs ? extractViewedEntity() : null;

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const container = document.createElement("div");
  container.id = "il-dokumenter-page";
  contentContainer.appendChild(container);

  document.body.classList.add("il-dokumenter-page-active");

  renderPage(
    "dokumenter",
    <DokumenterPage
      folders={pageData.folders}
      files={pageData.files}
      currentFolder={pageData.currentFolder}
      selectedFolderId={pageData.selectedFolderId}
      schoolId={schoolId}
      canCreateDocument={pageData.canCreateDocument}
      canCreateFolder={pageData.canCreateFolder}
      initialSearch={pageData.search}
      viewedStudentElevid={viewedStudentInfo?.id ?? null}
      viewedStudentNameHint={viewedStudentInfo?.name ?? null}
    />,
    container,
  );

  console.log(
    "[BetterLectio] Dokumenter page injected with",
    pageData.files.length,
    "files and",
    pageData.folders.length,
    "top-level folders",
  );
}

function injectProfilPage(schoolId: string) {
  trackFeatureUsed("profil_page", { school_id: schoolId });

  const data = parseProfilFromDOM();
  checkParsedPage("profil", checkProfil(data), [data.firstName, data.lastName, data.email].filter(Boolean).length);

  const contentContainer = document.getElementById("il-lectio-content");
  if (!contentContainer) return;

  const container = document.createElement("div");
  container.id = "il-profil-page";
  contentContainer.appendChild(container);

  document.body.classList.add("il-profil-page-active");

  renderPage("profil", <ProfilPage data={data} schoolId={schoolId} />, container);

  console.log("[BetterLectio] Profil page injected");
}
