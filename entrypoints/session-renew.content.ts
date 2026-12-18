import { bridgedLectioGet, bridgedReloadWhenIdle } from '@/lib/lectio-fetch-bridge';
import {
  isRenewedResponse,
  isSafeToPing,
  keepAlivePingUrl,
  lastAuthenticatedPageLoad,
  lastKnownAlive,
  shouldProactivelyRenew,
} from '@/lib/session-keepalive';

// Suppresses Lectio's session timeout dialogs and proactively renews the session.
// Lets SessionHelper run normally — only intercepts the DOM dialogs it creates.

let renewInFlight: Promise<boolean> | null = null;
/** This tab's last ping that proved the session alive. */
let lastPingOkAt: number | null = null;

function getLastAuthenticatedPageLoadValue(): number | null {
  return lastAuthenticatedPageLoad(document.cookie);
}

function wasSessionRenewed(previousValue: number | null): boolean {
  const nextValue = getLastAuthenticatedPageLoadValue();
  if (nextValue === null) return false;
  if (previousValue === null) return true;
  return nextValue > previousValue;
}

function knownAliveAt(): number | null {
  return lastKnownAlive(document.cookie, lastPingOkAt);
}

/**
 * After a confirmed renewal, do what Lectio's own "Forlæng session" handler
 * does: stamp `LastAuthenticatedPageLoad2` (same attributes as
 * LectioCookie.setCookieGlobal). Lectio's timer then stops warning, other
 * tabs see the session as alive, and we don't ping again every minute.
 */
function markSessionRenewed(now: number) {
  lastPingOkAt = now;
  try {
    document.cookie = `LastAuthenticatedPageLoad2=${now}; path=/; secure; samesite=strict`;
  } catch {
    // Cookie writes can be blocked; the in-memory stamp still applies.
  }
}

// Draft autosave contract with lib/use-draft.ts (isolated world). DOM
// attributes and events are shared between worlds; nothing else is.
const DRAFT_DIRTY_ATTR = 'data-bl-draft-dirty';
const DRAFT_FLUSH_EVENT = 'betterlectio:drafts-flush';
const DRAFT_FLUSH_REQUEST_ATTR = 'data-bl-drafts-flush-request';
const DRAFT_FLUSHED_ATTR = 'data-bl-drafts-flushed';
const DRAFT_FLUSH_TIMEOUT_MS = 2_000;

function hasDirtyDraft(): boolean {
  return document.documentElement.getAttribute(DRAFT_DIRTY_ATTR) === '1';
}

/** Ask the content script to persist every open draft; resolves on ack or timeout. */
function flushDrafts(): Promise<void> {
  const root = document.documentElement;
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  root.setAttribute(DRAFT_FLUSH_REQUEST_ATTR, token);
  document.dispatchEvent(new CustomEvent(DRAFT_FLUSH_EVENT));
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (root.getAttribute(DRAFT_FLUSHED_ATTR) === token || Date.now() - started > DRAFT_FLUSH_TIMEOUT_MS) {
        resolve();
        return;
      }
      window.setTimeout(check, 50);
    };
    check();
  });
}

function setDialogHidden(dialog: HTMLElement, hidden: boolean) {
  dialog.style.visibility = hidden ? 'hidden' : '';
  dialog.style.pointerEvents = hidden ? 'none' : '';
}

function clickElement(element: HTMLElement) {
  element.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window,
    }),
  );
}

async function renewSession(): Promise<boolean> {
  if (renewInFlight) return renewInFlight;

  const now = Date.now();
  const pingUrl = keepAlivePingUrl(window.location.href, now);
  if (!pingUrl) return false;
  // The session may already be gone: a ping would then be answered through
  // the single-use autologin key. Leave that to a real page load.
  if (!isSafeToPing(knownAliveAt(), now)) return false;

  renewInFlight = (async () => {
    try {
      // Through the extension's serialized Lectio queue (isolated world), so
      // the keepalive never races another extension request.
      const response = await bridgedLectioGet(pingUrl, 8_000);
      if (!isRenewedResponse(response)) return false;
      markSessionRenewed(Date.now());
      return true;
    } catch {
      return false;
    } finally {
      renewInFlight = null;
    }
  })();

  return renewInFlight;
}

export default defineContentScript({
  matches: ['*://*.lectio.dk/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    const isSessionDialog = (dialog: HTMLElement): boolean => {
      const text = (dialog.textContent || '').replace(/\s+/g, ' ').trim();
      return (
        text.includes('Din session udløber snart') ||
        text.includes('Klik herunder for at forlænge sessionen') ||
        text.includes('Din session er udløbet') ||
        text.includes('Klik herunder for at genindlæse siden') ||
        text.includes('Sessionsudløb') ||
        text.includes('Session udløbet')
      );
    };

    const handleDialog = (dialog: HTMLElement) => {
      if (!isSessionDialog(dialog)) return;

      const text = (dialog.textContent || '').replace(/\s+/g, ' ').trim();

      if (text.includes('Din session udløber snart')) {
        const dialogEl = dialog;
        if (dialogEl.dataset.ilRenewHandled === '1') return;
        dialogEl.dataset.ilRenewHandled = '1';
        setDialogHidden(dialogEl, true);

        const previousAuth = getLastAuthenticatedPageLoadValue();

        const renewButton = Array.from(dialog.querySelectorAll('button')).find((button) =>
          /forlæng session/i.test(button.textContent || ''),
        ) as HTMLButtonElement | undefined;

        if (renewButton) clickElement(renewButton);

        window.setTimeout(() => {
          if (!dialogEl.isConnected) return;

          const renewedByNativeHandler = wasSessionRenewed(previousAuth);
          if (renewedByNativeHandler) {
            dialog.remove();
            console.log('[BetterLectio] Session warning auto-confirmed');
            return;
          }

          renewSession().then((renewed) => {
            const didRenew = renewed || wasSessionRenewed(previousAuth);
            if (didRenew) {
              dialog.remove();
              console.log('[BetterLectio] Session warning suppressed after successful renewal');
            } else {
              dialogEl.dataset.ilRenewHandled = '0';
              setDialogHidden(dialogEl, false);
              console.warn('[BetterLectio] Session renewal failed; keeping warning dialog');
            }
          });
        }, 750);

        return;
      }

      if (text.includes('Din session er udløbet')) {
        if (dialog.dataset.ilExpiredHandled === '1') return;
        dialog.dataset.ilExpiredHandled = '1';

        if (!hasDirtyDraft()) {
          dialog.remove();
          console.log('[BetterLectio] Session timeout suppressed, reloading');
          bridgedReloadWhenIdle();
          return;
        }

        // The student is typing: a reload would throw the text away. Try to
        // renew in the background first (Lectio's timer can be wrong, e.g.
        // another tab kept the session alive); reload only if the session is
        // really gone, and only after the drafts are saved. renewSession()
        // refuses when the session may already be dead, so this never makes
        // Lectio fall back to the autologin key.
        setDialogHidden(dialog, true);
        void renewSession().then(async (renewed) => {
          if (renewed) {
            dialog.remove();
            console.log('[BetterLectio] Session still alive; kept page with unsent draft');
            return;
          }
          await flushDrafts();
          dialog.remove();
          console.log('[BetterLectio] Session expired; drafts saved, reloading');
          bridgedReloadWhenIdle();
        });
      }
    };

    const scanDialogs = (root: ParentNode) => {
      root.querySelectorAll?.('.ui-dialog').forEach((dialog) => {
        if (dialog instanceof HTMLElement) handleDialog(dialog);
      });

      if (root instanceof HTMLElement && root.classList.contains('ui-dialog')) {
        handleDialog(root);
      }
    };

    // Popup suppression: watch for jQuery UI dialogs SessionHelper appends to body
    const setupObserver = () => {
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'childList') {
            for (const node of mutation.addedNodes) {
              if (node instanceof HTMLElement) scanDialogs(node);
            }
            continue;
          }

          if (
            mutation.type === 'attributes' &&
            mutation.target instanceof HTMLElement &&
            mutation.target.classList.contains('ui-dialog')
          ) {
            handleDialog(mutation.target);
          }
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'aria-hidden'],
      });

      scanDialogs(document.body);
    };

    if (document.body) {
      setupObserver();
    } else {
      document.addEventListener('DOMContentLoaded', setupObserver, { once: true });
    }

    // Proactive renewal: ping before the 50-min warning threshold, but only
    // while the session is surely still alive (see MAX_SAFE_IDLE_MS).
    const shouldRenew = (): boolean => {
      if (document.hidden) return false;
      return shouldProactivelyRenew(knownAliveAt(), Date.now());
    };

    const checkAndRenew = () => {
      if (shouldRenew()) {
        renewSession().then((renewed) => {
          if (renewed) {
            console.log('[BetterLectio] Proactive session renewal triggered');
          } else {
            console.warn('[BetterLectio] Proactive renewal attempted but not confirmed');
          }
        });
      }
    };

    const startProactiveRenewal = () => {
      document.addEventListener('visibilitychange', checkAndRenew);
      setInterval(checkAndRenew, 60_000);
    };

    if (document.readyState === 'complete') {
      startProactiveRenewal();
    } else {
      window.addEventListener('load', startProactiveRenewal, { once: true });
    }
  },
});
