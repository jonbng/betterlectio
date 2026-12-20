// UI + telemetry for "BetterLectio stepped aside and is showing Lectio's own
// page". Used when a page's parser health contract (or the was-non-empty
// guard) fails, when an injector throws, and when the remote kill switch sets
// a page to native.
//
// The pill is plain DOM with inline styles so it works even when the
// redesign (and its CSS tokens) is completely off. For contract/guard
// fallbacks it offers "Vis BetterLectio alligevel": a per-tab, per-page
// override (sessionStorage) for students who can see that our check was
// wrong. The next load renders anyway and reports `contract_ignored`.

import { captureOncePerSessionByKey, getContentDistinctId } from '@/lib/posthog';
import { remoteConfigTelemetry, type RemoteConfigAgeBucket } from '@/lib/remote-config';
import { lectioVersionFromDocument, schoolIdFromPath } from '@/lib/parser-health';
import { ELEVAFLEVERING_PARSE_REASON } from '@/lib/elevaflevering-route';

export const DEFAULT_FALLBACK_MESSAGE = 'Viser Lectio’s egen side — vi kigger på det';
export const SHOW_ANYWAY_LABEL = 'Vis BetterLectio alligevel';

const PILL_ID = 'il-native-fallback-pill';

/** `user`: the student chose "Åbn i Lectio" for this one page load. */
export type FallbackSource = 'contract' | 'guard' | 'exception' | 'remote' | 'user';

// ── Session override ("Vis BetterLectio alligevel") ─────────────────────

export const SHOW_ANYWAY_STORAGE_PREFIX = 'bl-show-anyway:';

interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function tabStorage(): SessionStore | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Fallback reasons with nothing to show even if the student insists: the
 * injector throws before it has anything to render (the served page is not
 * one we can read at all), and the override is only honoured inside
 * ParseRunTracker.check(). A button there would just reload into the same
 * fallback.
 */
const NOTHING_TO_SHOW_REASONS: ReadonlySet<string> = new Set([ELEVAFLEVERING_PARSE_REASON]);

/** Does this fallback get the "Vis BetterLectio alligevel" button? */
export function offersShowAnyway(source: FallbackSource, reason: string): boolean {
  if (source !== 'contract' && source !== 'guard') return false;
  return !NOTHING_TO_SHOW_REASONS.has(reason);
}

/** True when the student chose to see BetterLectio on `page` in this tab. */
export function hasShowAnywayOverride(page: string, storage: SessionStore | null = tabStorage()): boolean {
  try {
    return storage?.getItem(`${SHOW_ANYWAY_STORAGE_PREFIX}${page}`) === '1';
  } catch {
    return false;
  }
}

export function setShowAnywayOverride(page: string, storage: SessionStore | null = tabStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(`${SHOW_ANYWAY_STORAGE_PREFIX}${page}`, '1');
    return true;
  } catch {
    return false;
  }
}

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
export interface FallbackPillOptions {
  /** Adds the "Vis BetterLectio alligevel" button (contract/guard fallbacks only). */
  onShowAnyway?: () => void;
}

function showAnywayButton(onShowAnyway: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('data-il-pill-show-anyway', '');
  button.textContent = SHOW_ANYWAY_LABEL;
  button.setAttribute('style', [
    'all:unset',
    'cursor:pointer',
    'padding:2px 8px',
    'border-radius:999px',
    'font-weight:600',
    'color:oklch(0.45 0.18 265)',
    'background:oklch(0.54 0.2 265 / 0.1)',
    'white-space:nowrap',
  ].join(';'));
  button.addEventListener('click', () => {
    button.disabled = true;
    onShowAnyway();
  });
  return button;
}

export function showNativeFallbackPill(message?: string | null, options: FallbackPillOptions = {}): void {
  try {
    const text = (message && message.trim()) || DEFAULT_FALLBACK_MESSAGE;
    const existing = document.getElementById(PILL_ID);
    if (existing) {
      const label = existing.querySelector('[data-il-pill-label]');
      if (label) label.textContent = text;
      if (options.onShowAnyway && !existing.querySelector('[data-il-pill-show-anyway]')) {
        existing.insertBefore(showAnywayButton(options.onShowAnyway), existing.lastElementChild);
      }
      return;
    }
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => showNativeFallbackPill(message, options), { once: true });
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

    pill.append(dot, label);
    if (options.onShowAnyway) pill.append(showAnywayButton(options.onShowAnyway));
    pill.append(close);
    document.body.appendChild(pill);
  } catch {
    // Never let the notice break the fallback itself.
  }
}

export interface PageFallbackExtra {
  /** Server id of the remote rule that forced native (source remote). */
  ruleId?: string | null;
}

export interface PageFallbackEnv {
  origin: string;
  pathname: string;
  doc: Document | null;
  rcRev: string | null;
  rcAgeBucket: RemoteConfigAgeBucket;
}

/** `page_fallback` properties: static codes, numeric school id, no query strings. */
export function buildPageFallbackProperties(
  page: string,
  source: FallbackSource,
  reason: string,
  extra: PageFallbackExtra,
  env: PageFallbackEnv,
): Record<string, unknown> {
  const path = sanitizedPagePath(env.pathname);
  return {
    page,
    source,
    reason: reason.replace(/[^a-z0-9:_*-]/gi, '_').slice(0, 80),
    school_id: schoolIdFromPath(env.pathname),
    lectio_version: env.doc ? lectioVersionFromDocument(env.doc) : null,
    rule_id: extra.ruleId ?? null,
    rc_rev: env.rcRev,
    rc_age_bucket: env.rcAgeBucket,
    // Override auto properties so no query string (elevid etc.) is sent.
    $current_url: `${env.origin}${path}`,
    $pathname: path,
    page_path: path,
  };
}

/**
 * One `page_fallback` event per tab session per page/source/reason.
 */
export function reportPageFallback(page: string, source: FallbackSource, reason: string, extra: PageFallbackExtra = {}): void {
  try {
    const distinctId = getContentDistinctId();
    if (!distinctId) return;
    const { rcRev, rcAgeBucket } = remoteConfigTelemetry();
    const props = buildPageFallbackProperties(page, source, reason, extra, {
      origin: window.location.origin,
      pathname: window.location.pathname,
      doc: document,
      rcRev,
      rcAgeBucket,
    });
    captureOncePerSessionByKey(`page_fallback:${page}:${source}:${reason}`, 'page_fallback', distinctId, props);
  } catch {
    // Telemetry is best effort.
  }
}
