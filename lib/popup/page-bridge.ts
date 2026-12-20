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
//   lesson even with notifications off.
// - copies the unread message count (lib/unread-messages.ts cache, the
//   sidebar badge's number) when it changes.
// - on the student's own SkemaNy.aspx (this or next ISO week), copies the
//   lessons already on the page, so the popup can see past today.
// It never fetches anything itself.

import { browser } from 'wxt/browser';
import { getCachedSchedule } from '@/lib/schedule-cache';
import { getCachedUnreadCount } from '@/lib/unread-messages';
import { getHoldDisplayName, hasHoldMapping } from '@/lib/hold-mapping';
import { parseScheduleWeekFor, resolveLessonKey, baseLessonKey } from '@/lib/schedule-week-parse';
import {
  POPUP_SCHEDULE_KEY,
  POPUP_UNREAD_KEY,
  buildScheduleMirror,
  shouldWriteMirror,
  shouldWriteUnreadMirror,
  type PopupUnreadMirror,
} from './summary';
import {
  POPUP_WEEK_KEY,
  buildWeekEntry,
  isOwnWeekSchedule,
  mergeWeekMirror,
  shouldWriteWeekMirror,
  type PopupWeekLesson,
} from './week-mirror';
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
 * When the unread cache entry was written. The key belongs to
 * lib/unread-messages.ts; it is only read here (getCachedUnreadCount only
 * returns entries under 5 min old, so "now" is a safe fallback).
 */
function unreadFetchedAt(now: number): number {
  try {
    const raw = localStorage.getItem('bl-unread-messages');
    const fetchedAt = raw ? (JSON.parse(raw) as { fetchedAt?: unknown }).fetchedAt : undefined;
    return typeof fetchedAt === 'number' && fetchedAt <= now ? fetchedAt : now;
  } catch {
    return now;
  }
}

/** Copy the unread message count for the popup, if this tab has a fresh one and it changed. */
export async function mirrorUnreadForPopup(schoolId: string, studentId: string | null, now = Date.now()): Promise<void> {
  const count = getCachedUnreadCount(schoolId);
  if (count === null) return;
  const next: PopupUnreadMirror = { count, at: unreadFetchedAt(now), schoolId, studentId };
  try {
    const stored = await browser.storage.local.get(POPUP_UNREAD_KEY);
    if (!shouldWriteUnreadMirror(stored[POPUP_UNREAD_KEY], next)) return;
    await browser.storage.local.set({ [POPUP_UNREAD_KEY]: next });
  } catch {
    // Extension context invalidated: the popup keeps its previous copy.
  }
}

/** Display label for a parsed lesson title: a mapped hold's name, else the title itself. */
function lessonLabel(title: string): string {
  const first = title.split(',')[0].trim();
  try {
    return first && hasHoldMapping(first) ? getHoldDisplayName(first) : title;
  } catch {
    return title;
  }
}

/**
 * The own week schedule's lessons, parsed from the bricks already in this
 * page (no fetch). Bricks the student hid (hidden holds, merged-away
 * originals) are left out, like on the page. Null when this is not the own
 * SkemaNy week or the page does not parse.
 */
async function collectOwnWeek(schoolId: string, studentId: string): Promise<{ days: string[]; lessons: PopupWeekLesson[] } | null> {
  if (!isOwnWeekSchedule(window.location.href, schoolId, studentId)) return null;
  let rows;
  try {
    rows = await parseScheduleWeekFor(document, { param: 'elevid', id: studentId });
  } catch {
    return null;
  }
  const days = Array.from(document.querySelectorAll('table.s2skema td[data-date]'), (cell) => cell.getAttribute('data-date') ?? '');
  const hidden = new Set<string>();
  const hrefs = new Map<string, string>();
  for (const day of Array.from(document.querySelectorAll('table.s2skema td[data-date]'))) {
    const date = day.getAttribute('data-date') ?? '';
    for (const brick of Array.from(day.querySelectorAll<HTMLElement>('a.s2skemabrik.s2brik'))) {
      const key = resolveLessonKey(brick.getAttribute('data-brikid'), brick.getAttribute('href'));
      if (!key) continue;
      if (brick.style.display === 'none' || brick.classList.contains('bl-hold-hidden')) hidden.add(`${date}|${key}`);
      const href = brick.getAttribute('href');
      if (href && !hrefs.has(key)) hrefs.set(key, new URL(href, window.location.href).href);
    }
  }
  const lessons: PopupWeekLesson[] = [];
  for (const row of rows) {
    if (!row.start_time || !row.end_time) continue; // all-day rows are not "the next lesson"
    const key = baseLessonKey(row.lesson_key);
    if (hidden.has(`${row.lesson_date}|${key}`)) continue;
    const url = hrefs.get(key);
    lessons.push({
      date: row.lesson_date,
      start: row.start_time,
      end: row.end_time,
      label: lessonLabel(row.title),
      ...(row.room ? { room: row.room } : {}),
      ...(row.status === 'cancelled' ? { cancelled: true } : {}),
      ...(url && /^https:\/\/[^/]*lectio\.dk\//.test(url) ? { url } : {}),
    });
  }
  return { days, lessons };
}

/**
 * When this page was loaded (navigation start). The SkemaNy bricks are static
 * DOM, so this is when Lectio last said what they show; "now" only when the
 * browser does not report it.
 */
function pageLoadedAt(now: number): number {
  try {
    const origin = performance.timeOrigin;
    return Number.isFinite(origin) && origin > 0 && origin <= now ? Math.floor(origin) : now;
  } catch {
    return now;
  }
}

/** Copy the own week schedule on this page for the popup, when it changed. */
export async function mirrorWeekForPopup(
  schoolId: string,
  studentId: string | null,
  now = Date.now(),
  loadedAt = pageLoadedAt(now),
): Promise<void> {
  if (!studentId) return;
  const week = await collectOwnWeek(schoolId, studentId);
  if (!week) return;
  const entry = buildWeekEntry(week.days, week.lessons, now, loadedAt);
  if (!entry) return;
  try {
    const stored = await browser.storage.local.get(POPUP_WEEK_KEY);
    const next = mergeWeekMirror(stored[POPUP_WEEK_KEY], { schoolId, studentId }, entry, now);
    if (!shouldWriteWeekMirror(stored[POPUP_WEEK_KEY], next)) return;
    await browser.storage.local.set({ [POPUP_WEEK_KEY]: next });
  } catch {
    // Extension context invalidated: the popup keeps its previous copy.
  }
}

/**
 * Keep the popup's copies fresh while this tab is open: now, shortly after
 * load (the countdown fills the cache after its own fetch, hidden holds are
 * applied after the grid is enhanced), when the tab is hidden, every few
 * minutes and whenever the unread count changes. Each run only reads
 * localStorage and this page's DOM and writes only when something changed.
 * Returns a cleanup function.
 */
export function startScheduleMirror(schoolId: string, studentId: string | null): () => void {
  const runUnread = () => { void mirrorUnreadForPopup(schoolId, studentId); };
  const run = () => {
    void mirrorTodayScheduleForPopup(schoolId, studentId);
    void mirrorWeekForPopup(schoolId, studentId);
    runUnread();
  };
  const onVisibility = () => { if (document.visibilityState === 'hidden') run(); };
  run();
  const settle = window.setTimeout(run, 3_000);
  const early = window.setTimeout(run, 15_000);
  const interval = window.setInterval(run, 5 * 60_000);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('betterlectio:unreadCount', runUnread);
  return () => {
    window.clearTimeout(settle);
    window.clearTimeout(early);
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('betterlectio:unreadCount', runUnread);
  };
}
