// MAIN-world client for the isolated-world Lectio request queue
// (lib/lectio-fetch.ts). MAIN-world content scripts can't share the queue's
// globals, so they ask the isolated world over DOM events. When the
// BetterLectio shell isn't running on this page (no bridge marker), there is
// no queue to collide with and a plain fetch is used.

import { BRIDGE_REQUEST_EVENT, BRIDGE_RESPONSE_EVENT, type BridgeResponse } from './lectio-fetch';

export interface BridgedGetResult {
  ok: boolean;
  url: string;
  /** The queue found the Lectio session logged out (`LectioLoggedOutError`). */
  loggedOut?: boolean;
}

export async function bridgedLectioGet(url: string, timeoutMs = 10_000): Promise<BridgedGetResult> {
  if (document.documentElement?.getAttribute('data-bl-lectio-bridge') !== '1') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
      return { ok: response.ok, url: response.url };
    } finally {
      clearTimeout(timer);
    }
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const onResponse = (event: Event) => {
      let res: BridgeResponse;
      try {
        res = JSON.parse(String((event as CustomEvent).detail)) as BridgeResponse;
      } catch {
        return;
      }
      if (res.id !== id) return;
      clearTimeout(timer);
      document.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
      resolve(res.error === 'LectioLoggedOutError' ? { ok: false, url: res.url, loggedOut: true } : { ok: res.ok, url: res.url });
    };
    const timer = setTimeout(() => {
      document.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
      resolve({ ok: false, url });
    }, timeoutMs);
    document.addEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
    document.dispatchEvent(new CustomEvent(BRIDGE_REQUEST_EVENT, { detail: JSON.stringify({ id, url, lane: 'page' }) }));
  });
}

/**
 * Reload the page, but only once the isolated-world queue has no Lectio
 * request in flight: unloading would cut off a request whose answer may
 * carry a rotated autologin key, and the reload itself presents the key.
 * Without the BetterLectio shell there is no queue, so it reloads at once.
 */
export function bridgedReloadWhenIdle(ackTimeoutMs = 1_000): void {
  if (document.documentElement?.getAttribute('data-bl-lectio-bridge') !== '1') {
    location.reload();
    return;
  }
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let acked = false;
  const onResponse = (event: Event) => {
    try {
      const res = JSON.parse(String((event as CustomEvent).detail)) as BridgeResponse;
      if (res.id !== id) return;
    } catch {
      return;
    }
    acked = true;
    document.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
  };
  document.addEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
  document.dispatchEvent(
    new CustomEvent(BRIDGE_REQUEST_EVENT, { detail: JSON.stringify({ id, url: location.href, kind: 'reload' }) }),
  );
  setTimeout(() => {
    document.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
    // The shell did not answer (e.g. it crashed): fall back to a plain reload.
    if (!acked) location.reload();
  }, ackTimeoutMs);
}
