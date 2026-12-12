// Remote kill switch: a tiny, public, data-only config that lets us flip a
// BetterLectio page (or the whole redesign) back to native Lectio without a
// store release. It never contains code (MV3 remote-code policy): only page
// keys, a mode, an optional version/browser range and an optional message.
//
// Flow
// - Background owns the network fetch and a browser.storage.local cache, and
//   fetches at most once per REMOTE_CONFIG_TTL_MS across all tabs
//   (`bl-remote-config:get`). Anonymous GET, no Supabase session needed.
// - Content scripts decide synchronously at page load from a localStorage
//   mirror (stale-while-revalidate), then ask background for a fresh copy and
//   update the mirror for the next navigation.
// - Anything missing, malformed, offline or older than
//   REMOTE_CONFIG_MAX_STALE_MS means "everything enabled". That includes the
//   RPC not existing yet.
//
// This module must stay dependency-free: hide-flash imports it at
// document_start.

export type RemoteMode = 'enabled' | 'native';

export interface RemoteRule {
  /** Page/feature key, e.g. "opgaver", "schedule", "layout" or "*". */
  key: string;
  mode: RemoteMode;
  /** Inclusive lower bound, null = no bound. */
  minVersion: string | null;
  /** Inclusive upper bound, null = no bound. */
  maxVersion: string | null;
  /** Empty = all browsers. */
  browsers: string[];
  /** Optional Danish text shown in the fallback pill. */
  message: string | null;
}

export interface RemoteConfig {
  rules: RemoteRule[];
}

export interface RemoteConfigCache {
  config: RemoteConfig;
  /** When the config content was last confirmed by the server. */
  fetchedAt: number;
  /** When background last tried the network (success or failure). */
  checkedAt: number;
}

export interface RemoteOverride {
  mode: RemoteMode;
  message: string | null;
  /** The rule key that matched ("*" when the wildcard matched). */
  matchedKey: string | null;
}

export const REMOTE_CONFIG_TTL_MS = 10 * 60 * 1000;
export const REMOTE_CONFIG_MAX_STALE_MS = 3 * 24 * 60 * 60 * 1000;
export const REMOTE_CONFIG_STORAGE_KEY = 'bl-remote-config-v1';
export const REMOTE_CONFIG_RPC = 'get_extension_remote_config';

/** Key that turns off the whole redesign (shell included), like bypass. */
export const LAYOUT_KEY = 'layout';
/** Wildcard key: every redesigned page falls back to native, shell stays. */
export const ALL_PAGES_KEY = '*';

export const EMPTY_REMOTE_CONFIG: RemoteConfig = { rules: [] };

const ENABLED: RemoteOverride = { mode: 'enabled', message: null, matchedKey: null };

// ── Parsing ─────────────────────────────────────────────────────────────

const VERSION_RE = /^\d+(\.\d+){0,3}$/;
const KEY_RE = /^(\*|[a-z0-9][a-z0-9:_-]{0,63})$/i;

function optionalVersion(value: unknown): string | null | undefined {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !VERSION_RE.test(value.trim())) return undefined;
  return value.trim();
}

/** Validate an untrusted payload. Invalid rules are dropped, never guessed. */
export function parseRemoteConfig(raw: unknown): RemoteConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const rulesRaw = (raw as { rules?: unknown }).rules;
  if (!Array.isArray(rulesRaw)) return null;

  const rules: RemoteRule[] = [];
  for (const item of rulesRaw.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.key !== 'string' || !KEY_RE.test(r.key)) continue;
    if (r.mode !== 'enabled' && r.mode !== 'native') continue;
    const minVersion = optionalVersion(r.minVersion);
    const maxVersion = optionalVersion(r.maxVersion);
    if (minVersion === undefined || maxVersion === undefined) continue;
    const browsers = Array.isArray(r.browsers)
      ? r.browsers.filter((b): b is string => typeof b === 'string').map((b) => b.toLowerCase())
      : [];
    const message =
      typeof r.message === 'string' && r.message.trim() ? r.message.trim().slice(0, 200) : null;
    rules.push({ key: r.key.toLowerCase(), mode: r.mode, minVersion, maxVersion, browsers, message });
  }
  return { rules };
}

// ── Evaluation ──────────────────────────────────────────────────────────

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export interface RemoteContext {
  version: string;
  browser: string;
}

export function ruleApplies(rule: RemoteRule, ctx: RemoteContext): boolean {
  if (rule.minVersion && compareVersions(ctx.version, rule.minVersion) < 0) return false;
  if (rule.maxVersion && compareVersions(ctx.version, rule.maxVersion) > 0) return false;
  if (rule.browsers.length > 0 && !rule.browsers.includes(ctx.browser.toLowerCase())) return false;
  return true;
}

/**
 * Resolve the mode for a page/feature key. A matching `native` rule wins
 * (exact key first, then the `*` wildcard, which never covers `layout`).
 * `enabled` rules exist so admins can flip a row back without deleting it.
 */
export function resolveOverride(
  config: RemoteConfig | null,
  key: string,
  ctx: RemoteContext,
): RemoteOverride {
  if (!config) return ENABLED;
  const k = key.toLowerCase();
  const candidates = config.rules.filter((r) => r.mode === 'native' && ruleApplies(r, ctx));
  const exact = candidates.find((r) => r.key === k);
  if (exact) return { mode: 'native', message: exact.message, matchedKey: exact.key };
  if (k !== LAYOUT_KEY) {
    const wildcard = candidates.find((r) => r.key === ALL_PAGES_KEY);
    if (wildcard) return { mode: 'native', message: wildcard.message, matchedKey: ALL_PAGES_KEY };
  }
  return ENABLED;
}

// ── Cache helpers (storage-agnostic) ────────────────────────────────────

export function parseCache(raw: unknown): RemoteConfigCache | null {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!value || typeof value !== 'object') return null;
    const v = value as Partial<RemoteConfigCache>;
    if (typeof v.fetchedAt !== 'number' || typeof v.checkedAt !== 'number') return null;
    const config = parseRemoteConfig(v.config);
    if (!config) return null;
    return { config, fetchedAt: v.fetchedAt, checkedAt: v.checkedAt };
  } catch {
    return null;
  }
}

/** Config to act on, or null when missing/too old (= everything enabled). */
export function usableConfig(cache: RemoteConfigCache | null, now: number): RemoteConfig | null {
  if (!cache) return null;
  if (now - cache.fetchedAt > REMOTE_CONFIG_MAX_STALE_MS) return null;
  return cache.config;
}

export type RemoteFetchResult =
  | { kind: 'ok'; config: RemoteConfig }
  /** RPC not deployed yet: authoritative "nothing configured". */
  | { kind: 'missing' }
  /** Network/server problem: keep the previous config. */
  | { kind: 'error' };

/**
 * Fetch the config with an anonymous, cacheable GET to the PostgREST RPC
 * endpoint. Never throws.
 */
export async function fetchRemoteConfig(
  supabaseUrl: string,
  publishableKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<RemoteFetchResult> {
  if (!supabaseUrl || !publishableKey) return { kind: 'error' };
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetchImpl(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/${REMOTE_CONFIG_RPC}`, {
      method: 'GET',
      headers: { apikey: publishableKey, Accept: 'application/json' },
      credentials: 'omit',
      signal: controller?.signal,
    });
    if (resp.status === 404) return { kind: 'missing' };
    if (!resp.ok) {
      // PostgREST reports an unknown function as PGRST202 (status 404 in
      // current versions, 400 in some older ones).
      const body = await resp.text().catch(() => '');
      return body.includes('PGRST202') ? { kind: 'missing' } : { kind: 'error' };
    }
    const config = parseRemoteConfig(await resp.json());
    return config ? { kind: 'ok', config } : { kind: 'error' };
  } catch {
    return { kind: 'error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fold a fetch result into the cache. */
export function applyFetchResult(
  previous: RemoteConfigCache | null,
  result: RemoteFetchResult,
  now: number,
): RemoteConfigCache {
  if (result.kind === 'ok') return { config: result.config, fetchedAt: now, checkedAt: now };
  if (result.kind === 'missing') return { config: EMPTY_REMOTE_CONFIG, fetchedAt: now, checkedAt: now };
  return previous
    ? { ...previous, checkedAt: now }
    : { config: EMPTY_REMOTE_CONFIG, fetchedAt: 0, checkedAt: now };
}

export function isCacheFresh(cache: RemoteConfigCache | null, now: number): boolean {
  return !!cache && now - cache.checkedAt < REMOTE_CONFIG_TTL_MS;
}

// ── Content-script side (localStorage mirror) ───────────────────────────

function detectBrowser(): string {
  try {
    const ua = navigator.userAgent;
    if (/Firefox\//i.test(ua)) return 'firefox';
    if (/Edg\//i.test(ua)) return 'edge';
    if (/Safari\//i.test(ua) && !/(Chrome|Chromium|CriOS)\//i.test(ua)) return 'safari';
    return 'chrome';
  } catch {
    return 'chrome';
  }
}

function detectVersion(): string {
  try {
    // `browser` is WXT's auto-imported cross-browser runtime.
    return browser.runtime.getManifest().version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

let cachedContext: RemoteContext | null = null;
export function currentRemoteContext(): RemoteContext {
  cachedContext ??= { version: detectVersion(), browser: detectBrowser() };
  return cachedContext;
}

export function readRemoteConfigMirror(now = Date.now()): RemoteConfig | null {
  try {
    return usableConfig(parseCache(localStorage.getItem(REMOTE_CONFIG_STORAGE_KEY)), now);
  } catch {
    return null;
  }
}

export function writeRemoteConfigMirror(cache: RemoteConfigCache): void {
  try {
    localStorage.setItem(REMOTE_CONFIG_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Storage may be unavailable; the next page load simply uses defaults.
  }
}

/** Synchronous decision for a page/feature from the local mirror. */
export function getRemoteOverride(key: string): RemoteOverride {
  return resolveOverride(readRemoteConfigMirror(), key, currentRemoteContext());
}

export function isRemoteNative(key: string): boolean {
  return getRemoteOverride(key).mode === 'native';
}

/**
 * Ask background for the current config (it revalidates when stale) and
 * update the mirror. Resolves to the new usable config, or null.
 */
export async function refreshRemoteConfigMirror(): Promise<RemoteConfig | null> {
  try {
    const response: unknown = await browser.runtime.sendMessage({ type: 'bl-remote-config:get' });
    const cache = parseCache(response);
    if (!cache) return null;
    writeRemoteConfigMirror(cache);
    return usableConfig(cache, Date.now());
  } catch {
    return null;
  }
}
