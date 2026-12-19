// The tab trigger: runs poll cycles from the Lectio content script while a
// Lectio tab is open, and presents results as in-page toasts, the
// notification center feed, and (opt-in) Web Notifications on lectio.dk.
//
// Needs no extension permission beyond the existing `storage`: fetches are
// same-origin from the Lectio page, and Web Notifications use the page
// origin's own permission, asked only after the user clicks a button.

import { toast } from 'sonner';
import { safeRuntimeUrl } from '@/lib/safe-runtime';
import { t } from '@/lib/i18n';
import { parseFravaersaarsager } from '@/lib/fravaer-parse';
import { readScheduleAbsenceCache, saveScheduleAbsence } from '@/lib/schedule-absence';
import { defaultEngineDeps, recordLectioPage, runCycle, type AbsenceCache } from './engine';
import { absenceItemsFrom } from './parse';
import type { NotificationSpec } from './format';
import { extensionKV, onNotifyStorageChange, readUiState, setPromptState, updateSettings, markFeedRead } from './storage';
import { getMutedIds, mutedKey } from '@/lib/beskeder-local';
import { isQuietTime, STORAGE_KEYS, type FeedEntry, type NotifyLocale } from './types';

const CHECK_EVERY_MS = 60_000;
/** Let the page's own bootstrap requests finish before our first cycle. */
const FIRST_CHECK_DELAY_MS = 45_000;
const MAX_TOASTS = 3;

let started = false;
const pageLoadedAt = Date.now();

export function webNotificationsSupported(): boolean {
  return typeof Notification !== 'undefined';
}

export function webNotificationPermission(): NotificationPermission | 'unsupported' {
  return webNotificationsSupported() ? Notification.permission : 'unsupported';
}

/** Must be called from a click handler (Firefox requires a user gesture). */
export async function requestWebNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!webNotificationsSupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function openUrl(url: string, newTab: boolean) {
  if (!/^https:\/\/[^/]*lectio\.dk\//i.test(url)) return;
  if (newTab) window.open(url, '_blank', 'noopener');
  else window.location.assign(url);
}

export function showDesktopNotification(spec: Pick<NotificationSpec, 'id' | 'title' | 'message' | 'url'>): void {
  if (webNotificationPermission() !== 'granted') return;
  try {
    const notification = new Notification(spec.title, {
      body: spec.message,
      tag: spec.id,
      icon: safeRuntimeUrl('/assets/logo-rounded.png'),
    });
    notification.onclick = () => {
      window.focus();
      openUrl(spec.url, true);
      void markFeedRead([spec.id]).catch(() => {});
      notification.close();
    };
  } catch {
    /* some browsers only allow notifications from service workers */
  }
}

/** Record that this authenticated Lectio page loaded (re-arms polling). */
export function reportLectioPage(page: { schoolId: string; elevId: string; locale: NotifyLocale }): void {
  void recordLectioPage(extensionKV, { ...page, origin: window.location.origin }, Date.now()).catch(() => {});
}

/** Shares Fraværsårsager with the schedule absence chips (page localStorage). */
const absenceCache: AbsenceCache = {
  read(schoolId, elevId) {
    const cache = readScheduleAbsenceCache(schoolId, elevId);
    return cache ? { fetchedAt: cache.fetchedAt, items: absenceItemsFrom(cache.entries) } : null;
  },
  write(schoolId, elevId, doc, now) {
    try {
      saveScheduleAbsence(schoolId, elevId, parseFravaersaarsager(doc), now);
    } catch { /* the chips refetch on their own */ }
  },
};

async function tick(): Promise<void> {
  const { settings } = await readUiState();
  if (!settings.enabled) return;

  const run = async () => {
    const result = await runCycle({
      ...defaultEngineDeps(extensionKV, 'tab'),
      absenceCache,
      mutedThreads: (schoolId, elevId) => getMutedIds(mutedKey(schoolId, elevId)),
    });
    // Toasts are shown by whichever tab is visible (see watchFeed); the tab
    // that ran the cycle adds OS notifications when nobody is looking.
    // Quiet hours: nothing pops up; the entries still land in the bell.
    if (result.notifications.length && settings.desktop && document.visibilityState !== 'visible'
      && !isQuietTime(settings.quietHours, new Date())) {
      result.notifications.forEach(showDesktopNotification);
    }
  };

  // Web Locks give an exact one-cycle-at-a-time guarantee between Lectio tabs;
  // the storage lease inside runCycle covers browsers without it.
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (locks?.request) {
    await locks.request('bl-notify-cycle', { ifAvailable: true }, async (lock) => {
      if (lock) await run();
    });
  } else {
    await run();
  }
}

/** Visible tabs toast new feed entries, whichever tab produced them. */
function watchFeed(): void {
  const shown = new Set<string>();
  onNotifyStorageChange(async (keys) => {
    if (!keys.includes(STORAGE_KEYS.feed) || document.visibilityState !== 'visible') return;
    const { feed, settings } = await readUiState();
    const fresh = feed.filter((entry) => !entry.read && entry.at >= pageLoadedAt && !shown.has(entry.id));
    fresh.forEach((entry) => shown.add(entry.id));
    if (isQuietTime(settings.quietHours, new Date())) return;
    for (const entry of fresh.slice(0, MAX_TOASTS)) showFeedToast(entry);
  });
}

function showFeedToast(entry: FeedEntry): void {
  const label = t('notifications.open');
  const rows = entry.rows?.map((row) => `${row.label}: ${row.before} → ${row.after}`).join('\n');
  toast(entry.title, {
    description: rows || entry.message,
    duration: 12_000,
    action: {
      label,
      onClick: () => {
        void markFeedRead([entry.id]).catch(() => {});
        openUrl(entry.url, false);
      },
    },
  });
}

/** Start the in-tab poller once per page. Safe to call repeatedly. */
export function startNotificationDriver(): void {
  if (started) return;
  started = true;
  watchFeed();
  const loop = () => {
    void tick().catch(() => {});
  };
  window.setTimeout(() => {
    loop();
    window.setInterval(loop, CHECK_EVERY_MS);
  }, FIRST_CHECK_DELAY_MS);
}

// ── One-time opt-in prompt ─────────────────────────────────────────────

/**
 * Once per browser profile, after onboarding, offer to turn the feature on.
 * Never shown again after it has been displayed once, whatever the answer.
 */
export async function maybeShowNotificationPrompt(delayMs = 20_000): Promise<void> {
  const { settings, prompt } = await readUiState();
  if (settings.enabled || prompt.shownAt) return;
  await new Promise((resolve) => window.setTimeout(resolve, delayMs));
  if (document.visibilityState !== 'visible') return;
  const latest = await readUiState();
  if (latest.settings.enabled || latest.prompt.shownAt) return;
  await setPromptState({ shownAt: Date.now() });

  toast(t('notifications.promptTitle'), {
    description: t('notifications.promptBody'),
    duration: 30_000,
    action: {
      label: t('notifications.promptAccept'),
      onClick: () => {
        void setPromptState({ answer: 'accepted' });
        void updateSettings({ enabled: true }).then(() => toast.success(t('notifications.enabledToast')));
      },
    },
    cancel: {
      label: t('notifications.promptDecline'),
      onClick: () => void setPromptState({ answer: 'dismissed' }),
    },
  });
}
