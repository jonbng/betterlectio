// Finding and reusing an open Lectio tab from the toolbar popup, without any
// permission beyond what the extension already has.
//
// Without the `tabs` permission (or a lectio.dk host permission) Chrome hides
// tab URLs from the popup, so `tabs.query({ url })` finds nothing. Instead the
// popup pings the tabs: only tabs running our Lectio content script answer
// (lib/popup/page-bridge.ts), and they say where they are. Sending a message
// to a tab needs no permission; tabs without our script simply reject.

/** Message the popup sends; answered only by our Lectio content script. */
export const POPUP_PING_ACTION = 'bl-popup:ping';
/** Open BetterLectio's settings (optionally at a section) in that tab. */
export const POPUP_OPEN_SETTINGS_ACTION = 'bl-popup:open-settings';

export interface PopupPingReply {
  ok: true;
  href: string;
}

export interface TabLike {
  id?: number;
  windowId?: number;
  active?: boolean;
  lastAccessed?: number;
  discarded?: boolean;
  /** Only present when the browser lets the extension see it. */
  url?: string;
}

/** The slice of `browser.tabs` / `browser.windows` the popup uses (injected for tests). */
export interface TabsApi {
  query(query: Record<string, never>): Promise<TabLike[]>;
  currentWindowId(): Promise<number | undefined>;
  sendMessage(tabId: number, message: unknown): Promise<unknown>;
  update(tabId: number, props: { active: true; url?: string }): Promise<unknown>;
  create(props: { url: string }): Promise<unknown>;
  focusWindow(windowId: number): Promise<unknown>;
}

const PING_TIMEOUT_MS = 400;
const MAX_PINGS = 60;

export function isLectioUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (parsed.hostname === 'lectio.dk' || parsed.hostname.endsWith('.lectio.dk'));
  } catch {
    return false;
  }
}

function isPingReply(value: unknown): value is PopupPingReply {
  const reply = value as PopupPingReply | null;
  return Boolean(reply) && reply!.ok === true && typeof reply!.href === 'string' && isLectioUrl(reply!.href);
}

async function ping(api: TabsApi, tabId: number): Promise<PopupPingReply | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      api.sendMessage(tabId, { action: POPUP_PING_ACTION }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PING_TIMEOUT_MS); }),
    ]);
    return isPingReply(reply) ? reply : null;
  } catch {
    return null; // no receiver: not a Lectio tab (or an orphaned script after an update)
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Preference order: the tab you are looking at, then this window, then the most recently used. */
export function rankTabs(tabs: readonly TabLike[], currentWindowId: number | undefined): TabLike[] {
  const score = (tab: TabLike) => (tab.windowId === currentWindowId ? 2 : 0) + (tab.active && tab.windowId === currentWindowId ? 4 : 0);
  return tabs
    .filter((tab) => tab.id !== undefined && !tab.discarded && (tab.url === undefined || tab.url === '' || isLectioUrl(tab.url)))
    .sort((a, b) => score(b) - score(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    .slice(0, MAX_PINGS);
}

export interface FoundLectioTab {
  tab: TabLike & { id: number };
  href: string;
}

/** The best open Lectio tab whose content script answers, or null. */
export async function findLectioTab(api: TabsApi): Promise<FoundLectioTab | null> {
  try {
    const [tabs, currentWindowId] = await Promise.all([api.query({}), api.currentWindowId().catch(() => undefined)]);
    const ranked = rankTabs(tabs, currentWindowId);
    const replies = await Promise.all(ranked.map((tab) => ping(api, tab.id!)));
    const index = replies.findIndex(Boolean);
    return index === -1 ? null : { tab: ranked[index] as TabLike & { id: number }, href: replies[index]!.href };
  } catch {
    return null;
  }
}

function sameUrl(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && left.pathname.toLowerCase() === right.pathname.toLowerCase() && left.search === right.search;
  } catch {
    return a === b;
  }
}

async function bringToFront(api: TabsApi, found: FoundLectioTab, url?: string): Promise<void> {
  await api.update(found.tab.id, url ? { active: true, url } : { active: true });
  if (found.tab.windowId !== undefined) await api.focusWindow(found.tab.windowId).catch(() => {});
}

/**
 * Show `url` in an open Lectio tab (navigating it there unless it is already
 * on that page), else open a new tab. `url: null` only brings Lectio to the
 * front and never navigates away from what the student had open.
 */
export async function openInLectio(api: TabsApi, requestedUrl: string | null, fallbackUrl: string): Promise<'reused' | 'created'> {
  // Only ever navigate to Lectio pages (feed entries and lessons carry stored URLs).
  const url = requestedUrl && isLectioUrl(requestedUrl) ? requestedUrl : null;
  const found = await findLectioTab(api);
  if (found) {
    try {
      await bringToFront(api, found, url && !sameUrl(found.href, url) ? url : undefined);
      return 'reused';
    } catch {
      // The tab closed in between: fall through to a new tab.
    }
  }
  await api.create({ url: url ?? fallbackUrl });
  return 'created';
}

/**
 * Open BetterLectio's settings (at `section`, e.g. `notifications`) in an open
 * Lectio tab, else open Lectio. A new tab cannot be told to open settings, so
 * the student lands on Lectio and opens them from there.
 *
 * Order matters: the browser closes the popup (and stops its JS) as soon as
 * the active tab in its window changes or the window loses focus. So the tab
 * is told to open settings first, and only then brought to the front.
 */
export async function openSettingsInLectio(api: TabsApi, fallbackUrl: string, section?: string): Promise<'reused' | 'created'> {
  const found = await findLectioTab(api);
  if (found) {
    let opened = false;
    try {
      await api.sendMessage(found.tab.id, section ? { action: POPUP_OPEN_SETTINGS_ACTION, section } : { action: POPUP_OPEN_SETTINGS_ACTION });
      opened = true;
    } catch {
      // Tab gone or its script orphaned: open Lectio instead.
    }
    if (opened) {
      try {
        await bringToFront(api, found);
        return 'reused';
      } catch {
        // The tab closed right after answering: open Lectio instead.
      }
    }
  }
  await api.create({ url: fallbackUrl });
  return 'created';
}
