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

// ── "Åbn i Lectio": the redesign skipped for exactly one load ──────────

export const NATIVE_ONCE_KEY = 'bl-native-once';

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

export function armNativeOnce(url: string, store: SessionLike | null = session()): void {
  try {
    store?.setItem(NATIVE_ONCE_KEY, JSON.stringify({ url, at: Date.now() }));
  } catch {
    // Without storage the native page just shows the redesign again.
  }
}

/**
 * True (and the flag is cleared) when this load is the one "Åbn i Lectio"
 * asked for. The flag only counts for the same canonical URL within 2 min.
 */
export function consumeNativeOnce(currentHref: string, store: SessionLike | null = session(), now = Date.now()): boolean {
  if (!store) return false;
  let raw: string | null = null;
  try {
    raw = store.getItem(NATIVE_ONCE_KEY);
    if (raw) store.removeItem(NATIVE_ONCE_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { url?: unknown; at?: unknown };
    if (typeof parsed.url !== 'string' || typeof parsed.at !== 'number') return false;
    if (now - parsed.at > 120_000 || now < parsed.at) return false;
    return comparable(parsed.url) === comparable(currentHref);
  } catch {
    return false;
  }
}

/** Open `url` once in native Lectio (the content script skips the redesign for that load). */
export function openInLectio(url: string): void {
  armNativeOnce(url);
  if (comparable(url) === comparable(window.location.href)) window.location.reload();
  else window.location.href = url;
}
