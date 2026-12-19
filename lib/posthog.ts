import { getCachedProfile } from '@/lib/profile-cache';
import { getRecentUrls } from '@/lib/url-history';
import { safeGetManifest } from '@/lib/safe-runtime';
import {
  isExtensionContextInvalidatedError,
  isTransientNetworkError,
} from '@/lib/supabase-error-noise';
import { sanitizeTelemetryProperties, toPathnameOnly } from './telemetry-sanitize';
import { POSTHOG_MESSAGE_TYPE, encodeError, type PostHogWireCall } from './posthog-wire';

const IS_DEV = import.meta.env.DEV;

// ── Analytics opt-out ────────────────────────────────────────────────
// Works in both content scripts (localStorage) and background/service workers
// (browser.storage.local). Content scripts sync the flag on settings change.

const OPT_OUT_STORAGE_KEY = 'bl-analytics-opt-out';

function isOptedOut(): boolean {
  if (IS_DEV) return true;
  // Fast path: check cached value (set by syncOptOutToExtensionStorage or loadOptOutFlag)
  if (_optOutCached !== undefined) return _optOutCached;
  // Fallback: try localStorage (content script context)
  try {
    const stored = localStorage.getItem('bl-feature-settings') ?? localStorage.getItem('il-feature-settings');
    if (!stored) return false;
    return JSON.parse(stored)?.behavior?.analyticsOptOut === true;
  } catch {
    // localStorage not available (background/service worker) — default to false,
    // the async loadOptOutFlag() will update _optOutCached on next tick
    return false;
  }
}

let _optOutCached: boolean | undefined;

/**
 * Sync the analytics opt-out flag to browser.storage.local so the background
 * script can read it. Call this whenever the setting changes.
 */
export function syncOptOutToExtensionStorage(optedOut: boolean): void {
  _optOutCached = optedOut;
  try {
    browser.storage.local.set({ [OPT_OUT_STORAGE_KEY]: optedOut });
  } catch {
    // Non-critical
  }
}

/**
 * Load the opt-out flag from browser.storage.local (for background/service worker).
 * Call once at startup in contexts without localStorage.
 */
export async function loadOptOutFlag(): Promise<void> {
  try {
    const result = await browser.storage.local.get(OPT_OUT_STORAGE_KEY);
    _optOutCached = result[OPT_OUT_STORAGE_KEY] === true;
  } catch {
    _optOutCached = false;
  }
}

// ── Sink (where finished calls go) ───────────────────────────────────
// posthog-node lives only in the background (lib/posthog-node-sink.ts), which
// installs itself with setPostHogSink(). Every other context forwards the
// final, already-gated and sanitised calls there by message, so content
// scripts do not bundle or parse the SDK on every Lectio navigation.

export interface PostHogSink {
  capture(msg: {
    distinctId: string;
    event: string;
    properties: Record<string, unknown>;
    /** ISO time of the original call; the sink's own clock when omitted. */
    timestamp?: string;
  }): void;
  identify(msg: { distinctId: string; properties: Record<string, unknown> }): void;
  captureException(error: unknown, distinctId: string, properties: Record<string, unknown>): void;
  flush(): Promise<void>;
}

let _client: PostHogSink | null = null;
const _identifyFingerprints = new Map<string, string>();

/** Install the sink for this context (background: the posthog-node client). */
export function setPostHogSink(sink: PostHogSink | null): void {
  _client = sink;
}

function postToBackground(call: PostHogWireCall): Promise<unknown> {
  try {
    const pending = browser.runtime.sendMessage({ type: POSTHOG_MESSAGE_TYPE, call });
    return Promise.resolve(pending).catch(() => undefined);
  } catch {
    // Extension context invalidated (orphaned content script) — drop.
    return Promise.resolve(undefined);
  }
}

function createMessageSink(): PostHogSink {
  return {
    capture(msg) {
      void postToBackground({
        op: 'capture',
        distinctId: msg.distinctId,
        event: msg.event,
        properties: msg.properties,
        timestamp: msg.timestamp ?? new Date().toISOString(),
      });
    },
    identify(msg) {
      void postToBackground({ op: 'identify', distinctId: msg.distinctId, properties: msg.properties });
    },
    captureException(error, distinctId, properties) {
      const g = globalThis as { _posthogChunkIds?: Record<string, string>; _debugIds?: Record<string, string> };
      void postToBackground({
        op: 'exception',
        error: encodeError(error),
        distinctId,
        properties,
        chunkIds: g._posthogChunkIds,
        debugIds: g._debugIds,
      });
    },
    async flush() {
      await postToBackground({ op: 'flush' });
    },
  };
}

export const ANALYTICS_EVENTS = {
  appActive: 'app_active',
  appLoadCompleted: 'app_load_completed',
  loadCompleted: 'load_completed',
  authLoginStarted: 'auth_login_started',
  authLoginCompleted: 'auth_login_completed',
  authLoginFailed: 'auth_login_failed',
  authSessionLost: 'auth_session_lost',
  authLoggedOut: 'auth_logged_out',
  authSupabaseCompleted: 'auth_supabase_completed',
  authSupabaseFailed: 'auth_supabase_failed',
  referralShared: 'referral_shared',
  featureUsed: 'feature_used',
} as const;

const LEGACY_EVENT_NAMES: Readonly<Record<string, string>> = {
  'login_started': ANALYTICS_EVENTS.authLoginStarted,
  'login_completed': ANALYTICS_EVENTS.authLoginCompleted,
  'login_failed': ANALYTICS_EVENTS.authLoginFailed,
  'lectio session lost': ANALYTICS_EVENTS.authSessionLost,
  'logged_out': ANALYTICS_EVENTS.authLoggedOut,
  'supabase auth succeeded': ANALYTICS_EVENTS.authSupabaseCompleted,
  'supabase auth failed': ANALYTICS_EVENTS.authSupabaseFailed,
  'referral share link copied': ANALYTICS_EVENTS.referralShared,
  'feature used': ANALYTICS_EVENTS.featureUsed,
  'extension installed': 'extension_installed',
  'extension updated': 'extension_updated',
  'betterlectio bypass engaged': 'betterlectio_bypass_engaged',
  'lectio native error': 'lectio_native_error',
  'setting changed': 'setting_changed',
  'theme changed': 'theme_changed',
  'betterlectio profile updated': 'betterlectio_profile_updated',
  'settings synced from cloud': 'settings_synced_from_cloud',
  'settings sync failed': 'settings_sync_failed',
};

function canonicalEventName(event: string): string {
  return LEGACY_EVENT_NAMES[event] ?? event.replaceAll(' ', '_');
}

const ALLOWED_EVENTS = new Set([
  'app_active',
  'app_load_completed',
  'load_completed',
  'feedback_submitted',
  'onboarding_started',
  'onboarding_completed',
  // Once per user each: first-run tour outcome, update notes, store rating answer.
  'tour_finished',
  'whats_new_shown',
  'rating_prompt_answered',
  'extension_installed',
  'extension_updated',
  'betterlectio_bypass_engaged',
  'page_fallback',
  'parser_run',
  'mobile_app_invite_success_shown',
  'mobile_app_invite_shown',
  'mobile_app_invite_dismissed',
  'mobile_app_invite_opened',
  'mobile_app_qr_rendered',
  'mobile_app_qr_scan_observed',
  'referral_shared',
  'auth_supabase_completed',
  'auth_supabase_failed',
  'auth_session_lost',
  'auth_logged_out',
  // Beskeder health (enum properties only, never subjects, bodies or names).
  'beskeder_compose_opened',
  'beskeder_folder_switch',
  'beskeder_send_result',
  'beskeder_form_unexpected',
]);
const FEATURE_SAMPLE_RATE = 0.1;

function sampleFraction(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x100000000;
}

function shouldCaptureEvent(event: string, distinctId: string): boolean {
  if (ALLOWED_EVENTS.has(event)) return true;
  if (event !== ANALYTICS_EVENTS.featureUsed) return false;

  // A stable monthly cohort keeps comparisons internally consistent while
  // using roughly one tenth of the former feature-event volume.
  const month = new Date().toISOString().slice(0, 7);
  return sampleFraction(`${month}:${distinctId}`) < FEATURE_SAMPLE_RATE;
}

/**
 * Await PostHog flush — guarantees enqueued events reach the server before a
 * caller-initiated navigation (e.g. `window.location.reload()` that would
 * otherwise kill any in-flight fetch). Resolves even on error; never throws.
 */
export async function flushAnalytics(): Promise<void> {
  try {
    if (!_client) return;
    await _client.flush();
  } catch {
    // Non-critical
  }
}

function getClient(): PostHogSink {
  if (_client) return _client;
  _client = createMessageSink();
  return _client;
}

// ── Auto properties (replaces what posthog-js would capture) ────────

function getAutoProperties(): Record<string, unknown> {
  try {
    const version = typeof browser !== 'undefined'
      ? safeGetManifest()?.version
      : undefined;
    return {
      platform: 'extension',
      app_version: version,
      $browser: getBrowserName(),
      $os: navigator.platform,
      $screen_height: screen.height,
      $screen_width: screen.width,
      $current_url: window.location.pathname,
      $pathname: window.location.pathname,
      extension_version: version,
    };
  } catch {
    return {};
  }
}

/** Return a case-stable page slug for analytics breakdowns. */
export function getPageSlug(pathname?: string): string {
  try {
    const path = pathname ?? window.location.pathname;
    return path.split('/').pop()?.split('?')[0]?.toLowerCase() || 'unknown';
  } catch {
    return 'unknown';
  }
}

function getBrowserName(): string {
  try {
    const ua = navigator.userAgent;
    if (ua.includes('Firefox')) return 'Firefox';
    if (ua.includes('Edg/')) return 'Edge';
    if (ua.includes('Chrome')) return 'Chrome';
    return 'Other';
  } catch {
    return 'Unknown';
  }
}

// ── Distinct ID: canonical Lectio student only (no anonymous) ─────────

const LECTIO_DISTINCT_PREFIX = 'lectio:';

/**
 * Raw Lectio elevid / `students.id` — bounded alphanumerics only.
 * Rejects empty, whitespace-only, or odd strings so we never emit events
 * under a garbage distinct id.
 */
function isValidRawStudentId(raw: string | null | undefined): boolean {
  if (raw == null) return false;
  const s = String(raw).trim();
  if (!s || s.length > 48) return false;
  return /^[0-9A-Za-z_-]+$/.test(s);
}

/**
 * True when `distinctId` is our canonical PostHog id for a Lectio student
 * (`lectio:` + non-empty elevid). All SDK calls funnel through this check.
 */
export function isLectioStudentDistinctId(distinctId: string | null | undefined): distinctId is string {
  if (!distinctId || typeof distinctId !== 'string') return false;
  if (!distinctId.startsWith(LECTIO_DISTINCT_PREFIX)) return false;
  return isValidRawStudentId(distinctId.slice(LECTIO_DISTINCT_PREFIX.length));
}

function requireLectioStudentDistinctId(distinctId: string | null | undefined): string | undefined {
  return isLectioStudentDistinctId(distinctId) ? distinctId : undefined;
}

// ── Public helpers ───────────────────────────────────────────────────

/**
 * Build the distinct ID from a known Lectio student ID.
 * Synchronous — use when the studentId is available.
 */
export function getDistinctId(studentId: string): string {
  return `${LECTIO_DISTINCT_PREFIX}${String(studentId).trim()}`;
}

/**
 * Resolved Lectio distinct ID in a content-script / page context when callers
 * don't have `studentId` handy. Uses the same sources as iframe-post error
 * reporting so `captureException(err, undefined, …)` still attributes to the
 * logged-in student when possible (never anonymous — returns undefined if unknown).
 */
export function getContentDistinctId(): string | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const sid =
      (window as { __IL_CACHED_PROFILE__?: { studentId?: string | null } }).__IL_CACHED_PROFILE__
        ?.studentId
      ?? getCachedProfile()?.studentId;
    const raw = sid != null ? String(sid).trim() : '';
    if (!isValidRawStudentId(raw)) return undefined;
    return `${LECTIO_DISTINCT_PREFIX}${raw}`;
  } catch {
    return undefined;
  }
}

function resolveDistinctIdForCapture(explicit?: string): string | undefined {
  const trimmed = explicit?.trim();
  const candidate =
    trimmed && trimmed.length > 0 ? trimmed : getContentDistinctId();
  return requireLectioStudentDistinctId(candidate);
}

/**
 * Capture an analytics event.
 * Only call when you have an identified user (distinctId from getDistinctId).
 * Invalid or non-`lectio:` ids are dropped (never anonymous).
 */
export function capture(
  event: string,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const id = requireLectioStudentDistinctId(distinctId);
    if (!id) return;
    const canonicalEvent = canonicalEventName(event);
    if (!shouldCaptureEvent(canonicalEvent, id)) return;
    getClient().capture({
      distinctId: id,
      event: canonicalEvent,
      properties: sanitizeTelemetryProperties({ ...getAutoProperties(), ...properties }),
    });
  } catch {
    // Never let analytics errors surface to the user
  }
}

// ── Anonymous one-tap answers ───────────────────────────────────────
// The single, deliberate exception to "no anonymous events": answers to the
// "Hvorfor skiftede du til Lectio?" prompt (lib/bypass-survey.ts) are sent
// without the student's distinct id so a reason can never be tied back to a
// person. Each answer gets a throwaway id and no person profile. Allowlisted
// separately; only coarse platform/version context is attached.
const ANONYMOUS_EVENTS = new Set(['schedule_bypass_reason']);

function throwawayId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `anon:${crypto.randomUUID()}`;
    }
  } catch {
    // fall through
  }
  return `anon:${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

export function captureAnonymousEvent(event: string, properties: Record<string, unknown>): void {
  try {
    if (isOptedOut()) return;
    if (!ANONYMOUS_EVENTS.has(event)) return;
    const version = typeof browser !== 'undefined' ? safeGetManifest()?.version : undefined;
    getClient().capture({
      distinctId: throwawayId(),
      event,
      properties: sanitizeTelemetryProperties({
        platform: 'extension',
        extension_version: version,
        $browser: getBrowserName(),
        $process_person_profile: false,
        ...properties,
      }),
    });
    void flushAnalytics();
  } catch {
    // Never let analytics errors surface to the user
  }
}

/** True when analytics must not be sent (user opt-out, or a dev build). */
export function isAnalyticsDisabled(): boolean {
  return isOptedOut();
}

/**
 * Identify a user with optional properties.
 * Prefer `identifyIfNeeded` in hot paths (e.g. every page load) to avoid
 * redundant identify calls on every navigation.
 */
export function identify(
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const id = requireLectioStudentDistinctId(distinctId);
    if (!id) return;
    const version = typeof browser !== 'undefined'
      ? safeGetManifest()?.version
      : undefined;
    const studentId = id.slice(LECTIO_DISTINCT_PREFIX.length);
    const personProperties = {
      student_id: studentId,
      platform: 'extension',
      last_platform: 'extension',
      uses_extension: true,
      app_version: version,
      extension_version: version,
      ...properties,
      ...(properties?.school_id != null
        ? { school_id: String(properties.school_id) }
        : {}),
    };
    const fingerprint = JSON.stringify(personProperties);
    if (_identifyFingerprints.get(id) === fingerprint) return;
    getClient().identify({
      distinctId: id,
      // Never send the student's name or class to PostHog.
      properties: sanitizeTelemetryProperties(personProperties, { keepStudentId: true }),
    });
    _identifyFingerprints.set(id, fingerprint);
  } catch {
    // Never let analytics errors surface to the user
  }
}

export function setPersonProperties(
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  identify(distinctId, properties);
}

/**
 * Identify only when the user or their properties have changed. The local
 * cache is shared by tabs so navigation and multi-tab use do not emit repeats.
 */
export function identifyIfNeeded(
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const id = requireLectioStudentDistinctId(distinctId);
    if (!id) return;
    const serialized = JSON.stringify({ schema: 2, id, properties });
    const key = 'bl-posthog-identify';
    if (localStorage.getItem(key) === serialized) return;
    identify(id, properties);
    localStorage.setItem(key, serialized);
  } catch {
    // Non-critical
  }
}

/**
 * Reset PostHog state on logout.
 * Clears the session identify cache so the next login triggers a fresh identify.
 */
export function reset(): void {
  try {
    // Clear identify + once-per-session capture keys
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith('bl-posthog-')) sessionStorage.removeItem(key);
    }
    localStorage.removeItem('bl-posthog-identify');
    _identifyFingerprints.clear();
    // posthog-node has no client-side reset state to clear.
  } catch {
    // Non-critical
  }
}

/**
 * Capture an event at most once per browser session.
 * Useful for events like "extension loaded" that shouldn't fire on every page navigation.
 * Only call when you have an identified user.
 */
export function captureOncePerSession(
  event: string,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  captureOncePerSessionByKey(event, event, distinctId, properties);
}

/** Capture a new session after 30 minutes without a page activation. */
export function captureOncePerSessionWindow(
  event: string,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const id = requireLectioStudentDistinctId(distinctId);
    const canonicalEvent = canonicalEventName(event);
    if (!id || !shouldCaptureEvent(canonicalEvent, id)) return;
    const key = `bl-posthog-session:${canonicalEvent}:${id}`;
    const now = Date.now();
    const previous = Number(localStorage.getItem(key) ?? 0);
    localStorage.setItem(key, String(now));
    if (previous > 0 && now - previous < 30 * 60 * 1000) return;
    getClient().capture({
      distinctId: id,
      event: canonicalEvent,
      properties: sanitizeTelemetryProperties({ ...getAutoProperties(), ...properties }),
    });
  } catch {
    // Non-critical
  }
}

export function captureOncePerSessionByKey(
  keySuffix: string,
  event: string,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const id = requireLectioStudentDistinctId(distinctId);
    if (!id) return;
    const canonicalEvent = canonicalEventName(event);
    if (!shouldCaptureEvent(canonicalEvent, id)) return;
    const key = `bl-posthog-once:${keySuffix}`;
    if (sessionStorage.getItem(key)) return;

    getClient().capture({
      distinctId: id,
      event: canonicalEvent,
      properties: sanitizeTelemetryProperties({ ...getAutoProperties(), ...properties }),
    });
    sessionStorage.setItem(key, '1');
  } catch {
    // Non-critical
  }
}

export function captureFeatureUsedOncePerSession(
  feature: string,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  captureOncePerSessionByKey(
    `feature:${feature}`,
    ANALYTICS_EVENTS.featureUsed,
    distinctId,
    { feature, ...properties },
  );
}

/**
 * Low-volume page/API health timing. Successful loads are kept for a stable
 * 10% user cohort and at most once per operation per browser session; failures
 * are retained for every identified user.
 */
export function captureLoadCompleted(
  operation: string,
  outcome: 'success' | 'failure',
  durationMs: number,
  distinctId: string,
  properties?: Record<string, unknown>,
): void {
  const id = requireLectioStudentDistinctId(distinctId);
  if (!id) return;
  const inHealthSample = sampleFraction(`health:${id}`) < FEATURE_SAMPLE_RATE;
  if (outcome === 'success' && !inHealthSample) return;
  const payload = {
    ...properties,
    operation,
    outcome,
    duration_ms: Math.max(0, Math.round(durationMs)),
    sample_rate: outcome === 'success' ? FEATURE_SAMPLE_RATE : 1,
    health_sample: inHealthSample,
  };
  if (outcome === 'success') {
    captureOncePerSessionByKey(`load:${operation}`, ANALYTICS_EVENTS.loadCompleted, id, payload);
    return;
  }
  capture(ANALYTICS_EVENTS.loadCompleted, id, payload);
}

// ── Rate limiting for error capture ─────────────────────────────────

const AMBIENT_ERROR_SAMPLE_RATE = 0.1;
const MAX_ERRORS_PER_CONTEXT = 5;
const AMBIENT_ERROR_SOURCES = new Set([
  'window.error',
  'unhandledrejection',
  'console.error',
  'background',
  'background-unhandledrejection',
  'csp-violation',
]);
let _errorCount = 0;
const _seenErrorSignatures = new Set<string>();
// Helpers may report an error and rethrow it to a caller that also reports it.
// Only an error object that passed every capture guard counts as handled.
const _handledErrorObjects = new WeakSet<object>();

function isAbortOrCancellation(error: unknown): boolean {
  const name = error instanceof Error
    ? error.name
    : typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const message = error instanceof Error ? error.message : String(error);
  return name === 'AbortError' || /\b(?:abort(?:ed)?|cancel(?:led|ed)?)\b/i.test(message);
}

function stableFingerprintHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function semanticExceptionFingerprint(
  error: unknown,
  properties?: Record<string, unknown>,
): string {
  const source = String(properties?.source ?? 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .slice(0, 60);
  const type = (error instanceof Error ? error.name : typeof error)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .slice(0, 40);
  const code = properties?.failure_code ?? properties?.error_code ?? properties?.operation ?? properties?.action;
  const message = error instanceof Error ? error.message : String(error);
  const normalizedMessage = message
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<id>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  const messageClass = stableFingerprintHash(normalizedMessage || type);
  const failureClass = code == null
    ? messageClass
    : `${String(code).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 64)}-${messageClass}`;
  return `betterlectio:${source || 'unknown'}:${type || 'error'}:${failureClass}`;
}

function shouldCaptureException(
  error: unknown,
  distinctId: string,
  properties?: Record<string, unknown>,
): boolean {
  if (
    isTransientNetworkError(error)
    || isExtensionContextInvalidatedError(error)
    || isAbortOrCancellation(error)
  ) return false;

  const message = error instanceof Error ? error.message : String(error);
  const source = String(properties?.source ?? 'unknown');
  const signature = `${source}:${message}`.slice(0, 500);
  if (_seenErrorSignatures.has(signature)) return false;

  const day = new Date().toISOString().slice(0, 10);
  const sampleKey = `${day}:${distinctId}:${signature}`;
  if (
    AMBIENT_ERROR_SOURCES.has(source)
    && sampleFraction(sampleKey) >= AMBIENT_ERROR_SAMPLE_RATE
  ) return false;

  _seenErrorSignatures.add(signature);
  return true;
}

/**
 * Auto props for `$exception` events: same dimensions as normal `capture()`
 * where possible, plus safe fallbacks in service workers (no `window`).
 */
function getExceptionAutoProperties(): Record<string, unknown> {
  try {
    const extension_version =
      typeof browser !== 'undefined' ? safeGetManifest()?.version : undefined;
    if (typeof window === 'undefined') {
      return {
        platform: 'extension',
        app_version: extension_version,
        extension_version,
        runtime: 'service-worker',
        $os: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      };
    }
    return {
      ...getAutoProperties(),
      runtime: 'content-script',
    };
  } catch {
    return {};
  }
}

/**
 * Capture an exception/error.
 * Resolves `distinctId` from the cached Lectio profile in content scripts when
 * omitted so library-level catches still attribute correctly (no anonymous).
 * Explicit operational failures are retained; noisy global handlers are
 * deterministically sampled to 10%. Everything is deduplicated and capped at
 * five per extension context to protect the quota during error storms. A
 * rethrown error object is handled once, so callers can report it again safely.
 */
export function captureException(
  error: unknown,
  distinctId?: string,
  additionalProperties?: Record<string, unknown>,
): void {
  try {
    if (isOptedOut()) return;
    const resolvedId = resolveDistinctIdForCapture(distinctId);
    if (!resolvedId) return;
    if (_errorCount >= MAX_ERRORS_PER_CONTEXT) return;
    if (!shouldCaptureException(error, resolvedId, additionalProperties)) return;
    if (typeof error === 'object' && error !== null) {
      if (_handledErrorObjects.has(error)) return;
      _handledErrorObjects.add(error);
    }
    _errorCount += 1;
    const exceptionProperties: Record<string, unknown> = {
      ...additionalProperties,
      $exception_fingerprint:
        additionalProperties?.$exception_fingerprint
        ?? semanticExceptionFingerprint(error, additionalProperties),
    };
    getClient().captureException(error, resolvedId, sanitizeTelemetryProperties({
      ...getExceptionAutoProperties(),
      ...(exceptionProperties.current_page ? {} : getErrorContext()),
      ...exceptionProperties,
      error_count: _errorCount,
    }));
  } catch {
    // Non-critical
  }
}

/**
 * Get current page context for error enrichment.
 */
function getErrorContext(): Record<string, unknown> {
  try {
    if (typeof window === 'undefined') return {};
    const path = window.location.pathname;
    const page = getPageSlug(path);
    const profile =
      (window as { __IL_CACHED_PROFILE__?: { schoolId?: string | null; studentId?: string | null; className?: string | null } })
        .__IL_CACHED_PROFILE__ ?? getCachedProfile();
    return {
      current_page: page,
      $pathname: path,
      school_id: profile?.schoolId ?? undefined,
      recent_pathnames: getRecentUrls(5).map(toPathnameOnly),
    };
  } catch {
    return {};
  }
}
