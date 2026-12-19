// Content-script side of the toolbar popup. Runs in every Lectio tab (mounted
// from AppOverlays) and needs no permission beyond `storage`:
//
// - answers the popup's "are you a Lectio tab?" ping, so the popup can reuse
//   an open Lectio tab instead of opening a new one. Without the `tabs`
//   permission the popup cannot read tab URLs; our own content script can say
//   where it is.
// - opens BetterLectio's settings at a given section when the popup asks
//   (the existing `betterlectio:openSettings` page event).
// - copies today's schedule cache (lib/schedule-cache.ts, lectio.dk
//   localStorage) to `browser.storage.local`, so the popup can show the next
//   lesson even with notifications off. It never fetches anything itself.

import { browser } from 'wxt/browser';
import { getCachedSchedule } from '@/lib/schedule-cache';
import { POPUP_SCHEDULE_KEY, buildScheduleMirror, shouldWriteMirror } from './summary';
import { POPUP_OPEN_SETTINGS_ACTION, POPUP_PING_ACTION, type PopupPingReply } from './tabs';

let bridgeInstalled = false;

/** Answer the popup's messages. Safe to call repeatedly. */
export function installPopupBridge(): void {
  if (bridgeInstalled) return;
  bridgeInstalled = true;
  try {
    browser.runtime.onMessage.addListener((message: unknown, _sender: unknown, sendResponse: (reply: PopupPingReply | { ok: true }) => void) => {
      const msg = message as { action?: unknown; section?: unknown } | null;
      if (msg?.action === POPUP_PING_ACTION) {
        sendResponse({ ok: true, href: window.location.href });
        return undefined;
      }
      if (msg?.action === POPUP_OPEN_SETTINGS_ACTION) {
        const section = typeof msg.section === 'string' ? msg.section : undefined;
        window.dispatchEvent(new CustomEvent('betterlectio:openSettings', section ? { detail: { section } } : undefined));
        sendResponse({ ok: true });
        return undefined;
      }
      return undefined;
    });
  } catch {
    // Extension context invalidated (after an update): the popup opens a new tab instead.
  }
}

/**
 * When the schedule cache entry was written. The key belongs to
 * lib/schedule-cache.ts; it is only read here, and an unreadable entry falls
 * back to "now" (getCachedSchedule only returns entries under 45 min old).
 */
function cacheFetchedAt(schoolId: string, now: number): number {
  try {
    const raw = localStorage.getItem(`bl-schedule-today:${schoolId}`);
    const fetchedAt = raw ? (JSON.parse(raw) as { fetchedAt?: unknown }).fetchedAt : undefined;
    return typeof fetchedAt === 'number' && fetchedAt <= now ? fetchedAt : now;
  } catch {
    return now;
  }
}

/** Copy today's cached schedule for the popup, if this tab has a fresh one. */
export async function mirrorTodayScheduleForPopup(schoolId: string, studentId: string | null, now = Date.now()): Promise<void> {
  const blocks = getCachedSchedule(schoolId);
  if (!blocks) return;
  const next = buildScheduleMirror(blocks, { schoolId, studentId }, cacheFetchedAt(schoolId, now));
  try {
    const stored = await browser.storage.local.get(POPUP_SCHEDULE_KEY);
    if (!shouldWriteMirror(stored[POPUP_SCHEDULE_KEY], next)) return;
    await browser.storage.local.set({ [POPUP_SCHEDULE_KEY]: next });
  } catch {
    // Extension context invalidated: the popup keeps its previous copy.
  }
}

/**
 * Keep the popup's copy fresh while this tab is open: now, shortly after load
 * (the countdown fills the cache after its own fetch), when the tab is hidden
 * and every few minutes. Each run only reads localStorage and writes only
 * when something changed. Returns a cleanup function.
 */
export function startScheduleMirror(schoolId: string, studentId: string | null): () => void {
  const run = () => { void mirrorTodayScheduleForPopup(schoolId, studentId); };
  const onVisibility = () => { if (document.visibilityState === 'hidden') run(); };
  run();
  const early = window.setTimeout(run, 15_000);
  const interval = window.setInterval(run, 5 * 60_000);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.clearTimeout(early);
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
