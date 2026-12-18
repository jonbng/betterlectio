/**
 * Redirect only the bare messages landing page to Lectio's "Nyeste" folder.
 *
 * Lectio uses query parameters for server-rendered message states. In
 * particular, thread pages canonicalize themselves to
 * `?type=visbesked&id=<threadId>`. Treating every URL without `mappeid` as the
 * landing page sends those valid states straight back to the message list.
 *
 * A native postback we fire ourselves also lands on a query-less URL (the
 * form's action has no query) before Lectio's own script rewrites the address
 * bar. Redirecting then would throw away Lectio's answer (compose, search
 * result, thread), so the redirect additionally requires a plain list DOM and
 * no postback of ours within the last 10 seconds.
 */

/** sessionStorage key written by `submitPostBack` (lib/aspnet-postback.ts). */
export const POSTBACK_MARKER_KEY = 'bl-postback-at';
export const POSTBACK_MARKER_WINDOW_MS = 10_000;

export interface MessagesDomState {
  /** `#s_m_Content_Content_ListGridSelectionTree` (the folder tree of the list page). */
  hasListTree: boolean;
  /** Any element whose id ends with `MessageThreadCtrl_messageThreadHeaderDiv`. */
  hasThreadHeader: boolean;
  /** Compose controls (recipient editor / add-recipient box / title box). */
  hasComposeControls: boolean;
}

export interface RedirectContext {
  dom: MessagesDomState;
  /** Value of the `bl-postback-at` marker, if any. */
  lastPostbackAt?: number | null;
  now?: number;
}

/** Read the three DOM signals from a Lectio document. */
export function readMessagesDomState(doc: Document): MessagesDomState {
  return {
    hasListTree: !!doc.getElementById('s_m_Content_Content_ListGridSelectionTree'),
    hasThreadHeader: !!doc.querySelector('[id$="MessageThreadCtrl_messageThreadHeaderDiv"]'),
    hasComposeControls: !!doc.querySelector(
      '[id$="MessageThreadCtrl_RecipientsEditMode"], input[id$="addRecipientDD_inp"], [id$="AddRecipientBtn"]',
    ),
  };
}

/** A plain list page: folder tree, no thread, no compose controls. */
export function isPlainListDom(dom: MessagesDomState): boolean {
  return dom.hasListTree && !dom.hasThreadHeader && !dom.hasComposeControls;
}

/** True while our own postback is younger than the marker window. */
export function postbackIsRecent(lastPostbackAt: number | null | undefined, now: number = Date.now()): boolean {
  if (lastPostbackAt == null || !Number.isFinite(lastPostbackAt)) return false;
  const age = now - lastPostbackAt;
  return age >= 0 && age < POSTBACK_MARKER_WINDOW_MS;
}

export function readPostbackMarker(): number | null {
  try {
    const raw = window.sessionStorage.getItem(POSTBACK_MARKER_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function writePostbackMarker(now: number = Date.now()): void {
  try {
    window.sessionStorage.setItem(POSTBACK_MARKER_KEY, String(now));
  } catch {
    // Without storage the redirect falls back to the DOM check alone.
  }
}

export function shouldRedirectMessagesToNewest(
  pathname: string,
  search: string,
  enabled: boolean,
  context?: RedirectContext,
): boolean {
  if (!enabled || !/\/beskeder2\.aspx$/i.test(pathname)) return false;
  if (new URLSearchParams(search).size !== 0) return false;
  // Without DOM evidence we do not know what Lectio answered: stay.
  if (!context) return false;
  if (!isPlainListDom(context.dom)) return false;
  return !postbackIsRecent(context.lastPostbackAt, context.now ?? Date.now());
}
