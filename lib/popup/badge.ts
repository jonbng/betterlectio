// Toolbar badge: the number of unread entries in the notification center.
//
// `action.setBadgeText` / `setBadgeBackgroundColor` need no permission (the
// manifest already declares `action` / `browser_action`). It reads only the
// notification engine's existing state in `browser.storage.local`.
// Chrome/Edge only, like the popup (see entrypoints/popup/index.html).

import { browser } from 'wxt/browser';
import { STORAGE_KEYS, type FeedEntry } from '@/lib/notifications/types';
import { loadState } from '@/lib/notifications/state';
import { extensionKV } from '@/lib/notifications/storage';
import { badgeText, unreadFeedCount } from './summary';

// Primary indigo (oklch(0.54 0.2 265)). The badge API only takes sRGB values.
const BADGE_COLOR: [number, number, number, number] = [79, 70, 229, 255];

type ActionApi = {
  setBadgeText(details: { text: string }): Promise<void> | void;
  setBadgeBackgroundColor(details: { color: [number, number, number, number] }): Promise<void> | void;
};

function actionApi(): ActionApi | undefined {
  return (browser as unknown as { action?: ActionApi; browserAction?: ActionApi }).action
    ?? (browser as unknown as { browserAction?: ActionApi }).browserAction;
}

export async function refreshBadge(): Promise<void> {
  const api = actionApi();
  if (!api) return;
  const [{ settings }, raw] = await Promise.all([loadState(extensionKV), extensionKV.get([STORAGE_KEYS.feed])]);
  const feed = (raw[STORAGE_KEYS.feed] as FeedEntry[] | undefined) ?? [];
  const text = badgeText(unreadFeedCount(settings, feed));
  await api.setBadgeBackgroundColor({ color: BADGE_COLOR });
  await api.setBadgeText({ text });
}

/** Keep the badge in sync with the feed. Call once from the background. */
export function installBadge(): void {
  const refresh = () => {
    refreshBadge().catch(() => {});
  };
  refresh();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (STORAGE_KEYS.feed in changes || STORAGE_KEYS.settings in changes) refresh();
  });
}
