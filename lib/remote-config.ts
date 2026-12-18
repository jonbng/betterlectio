// Remote kill switch: a tiny, public, data-only config that lets us flip a
// BetterLectio page (or the whole redesign) back to native Lectio without a
// store release. It never contains code (MV3 remote-code policy): only page
// keys, a mode, an optional version/browser range, an optional school list
// and an optional message.
//
// Protocol (backward compatible; see the compatibility notes per field)
// - `rules`: the original array. Every client with a kill switch reads it
//   (0.0.50+; 0.0.49 and older have no kill switch at all).
// - `scopedRules`: school-targeted rules. 0.0.50 reads this array too (it is
//   NOT ignored by 0.0.50), so it must only ever hold rules whose narrowing
//   fields 0.0.50 understands (`schoolIds`, versions, browsers).
// - `rules2` (0.0.51+): the only place for rules with new semantics. 0.0.50
//   never reads it. A rule may carry `requires: string[]`; a client drops the
//   rule when it names a capability the client does not implement
//   (REMOTE_CAPABILITIES), so a future narrowing field can never be widened
//   by a client that doesn't know it. Every future narrowing field
//   (`lectioVersions`, `platforms`, ...) goes ONLY in `rules2`, together with
//   a matching `requires` entry.
// - `platform` (rules2): rules for another platform (ios, android) are
//   ignored. Absent means extension.
// - `expiresAt` (rules2, ISO time): the rule stops applying after it.
// - mode `lenient` (0.0.51+), only for keys `contract:<page>[:<reason>]`: a
//   failed parser health contract (or was-non-empty guard) on that page is
//   logged as `parser_run{outcome:'contract_ignored'}` and the redesign
//   renders anyway. 0.0.50 drops rules with unknown modes, so a lenient rule
//   is a no-op there, in any array.
// - `id` per rule and top-level `rev`: echoed in telemetry (rule_id, rc_rev)
//   so admin can see which clients got which rule.
// - Unknown fields and top-level keys are ignored by every version.
// - A rule with a non-empty `schoolIds` only applies when the page's school
//   (from the /lectio/<id>/ path) is in the list. Unknown school = no match.
// - A native rule always wins over `enabled` (enabled rows only exist so an
//   admin can switch a row off without deleting it).
//
// Flow
// - Background owns the network fetch and a browser.storage.local cache, and
//   fetches at most once per REMOTE_CONFIG_TTL_MS across all tabs
//   (`bl-remote-config:get`), plus once on browser startup/install.
//   Anonymous GET, no Supabase session needed, HTTP cache bypassed.
// - hide-flash (document_start) decides `layout` from a localStorage mirror,
//   stamps that decision on <html data-bl-layout>, and asks background for a
//   fresh copy without waiting. Content scripts read the stamp and the mirror
//   and revalidate as well, so kills reach a tab even if content init fails.
// - Mirror writes are monotonic: an older reply never overwrites a newer one.
// - Anything missing, malformed, offline or older than
//   REMOTE_CONFIG_MAX_STALE_MS means "everything enabled". So does an RPC
//   that doesn't exist (PostgREST PGRST202). Any other HTTP error keeps the
//   previous config.
//
// This module must stay dependency-free: hide-flash imports it at
// document_start.

export type RemoteMode = 'enabled' | 'native' | 'lenient';

export interface RemoteRule {
  /** Page/feature key, e.g. "opgaver", "schedule", "layout", "contract:fravaer" or "*". */
  key: string;
  mode: RemoteMode;
  /** Inclusive lower bound, null = no bound. */
  minVersion: string | null;
  /** Inclusive upper bound, null = no bound. */
  maxVersion: string | null;
  /** Empty = all browsers. Also 'ios'/'android' for the mobile apps. */
  browsers: string[];
  /** Lectio school ids as strings. Empty = all schools. */
  schoolIds: string[];
  /** Optional Danish text shown in the fallback pill. */
  message: string | null;
  /** Server row id (telemetry `rule_id`), null when the server sent none. */
  id: string | null;
  /** Capabilities this rule needs (all are implemented, or it was dropped). */
  requires: string[];
  /** Target platform (rules2 only). Always null or 'extension' here. */
  platform: string | null;
  /** ISO time after which the rule no longer applies (rules2 only). */
  expiresAt: string | null;
}

export interface RemoteConfig {
  /** Rules from `rules` and `scopedRules` (the arrays 0.0.50 also reads). */
  rules: RemoteRule[];
  /** Rules from `rules2` (never read by 0.0.50). */
  rules2: RemoteRule[];
  /** Server config revision (telemetry `rc_rev`), null when not sent. */
  rev: string | null;
}

export interface RemoteConfigCache {
  config: RemoteConfig;
  /** When the config content was last confirmed by the server. */
  fetchedAt: number;
  /** When background last tried the network (success or failure). */
  checkedAt: number;
}

export interface RemoteOverride {
  mode: 'enabled' | 'native';
  message: string | null;
  /** The rule key that matched ("*" when the wildcard matched). */
  matchedKey: string | null;
  /** Server id of the matching rule, if it had one. */
  ruleId: string | null;
}

export interface LenientMatch {
  /** The `contract:` key that matched. */
  matchedKey: string;
  ruleId: string | null;
}

export const REMOTE_CONFIG_TTL_MS = 10 * 60 * 1000;
export const REMOTE_CONFIG_MAX_STALE_MS = 3 * 24 * 60 * 60 * 1000;
export const REMOTE_CONFIG_STORAGE_KEY = 'bl-remote-config-v1';
export const REMOTE_CONFIG_RPC = 'get_extension_remote_config';

/** Key that turns off the whole redesign (shell included), like bypass. */
export const LAYOUT_KEY = 'layout';
/** Wildcard key: every redesigned page falls back to native, shell stays. */
export const ALL_PAGES_KEY = '*';
/** Prefix of the keys that take mode `lenient`. */
export const CONTRACT_KEY_PREFIX = 'contract:';
/** The platform this client implements (rules2 `platform`). */
export const REMOTE_PLATFORM = 'extension';

/**
 * Capabilities a rule may name in `requires`. A rule naming anything else is
 * dropped. Only add a name here together with the code that honours it.
 */
export const REMOTE_CAPABILITIES: readonly string[] = [
  'versions', // minVersion/maxVersion
  'browsers',
  'schools', // schoolIds
  'lenient', // mode lenient for contract:* keys
  'platform', // rules2 platform
  'expires', // rules2 expiresAt
];

export const EMPTY_REMOTE_CONFIG: RemoteConfig = { rules: [], rules2: [], rev: null };

const ENABLED: RemoteOverride = { mode: 'enabled', message: null, matchedKey: null, ruleId: null };

// ── Parsing ─────────────────────────────────────────────────────────────

const VERSION_RE = /^\d+(\.\d+){0,3}$/;
const SCHOOL_ID_RE = /^\d{1,6}$/;
const KEY_RE = /^(\*|[a-z0-9][a-z0-9:_-]{0,63})$/i;
/** contract:<page> or contract:<page>:<reason|check>. */
const CONTRACT_KEY_RE = /^contract:([a-z0-9-]{1,30})(?::([a-z0-9_]{1,60}))?$/;
const RULE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REV_RE = /^[A-Za-z0-9:.+_-]{1,64}$/;
const CAPABILITY_RE = /^[a-z0-9-]{1,32}$/;
const MAX_RULES = 200;

function optionalVersion(value: unknown): string | null | undefined {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !VERSION_RE.test(value.trim())) return undefined;
  return value.trim();
}

function parseSchoolIds(value: unknown): string[] | undefined {
  if (value == null) return [];
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  for (const item of value.slice(0, 500)) {
    const id = typeof item === 'number' && Number.isInteger(item) ? String(item) : typeof item === 'string' ? item.trim() : '';
    if (!SCHOOL_ID_RE.test(id)) return undefined;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Ids and revs are only echoed into telemetry: strict charset, else null. */
function optionalToken(value: unknown, re: RegExp): string | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  return re.test(text) ? text : null;
}

/** `requires`: undefined = malformed (drop the rule); [] = none. */
function parseRequires(value: unknown): string[] | undefined {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    const cap = item.trim().toLowerCase();
    if (!CAPABILITY_RE.test(cap)) return undefined;
    if (!out.includes(cap)) out.push(cap);
  }
  return out;
}

/** `expiresAt`: undefined = malformed (drop); null = no expiry. */
function parseExpiresAt(value: unknown): string | null | undefined {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 40) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

export function isContractKey(key: string): boolean {
  return CONTRACT_KEY_RE.test(key.toLowerCase());
}

/**
 * Validate one untrusted rule. Returns null to drop it. Anything we don't
 * fully understand drops the rule: guessing would widen a targeted rule.
 * `v2` enables the rules2-only fields (platform, expiresAt).
 */
function parseRule(item: unknown, v2: boolean): RemoteRule | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (typeof r.key !== 'string' || !KEY_RE.test(r.key)) return null;
  const key = r.key.toLowerCase();
  if (r.mode !== 'enabled' && r.mode !== 'native' && r.mode !== 'lenient') return null;
  const contract = key.startsWith(CONTRACT_KEY_PREFIX);
  // `lenient` only weakens one page's contract; it can never touch `layout`,
  // `*` or a feature key. A contract key can't be `native` (that would mean
  // nothing; dropping it keeps the semantics obvious).
  if (contract && (!CONTRACT_KEY_RE.test(key) || r.mode === 'native')) return null;
  if (r.mode === 'lenient' && !contract) return null;
  const requires = parseRequires(r.requires);
  if (requires === undefined || requires.some((cap) => !REMOTE_CAPABILITIES.includes(cap))) return null;
  const minVersion = optionalVersion(r.minVersion);
  const maxVersion = optionalVersion(r.maxVersion);
  if (minVersion === undefined || maxVersion === undefined) return null;
  const browsers = Array.isArray(r.browsers)
    ? r.browsers.filter((b): b is string => typeof b === 'string').map((b) => b.toLowerCase())
    : [];
  // A malformed school list drops the rule: guessing "all schools" would
  // widen a targeted kill to everyone.
  const schoolIds = parseSchoolIds(r.schoolIds);
  if (schoolIds === undefined) return null;
  let platform: string | null = null;
  let expiresAt: string | null = null;
  if (v2) {
    if (r.platform != null) {
      if (typeof r.platform !== 'string') return null;
      platform = r.platform.trim().toLowerCase();
      // Rules for the mobile apps (or anything else) are not ours.
      if (platform !== REMOTE_PLATFORM) return null;
    }
    const expires = parseExpiresAt(r.expiresAt);
    if (expires === undefined) return null;
    expiresAt = expires;
  }
  const message =
    typeof r.message === 'string' && r.message.trim() ? r.message.trim().slice(0, 200) : null;
  return {
    key,
    mode: r.mode,
    minVersion,
    maxVersion,
    browsers,
    schoolIds,
    message,
    id: optionalToken(r.id, RULE_ID_RE),
    requires,
    platform,
    expiresAt,
  };
}

/**
 * Validate an untrusted payload (a server response or our own serialized
 * cache: the output of this function parses back to itself). Invalid rules
 * are dropped, never guessed.
 */
export function parseRemoteConfig(raw: unknown): RemoteConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as { rules?: unknown; scopedRules?: unknown; rules2?: unknown; rev?: unknown };
  const rulesRaw = body.rules;
  if (!Array.isArray(rulesRaw)) return null;
  const scoped = Array.isArray(body.scopedRules) ? body.scopedRules.slice(0, MAX_RULES) : [];
  const rules2Raw = Array.isArray(body.rules2) ? body.rules2.slice(0, MAX_RULES) : [];

  const rules: RemoteRule[] = [];
  const legacyCount = Math.min(rulesRaw.length, MAX_RULES);
  const items = [...rulesRaw.slice(0, MAX_RULES), ...scoped];
  for (let index = 0; index < items.length; index++) {
    const rule = parseRule(items[index], false);
    if (!rule) continue;
    // A scoped rule without schools is malformed, never "all schools" (the
    // server only puts school-targeted rules in `scopedRules`).
    if (index >= legacyCount && rule.schoolIds.length === 0) continue;
    rules.push(rule);
  }
  const rules2: RemoteRule[] = [];
  for (const item of rules2Raw) {
    const rule = parseRule(item, true);
    if (rule) rules2.push(rule);
  }
  return { rules, rules2, rev: optionalToken(body.rev, REV_RE) };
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
  /** Lectio school id of the current page, or null when unknown. */
  schoolId?: string | null;
  /** Current time for `expiresAt` (defaults to Date.now()). */
  now?: number;
}

export function ruleApplies(rule: RemoteRule, ctx: RemoteContext): boolean {
  if (rule.minVersion && compareVersions(ctx.version, rule.minVersion) < 0) return false;
  if (rule.maxVersion && compareVersions(ctx.version, rule.maxVersion) > 0) return false;
  if (rule.browsers.length > 0 && !rule.browsers.includes(ctx.browser.toLowerCase())) return false;
  if (rule.schoolIds.length > 0 && !(ctx.schoolId && rule.schoolIds.includes(ctx.schoolId))) return false;
  if (rule.platform && rule.platform !== REMOTE_PLATFORM) return false;
  if (rule.expiresAt) {
    const expires = Date.parse(rule.expiresAt);
    if (!Number.isFinite(expires) || (ctx.now ?? Date.now()) >= expires) return false;
  }
  return true;
}

function allRules(config: RemoteConfig): RemoteRule[] {
  return config.rules2?.length ? [...config.rules, ...config.rules2] : config.rules;
}

/**
 * Resolve the mode for a page/feature key. A matching `native` rule wins
 * (exact key first, then the `*` wildcard, which never covers `layout` or a
 * `contract:` key). `enabled` rules exist so admins can flip a row back
 * without deleting it; they never carve an exception out of a native rule.
 */
export function resolveOverride(
  config: RemoteConfig | null,
  key: string,
  ctx: RemoteContext,
): RemoteOverride {
  if (!config) return ENABLED;
  const k = key.toLowerCase();
  const candidates = allRules(config).filter((r) => r.mode === 'native' && ruleApplies(r, ctx));
  const exact = candidates.find((r) => r.key === k);
  if (exact) return { mode: 'native', message: exact.message, matchedKey: exact.key, ruleId: exact.id };
  if (k !== LAYOUT_KEY && !k.startsWith(CONTRACT_KEY_PREFIX)) {
    const wildcard = candidates.find((r) => r.key === ALL_PAGES_KEY);
    if (wildcard) return { mode: 'native', message: wildcard.message, matchedKey: ALL_PAGES_KEY, ruleId: wildcard.id };
  }
  return ENABLED;
}

/**
 * Should a failed health contract on `page` be ignored? Matches
 * `contract:<page>:<reason>`, `contract:<page>:<check>` (every kind of one
 * check) and `contract:<page>` (every check of the page), most specific first.
 */
export function resolveLenient(
  config: RemoteConfig | null,
  page: string,
  failure: { reason: string; check?: string | null },
  ctx: RemoteContext,
): LenientMatch | null {
  if (!config) return null;
  const p = page.toLowerCase();
  const candidates = allRules(config).filter((r) => r.mode === 'lenient' && ruleApplies(r, ctx));
  if (candidates.length === 0) return null;
  const keys = [
    `${CONTRACT_KEY_PREFIX}${p}:${failure.reason.toLowerCase()}`,
    failure.check ? `${CONTRACT_KEY_PREFIX}${p}:${failure.check.toLowerCase()}` : null,
    `${CONTRACT_KEY_PREFIX}${p}`,
  ];
  for (const key of keys) {
    if (!key) continue;
    const rule = candidates.find((r) => r.key === key);
    if (rule) return { matchedKey: rule.key, ruleId: rule.id };
  }
  return null;
}

/**
 * The layout decision for this page view. hide-flash stamps
 * `<html data-bl-layout="native|on">` at document_start; content must follow
 * that stamp even if another tab rewrote the mirror in between, otherwise
 * Lectio's CSS and our shell disagree. Without a stamp, read the mirror.
 */
export function resolveLayoutOverride(
  stamp: string | null | undefined,
  read: () => RemoteOverride,
): RemoteOverride {
  if (stamp === 'on') return ENABLED;
  const live = read();
  if (stamp === 'native') {
    return live.mode === 'native' ? live : { mode: 'native', message: null, matchedKey: LAYOUT_KEY, ruleId: null };
  }
  return live;
}

// ── Cache helpers (storage-agnostic) ────────────────────────────────────

export function parseCache(raw: unknown): RemoteConfigCache | null {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!value || typeof value !== 'object') return null;
    const v = value as Partial<RemoteConfigCache>;
    if (typeof v.fetchedAt !== 'number' || typeof v.checkedAt !== 'number') return null;
    if (!Number.isFinite(v.fetchedAt) || !Number.isFinite(v.checkedAt)) return null;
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

export type RemoteConfigAgeBucket = 'none' | '<10m' | '<1h' | '<1d' | 'stale';

/** Coarse age of the config a client acts on (telemetry `rc_age_bucket`). */
export function configAgeBucket(cache: RemoteConfigCache | null, now: number): RemoteConfigAgeBucket {
  if (!cache || cache.fetchedAt <= 0) return 'none';
  const age = now - cache.fetchedAt;
  if (age < 10 * 60 * 1000) return '<10m';
  if (age < 60 * 60 * 1000) return '<1h';
  if (age < 24 * 60 * 60 * 1000) return '<1d';
  return 'stale';
}

export type RemoteFetchResult =
  | { kind: 'ok'; config: RemoteConfig }
  /** RPC not deployed (PGRST202): authoritative "nothing configured". */
  | { kind: 'missing' }
  /** Network/server problem: keep the previous config. */
  | { kind: 'error' };

/**
 * Fetch the config with an anonymous GET to the PostgREST RPC endpoint,
 * bypassing the HTTP cache (background already throttles). Never throws.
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
      // The RPC is served with a shared-cache max-age; a kill must not wait
      // for that on top of our own TTL.
      cache: 'no-cache',
      signal: controller?.signal,
    });
    if (!resp.ok) {
      // Only PostgREST's "unknown function" (PGRST202; status 404 in current
      // versions, 400 in older ones) means "not deployed". Any other error,
      // including a bare gateway/proxy 404, keeps the previous config: wiping
      // active kills during an incident is the worst time to do it.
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

/** A stored timestamp this far in the future is a broken clock, not "newer". */
const FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * Monotonic mirror writes: replace the stored cache only with one that is at
 * least as new (by `fetchedAt`, then `checkedAt`). Several tabs ask
 * background at once; a slow, older reply must not undo a newer kill.
 */
export function shouldReplaceCache(
  stored: RemoteConfigCache | null,
  next: RemoteConfigCache,
  now: number,
): boolean {
  if (!stored) return true;
  if (stored.fetchedAt > now + FUTURE_SKEW_MS || stored.checkedAt > now + FUTURE_SKEW_MS) return true;
  if (next.fetchedAt !== stored.fetchedAt) return next.fetchedAt > stored.fetchedAt;
  return next.checkedAt >= stored.checkedAt;
}

// ── Content-script side (localStorage mirror) ───────────────────────────

export interface MirrorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function pageStorage(): MirrorStorage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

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

function detectSchoolId(): string | null {
  try {
    const match = /^\/lectio\/(\d{1,6})\//i.exec(location.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

let cachedContext: Omit<RemoteContext, 'schoolId' | 'now'> | null = null;
export function currentRemoteContext(): RemoteContext {
  cachedContext ??= { version: detectVersion(), browser: detectBrowser() };
  // School comes from the live path (cheap) so it is always the current page's.
  return { ...cachedContext, schoolId: detectSchoolId(), now: Date.now() };
}

export function readRemoteConfigCacheMirror(storage: MirrorStorage | null = pageStorage()): RemoteConfigCache | null {
  try {
    return storage ? parseCache(storage.getItem(REMOTE_CONFIG_STORAGE_KEY)) : null;
  } catch {
    return null;
  }
}

export function readRemoteConfigMirror(now = Date.now(), storage: MirrorStorage | null = pageStorage()): RemoteConfig | null {
  return usableConfig(readRemoteConfigCacheMirror(storage), now);
}

/**
 * Write the mirror unless it already holds a newer config (see
 * `shouldReplaceCache`). Returns whether it wrote.
 */
export function writeRemoteConfigMirror(
  cache: RemoteConfigCache,
  storage: MirrorStorage | null = pageStorage(),
  now = Date.now(),
): boolean {
  try {
    if (!storage) return false;
    if (!shouldReplaceCache(readRemoteConfigCacheMirror(storage), cache, now)) return false;
    storage.setItem(REMOTE_CONFIG_STORAGE_KEY, JSON.stringify(cache));
    return true;
  } catch {
    // Storage may be unavailable; the next page load simply uses defaults.
    return false;
  }
}

/** rc_rev / rc_age_bucket for telemetry, from the mirror this page acts on. */
export function remoteConfigTelemetry(
  now = Date.now(),
  storage: MirrorStorage | null = pageStorage(),
): { rcRev: string | null; rcAgeBucket: RemoteConfigAgeBucket } {
  const cache = readRemoteConfigCacheMirror(storage);
  const usable = usableConfig(cache, now);
  return { rcRev: usable?.rev ?? null, rcAgeBucket: configAgeBucket(cache, now) };
}

/** Synchronous decision for a page/feature from the local mirror. */
export function getRemoteOverride(key: string): RemoteOverride {
  return resolveOverride(readRemoteConfigMirror(), key, currentRemoteContext());
}

export function isRemoteNative(key: string): boolean {
  return getRemoteOverride(key).mode === 'native';
}

/** Synchronous lenient lookup for a failed contract on `page`. */
export function getRemoteLenient(page: string, failure: { reason: string; check?: string | null }): LenientMatch | null {
  return resolveLenient(readRemoteConfigMirror(), page, failure, currentRemoteContext());
}

/**
 * hide-flash and content share one isolated world per frame, but not module
 * state: the in-flight refresh lives on globalThis so a page view sends one
 * `bl-remote-config:get`, not one per script.
 */
const REFRESH_SLOT = '__blRemoteConfigRefresh';

/**
 * Ask background for the current config (it revalidates when stale) and
 * update the mirror. Resolves to the usable config, or null.
 */
export function refreshRemoteConfigMirror(): Promise<RemoteConfig | null> {
  const slot = globalThis as unknown as Record<string, Promise<RemoteConfig | null> | undefined>;
  const inFlight = slot[REFRESH_SLOT];
  if (inFlight) return inFlight;
  const run = (async () => {
    try {
      const response: unknown = await browser.runtime.sendMessage({ type: 'bl-remote-config:get' });
      const cache = parseCache(response);
      if (!cache) return null;
      writeRemoteConfigMirror(cache);
      // Act on whatever is newest now (another tab may have written a newer one).
      return readRemoteConfigMirror() ?? usableConfig(cache, Date.now());
    } catch {
      return null;
    }
  })();
  slot[REFRESH_SLOT] = run;
  void run.finally(() => {
    if (slot[REFRESH_SLOT] === run) slot[REFRESH_SLOT] = undefined;
  });
  return run;
}
