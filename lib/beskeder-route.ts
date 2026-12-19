// ── Beskeder URLs ↔ app state ───────────────────────────────────────────
//
// The Beskeder app moves between list, thread and compose without reloading
// and keeps the address bar on Lectio's own canonical URLs, so a reload, a
// new tab or a shared link lands in the same state through Lectio itself:
//   list    ?mappeid=<folder>
//   thread  ?type=visbesked&id=<thread>
//   compose ?type=nybesked[&sendids=<context ids>]

export type BeskederRoute =
  /** `folderId` null = the bare landing URL (Lectio shows its default folder). */
  | { view: 'list'; folderId: string | null }
  | { view: 'thread'; threadId: string }
  | { view: 'compose'; sendIds: string | null }
  /** A query we do not know (search result postbacks, future Lectio states). */
  | { view: 'other' };

export const NEWEST_FOLDER_ID = '-70';
export const SENT_FOLDER_ID = '-80';

const ID_RE = /^-?[A-Za-z0-9_]{1,40}$/;

export function isBeskederPath(pathname: string): boolean {
  return /\/lectio\/\d+\/beskeder2\.aspx$/i.test(pathname);
}

export function routeFromUrl(href: string): BeskederRoute {
  let url: URL;
  try {
    url = new URL(href, 'https://www.lectio.dk/');
  } catch {
    return { view: 'other' };
  }
  const params = url.searchParams;
  const type = (params.get('type') || '').toLowerCase();
  if (type === 'visbesked') {
    const id = params.get('id') || '';
    return ID_RE.test(id) ? { view: 'thread', threadId: id } : { view: 'other' };
  }
  if (type === 'nybesked') {
    const ids = (params.get('sendids') || '').trim();
    return { view: 'compose', sendIds: ids && /^[A-Za-z0-9,]+$/.test(ids) ? ids : null };
  }
  if (type) return { view: 'other' };
  const folder = params.get('mappeid');
  if (folder !== null) return ID_RE.test(folder) ? { view: 'list', folderId: folder } : { view: 'other' };
  if ([...params.keys()].length === 0) return { view: 'list', folderId: null };
  return { view: 'other' };
}

/** Lectio's canonical URL for a route (`other` → the bare landing URL). */
export function routeUrl(origin: string, schoolId: string, route: BeskederRoute): string {
  const base = `${origin}/lectio/${encodeURIComponent(schoolId)}/beskeder2.aspx`;
  switch (route.view) {
    case 'list':
      return route.folderId ? `${base}?mappeid=${encodeURIComponent(route.folderId)}` : base;
    case 'thread':
      return `${base}?type=visbesked&id=${encodeURIComponent(route.threadId)}`;
    case 'compose':
      return route.sendIds ? `${base}?type=nybesked&sendids=${encodeURIComponent(route.sendIds)}` : `${base}?type=nybesked`;
    default:
      return base;
  }
}

export function sameRoute(a: BeskederRoute, b: BeskederRoute): boolean {
  if (a.view !== b.view) return false;
  if (a.view === 'list' && b.view === 'list') return a.folderId === b.folderId;
  if (a.view === 'thread' && b.view === 'thread') return a.threadId === b.threadId;
  if (a.view === 'compose' && b.view === 'compose') return a.sendIds === b.sendIds;
  return true;
}

/**
 * With `behavior.messagesAutoRedirect` on, a query-less landing shows Nyeste.
 * The app does this client-side (replaceState, no reload).
 */
export function landingFolder(route: BeskederRoute, autoRedirect: boolean): string | null {
  if (route.view !== 'list' || route.folderId !== null) return null;
  return autoRedirect ? NEWEST_FOLDER_ID : null;
}

// ── "Åbn i Lectio": native Lectio for the rest of that flow ─────────────
//
// In native Lectio, adding a recipient, "Besvar", opening a thread from the
// list and sending are full-page postbacks to the form's action. A one-load
// flag would mount the redesign again on the postback answer and the student
// could never finish there. So the flag follows the flow: the armed URL is
// native, and while a native page is left through a postback, the answer
// (loaded at that page's form action) is native too. Leaving through a plain
// GET (a link, our own navigation) or 15 idle minutes ends it.

export const NATIVE_FLOW_KEY = 'bl-native-once';
export const NATIVE_FLOW_IDLE_MS = 15 * 60_000;

interface SessionLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function session(): SessionLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function comparable(href: string): string {
  try {
    const url = new URL(href, 'https://www.lectio.dk/');
    const params = [...url.searchParams.entries()]
      .map(([k, v]) => [k.toLowerCase(), v] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    return `${url.pathname.toLowerCase()}?${params.map(([k, v]) => `${k}=${v}`).join('&')}`;
  } catch {
    return href;
  }
}

function writeFlow(store: SessionLike | null, urls: string[], now: number): void {
  try {
    store?.setItem(NATIVE_FLOW_KEY, JSON.stringify({ urls: [...new Set(urls.map(comparable))], at: now }));
  } catch {
    // Without storage the native page just shows the redesign again.
  }
}

export function armNativeFlow(url: string, store: SessionLike | null = session(), now = Date.now()): void {
  writeFlow(store, [url], now);
}

/**
 * True when this load belongs to a flow the student opened with "Åbn i
 * Lectio". A match restarts the idle timer and expects the next load at
 * `formActionHref`, where this native page's postbacks land (see
 * `leaveNativeFlow`). Anything else clears the flag.
 */
export function continueNativeFlow(
  currentHref: string,
  formActionHref: string | null,
  store: SessionLike | null = session(),
  now = Date.now(),
): boolean {
  if (!store) return false;
  let raw: string | null = null;
  try {
    raw = store.getItem(NATIVE_FLOW_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  let match = false;
  try {
    const parsed = JSON.parse(raw) as { urls?: unknown; at?: unknown };
    const urls = Array.isArray(parsed.urls) ? parsed.urls.filter((u): u is string => typeof u === 'string') : [];
    const fresh = typeof parsed.at === 'number' && now >= parsed.at && now - parsed.at <= NATIVE_FLOW_IDLE_MS;
    match = fresh && urls.includes(comparable(currentHref));
  } catch {
    match = false;
  }
  if (match) writeFlow(store, [formActionHref ?? currentHref], now);
  else clearFlow(store);
  return match;
}

/**
 * A native flow page is being left. Through a postback the flow goes on (the
 * answer loads at the stored form action); through anything else it ends, so
 * a GET of the same URL shows the redesign again.
 */
export function leaveNativeFlow(viaPostback: boolean, store: SessionLike | null = session(), now = Date.now()): void {
  if (!store) return;
  if (!viaPostback) {
    clearFlow(store);
    return;
  }
  try {
    const raw = store.getItem(NATIVE_FLOW_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { urls?: unknown };
    const urls = Array.isArray(parsed.urls) ? parsed.urls.filter((u): u is string => typeof u === 'string') : [];
    writeFlow(store, urls, now);
  } catch {
    clearFlow(store);
  }
}

function clearFlow(store: SessionLike): void {
  try {
    store.removeItem(NATIVE_FLOW_KEY);
  } catch {
    // Nothing to clean up without storage.
  }
}

/** Open `url` in native Lectio; the content script skips the redesign for the rest of that flow. */
export function openInLectio(url: string): void {
  armNativeFlow(url);
  // A GET even for the current URL: never re-submit the postback that may
  // have produced this page.
  window.location.assign(url);
}
