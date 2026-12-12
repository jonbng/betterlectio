// UI + telemetry for "BetterLectio stepped aside and is showing Lectio's own
// page". Used when a page's parser health contract fails, when an injector
// throws, and when the remote kill switch sets a page to native.
//
// The pill is plain DOM with inline styles so it works even when the
// redesign (and its CSS tokens) is completely off.

import { captureOncePerSessionByKey, getContentDistinctId } from '@/lib/posthog';

export const DEFAULT_FALLBACK_MESSAGE = 'Viser Lectio’s egen side — vi kigger på det';

const PILL_ID = 'il-native-fallback-pill';

export type FallbackSource = 'contract' | 'exception' | 'remote';

/** Lectio path without query string or school id, e.g. /lectio/:school/opgaverelev.aspx */
export function sanitizedPagePath(pathname: string): string {
  return pathname
    .split('?')[0]
    .replace(/^\/lectio\/\d+\//i, '/lectio/:school/')
    .replace(/\d{4,}/g, ':id')
    .toLowerCase();
}

/**
 * Show a small, dismissible notice. Calling it again replaces the text, so
 * a page never shows more than one pill.
 */
export function showNativeFallbackPill(message?: string | null): void {
  try {
    const text = (message && message.trim()) || DEFAULT_FALLBACK_MESSAGE;
    const existing = document.getElementById(PILL_ID);
    if (existing) {
      const label = existing.querySelector('[data-il-pill-label]');
      if (label) label.textContent = text;
      return;
    }
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => showNativeFallbackPill(message), { once: true });
      return;
    }

    const pill = document.createElement('div');
    pill.id = PILL_ID;
    pill.setAttribute('role', 'status');
    pill.setAttribute('style', [
      'position:fixed',
      'left:16px',
      'bottom:16px',
      'z-index:2147482000',
      'display:inline-flex',
      'align-items:center',
      'gap:8px',
      'max-width:calc(100vw - 32px)',
      'padding:6px 6px 6px 12px',
      'border-radius:999px',
      'border:1px solid oklch(0.5 0.02 265 / 0.2)',
      'background:oklch(0.99 0.004 265 / 0.95)',
      'color:oklch(0.35 0.02 265)',
      'box-shadow:0 4px 16px oklch(0 0 0 / 0.12)',
      'font-family:Geist,Inter,system-ui,sans-serif',
      'font-size:12px',
      'line-height:1.3',
      'backdrop-filter:blur(6px)',
    ].join(';'));

    const dot = document.createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.setAttribute('style', 'width:6px;height:6px;border-radius:999px;background:oklch(0.75 0.15 75);flex:none');

    const label = document.createElement('span');
    label.setAttribute('data-il-pill-label', '');
    label.textContent = text;

    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Luk');
    close.textContent = '×';
    close.setAttribute('style', [
      'all:unset',
      'cursor:pointer',
      'width:20px',
      'height:20px',
      'display:inline-flex',
      'align-items:center',
      'justify-content:center',
      'border-radius:999px',
      'font-size:14px',
      'color:oklch(0.5 0.02 265)',
    ].join(';'));
    close.addEventListener('click', () => pill.remove());

    pill.append(dot, label, close);
    document.body.appendChild(pill);
  } catch {
    // Never let the notice break the fallback itself.
  }
}

/**
 * One `page_fallback` event per tab session per page/source/reason. Only the
 * sanitized path, page key and a static reason code are sent.
 */
export function reportPageFallback(page: string, source: FallbackSource, reason: string): void {
  try {
    const distinctId = getContentDistinctId();
    if (!distinctId) return;
    const path = sanitizedPagePath(window.location.pathname);
    captureOncePerSessionByKey(`page_fallback:${page}:${source}:${reason}`, 'page_fallback', distinctId, {
      page,
      source,
      reason: reason.slice(0, 80),
      // Override auto properties so no query string (elevid etc.) is sent.
      $current_url: `${window.location.origin}${path}`,
      $pathname: path,
      page_path: path,
    });
  } catch {
    // Telemetry is best effort.
  }
}
