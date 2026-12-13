import { newMessage } from './beskeder-parser';

/** Set before navigating to the inbox so the list page opens compose right away. */
export const COMPOSE_NEW_FLAG = 'bl-compose-new';
const FLAG_MAX_AGE_MS = 60_000;

/**
 * Open "Ny besked". The list page has Lectio's own new-message postback; the
 * thread and compose pages don't, so they go to the inbox first and the list
 * page then runs the same postback (the native path, no new write).
 */
export function startNewMessage(schoolId: string): void {
  if (document.getElementById('s_m_Content_Content_NewMessageLnk')) {
    newMessage();
    return;
  }
  try {
    sessionStorage.setItem(COMPOSE_NEW_FLAG, String(Date.now()));
  } catch {
    // Without storage the user lands on the inbox and clicks again.
  }
  window.location.href = `${window.location.origin}/lectio/${schoolId}/beskeder2.aspx?mappeid=-70`;
}

/** True (once) when the previous page asked for compose within the last minute. */
export function consumeComposeNewFlag(now: number = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(COMPOSE_NEW_FLAG);
    if (!raw) return false;
    sessionStorage.removeItem(COMPOSE_NEW_FLAG);
    const at = Number(raw);
    return Number.isFinite(at) && now - at >= 0 && now - at < FLAG_MAX_AGE_MS;
  } catch {
    return false;
  }
}
