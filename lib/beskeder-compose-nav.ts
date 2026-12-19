import { capture, getContentDistinctId } from './posthog';

/**
 * Where a "Ny besked" came from. Enum only: never names or ids.
 * `sendids` = a Lectio link with a prefilled recipient (context cards).
 */
export type ComposeOpenSource = 'list' | 'thread' | 'rail' | 'compose' | 'profile' | 'sendids' | 'palette' | 'draft';

/** Legacy two-hop flag (≤ 0.0.50). Only ever cleared now. */
export const COMPOSE_NEW_FLAG = 'bl-compose-new';
/** Legacy profile hand-over (≤ 0.0.50). Only ever cleared now. */
export const COMPOSE_TO_KEY = 'bl-compose-to';
/** Source of a compose open that crosses a page load (read once on the compose page). */
export const COMPOSE_SOURCE_KEY = 'bl-compose-source';

/**
 * Lectio's own "new message" URL, the one its context cards link to. A GET:
 * it never posts and its query can never be auto-redirected away.
 * `sendIds` is a Lectio context id such as `S123` or `T456`; Lectio adds that
 * recipient itself.
 */
export function composeUrl(origin: string, schoolId: string, sendIds?: string | null): string {
  const base = `${origin}/lectio/${encodeURIComponent(schoolId)}/beskeder2.aspx?type=nybesked`;
  const ids = (sendIds ?? '').trim();
  return ids && /^[A-Za-z0-9,]+$/.test(ids) ? `${base}&sendids=${encodeURIComponent(ids)}` : base;
}

/** Folder URL (`?mappeid=`), a plain GET of Lectio's list for that folder. */
export function folderUrl(origin: string, schoolId: string, folderId: string): string {
  return `${origin}/lectio/${encodeURIComponent(schoolId)}/beskeder2.aspx?mappeid=${encodeURIComponent(folderId)}`;
}

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** `beskeder_compose_opened {source}`; best effort, enum only. */
export function trackComposeOpened(source: ComposeOpenSource): void {
  try {
    const id = getContentDistinctId();
    if (id) capture('beskeder_compose_opened', id, { source });
  } catch {
    // Telemetry never blocks compose.
  }
}

/** Remember the source for the compose page that the next page load shows. */
export function rememberComposeSource(source: ComposeOpenSource): void {
  try {
    session()?.setItem(COMPOSE_SOURCE_KEY, source);
  } catch {
    // Without storage the open is simply not counted.
  }
}

/**
 * Read (and clear) the source a previous page stored. A Lectio link with
 * `sendids` and no stored source counts as `sendids`; a plain reload of the
 * compose page counts as nothing.
 */
export function consumeComposeSource(search: string): ComposeOpenSource | null {
  let stored: string | null = null;
  try {
    const store = session();
    stored = store?.getItem(COMPOSE_SOURCE_KEY) ?? null;
    store?.removeItem(COMPOSE_SOURCE_KEY);
  } catch {
    stored = null;
  }
  const known: ComposeOpenSource[] = ['list', 'thread', 'rail', 'compose', 'profile', 'sendids', 'palette', 'draft'];
  if (stored && (known as string[]).includes(stored)) return stored as ComposeOpenSource;
  return new URLSearchParams(search).has('sendids') ? 'sendids' : null;
}

/**
 * Open "Ny besked" with a GET of `?type=nybesked` from every state (list,
 * folder rail, thread, compose, palette, profile). No postback, no
 * sessionStorage hand-over between pages.
 */
export function startNewMessage(
  schoolId: string,
  source: ComposeOpenSource = 'list',
  sendIds?: string | null,
): void {
  rememberComposeSource(source);
  window.location.href = composeUrl(window.location.origin, schoolId, sendIds);
}

/**
 * Remove the hand-over keys older versions wrote. Nothing reads them any more:
 * compose never auto-posts NewMessageLnk or AddRecipient on page load.
 */
export function clearLegacyComposeKeys(): void {
  const store = session();
  if (!store) return;
  try {
    store.removeItem(COMPOSE_NEW_FLAG);
    store.removeItem(COMPOSE_TO_KEY);
  } catch {
    // Ignore.
  }
}

/** Kept for callers of the old API: clears the legacy flag and never asks for a postback. */
export function consumeComposeNewFlag(): false {
  clearLegacyComposeKeys();
  return false;
}

/** `beskeder_folder_switch {via, ok}`; best effort, enum only. */
export function trackFolderSwitch(via: 'iframe' | 'get', ok: boolean): void {
  try {
    const id = getContentDistinctId();
    if (id) capture('beskeder_folder_switch', id, { via, ok });
  } catch {
    // Telemetry never blocks navigation.
  }
}

/**
 * Show a folder with a plain GET of `?mappeid=<id>`. Used from the thread and
 * compose pages (their form posts back to their own state, so a folder
 * postback there would just show the same thread again) and as the list
 * page's fallback when the no-reload switch fails or takes too long.
 */
export function goToFolder(schoolId: string, folderId: string): void {
  trackFolderSwitch('get', true);
  window.location.href = folderUrl(window.location.origin, schoolId, folderId);
}
