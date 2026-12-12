// Parser health beyond the per-page contracts in `page-health.ts`:
//
// 1. "Was non-empty last time": a page that parsed > 0 rows on the last visit
//    and 0 now, while Lectio's page clearly shows content, is a health failure.
//    This catches the case where Lectio renames both the anchor we parse *and*
//    the native signals the contract compares against (the contract then
//    passes vacuously with native = 0). The content signal here is
//    deliberately anchor-free: data rows in any table of Lectio's content area.
// 2. Bookkeeping for the `parser_run` telemetry event (see
//    `lib/parser-telemetry.ts`): row-count buckets, the Lectio version string
//    from the footer, the school id from the URL, sampling and daily dedupe.
//
// Pure and DOM-light so it can be unit tested; storage is passed in.
// Never put personal data in anything returned from here: only counts,
// static codes, numeric school ids and Lectio's version number.

import { assertPageHealth, dataRowCount, HEALTHY, unhealthy, type PageHealth } from './page-health';

type Root = Document | Element;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// ── Buckets / context ───────────────────────────────────────────────────

/** Coarse row-count bucket: exact counts aren't needed and leak less. */
export function rowCountBucket(rows: number | null | undefined): string {
  if (rows == null || !Number.isFinite(rows) || rows < 0) return 'unknown';
  if (rows === 0) return '0';
  if (rows === 1) return '1';
  if (rows <= 4) return '2-4';
  if (rows <= 9) return '5-9';
  if (rows <= 24) return '10-24';
  if (rows <= 49) return '25-49';
  if (rows <= 99) return '50-99';
  return '100+';
}

/** Numeric Lectio school id from a path like /lectio/94/forside.aspx. */
export function schoolIdFromPath(pathname: string | null | undefined): string | null {
  const match = /^\/lectio\/(\d{1,6})\//i.exec(pathname || '');
  return match ? match[1] : null;
}

const LECTIO_VERSION_RE = /(\d{1,3}\.\d{1,4}(?:\.\d{1,5})?)/;

/**
 * Lectio's build version ("24.092") from the footer link "Lectio version
 * 24.092", or from an `ls-version-*` body class. Only the number is returned,
 * so nothing else from the page can leak.
 */
export function lectioVersionFromDocument(doc: Document): string | null {
  try {
    const link = doc.getElementById('s_m_VersionInfoLink') ?? doc.getElementById('m_VersionInfoLink');
    const fromLink = LECTIO_VERSION_RE.exec(link?.textContent || '');
    if (fromLink) return fromLink[1];
    const fromClass = /(?:^|\s)ls-version-(\d{1,3}\.\d{1,4}(?:\.\d{1,5})?)(?:\s|$)/.exec(doc.body?.className || '');
    return fromClass ? fromClass[1] : null;
  } catch {
    return null;
  }
}

// ── Anchor-free "Lectio shows content" signal ───────────────────────────

/**
 * Largest number of data rows (≥ 2 filled cells) in any table inside Lectio's
 * content area. Ignores the page header/subnav, BetterLectio's own UI and
 * nested layout tables' parents only by counting each table's own rows.
 */
export function broadNativeRows(root: Root): number {
  const doc = (root as Document).getElementById ? (root as Document) : null;
  const content =
    (doc ? doc.getElementById('masterContent') ?? doc.getElementById('contenttable') : null) ?? root;
  let max = 0;
  for (const table of Array.from(content.querySelectorAll('table'))) {
    if (table.closest('[id^="s_m_HeaderContent"], [id^="m_HeaderContent"], [id^="il-"]:not(#il-original-content):not(#il-lectio-content)')) {
      continue;
    }
    max = Math.max(max, dataRowCount(table, 2));
  }
  return max;
}

/** Lectio needs at least this many data rows before we call it "content". */
export const BROAD_CONTENT_MIN_ROWS = 3;

// ── Last-known row counts ───────────────────────────────────────────────

export const LAST_ROWS_STORAGE_KEY = 'bl-parser-last-rows-v1';
/** Older entries are ignored (summer break, new school year). */
export const LAST_ROWS_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
const LAST_ROWS_MAX_ENTRIES = 60;

type LastRowsMap = Record<string, { n: number; at: number }>;

function readLastRowsMap(storage: KeyValueStore): LastRowsMap {
  try {
    const raw = JSON.parse(storage.getItem(LAST_ROWS_STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as LastRowsMap) : {};
  } catch {
    return {};
  }
}

export function readLastRows(storage: KeyValueStore, key: string, now: number): number | null {
  const entry = readLastRowsMap(storage)[key];
  if (!entry || typeof entry.n !== 'number' || typeof entry.at !== 'number') return null;
  if (now - entry.at > LAST_ROWS_MAX_AGE_MS) return null;
  return entry.n;
}

export function writeLastRows(storage: KeyValueStore, key: string, rows: number, now: number): void {
  try {
    const map = readLastRowsMap(storage);
    map[key] = { n: Math.max(0, Math.round(rows)), at: now };
    const keys = Object.keys(map);
    if (keys.length > LAST_ROWS_MAX_ENTRIES) {
      keys.sort((a, b) => map[a].at - map[b].at);
      for (const old of keys.slice(0, keys.length - LAST_ROWS_MAX_ENTRIES)) delete map[old];
    }
    storage.setItem(LAST_ROWS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage full or blocked: the guard just has no memory.
  }
}

/**
 * The guard itself: last visit parsed > 0, now 0, and Lectio shows content.
 * `what` becomes the reason prefix, e.g. "fravaer_oversigt_was_nonempty".
 */
export function checkWasNonEmpty(
  what: string,
  rows: number,
  lastRows: number | null,
  nativeContentRows: number,
): PageHealth {
  if (rows === 0 && lastRows != null && lastRows > 0 && nativeContentRows >= BROAD_CONTENT_MIN_ROWS) {
    return unhealthy(`${what}_was_nonempty`);
  }
  return HEALTHY;
}

// ── Parse bookkeeping for one page view ─────────────────────────────────

export interface ParsedPageRecord {
  rows: number;
}

const parsedPages = new Map<string, ParsedPageRecord>();

export interface GuardOptions {
  /** Stable per-layout key, e.g. "fravaer:oversigt". Enables the guard. */
  key: string;
  /** Local-only scope (school + student) so siblings on one browser don't mix. */
  scope: string;
  storage: KeyValueStore;
  root: Root;
  now?: number;
}

/**
 * Drop-in for `assertPageHealth` that also records the parsed row count for
 * `parser_run` and, with `guard`, applies the was-non-empty check and updates
 * the last-known count. A failing check throws `PageHealthError` as before.
 */
export function assertParsedPage(
  page: string,
  result: PageHealth,
  rows: number,
  guard?: GuardOptions,
): void {
  let health = result;
  if (guard) {
    const now = guard.now ?? Date.now();
    const storeKey = `${guard.scope}:${guard.key}`;
    if (health.ok) {
      const last = readLastRows(guard.storage, storeKey, now);
      // Only scan the page when the guard could actually fire.
      if (rows === 0 && last != null && last > 0) {
        health = checkWasNonEmpty(guard.key.replace(/[^a-z0-9]+/gi, '_'), rows, last, broadNativeRows(guard.root));
      }
    }
    // Remember healthy results only: a failing parse must not overwrite the
    // last good count (otherwise the next visit would think 0 is normal).
    if (health.ok) writeLastRows(guard.storage, storeKey, rows, now);
  }
  parsedPages.set(page, { rows });
  assertPageHealth(page, health);
}

/** Row count recorded by `assertParsedPage` for `page` (consumed once). */
export function takeParsedPage(page: string): ParsedPageRecord | undefined {
  const record = parsedPages.get(page);
  parsedPages.delete(page);
  return record;
}

/** Forget recorded parses (new page view after an instant-navigation swap). */
export function clearParsedPages(): void {
  parsedPages.clear();
}

// ── Sampling and dedupe for parser_run ──────────────────────────────────

/** Healthy runs are sampled per user-page-day; failures are always sent. */
export const PARSER_RUN_OK_SAMPLE_RATE = 0.25;
export const PARSER_RUN_SENT_STORAGE_KEY = 'bl-parser-run-sent-v1';

export function sampleFraction(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x100000000;
}

export interface ParserRunDecisionInput {
  page: string;
  outcome: 'ok' | 'fallback';
  reason: string | null;
  distinctId: string;
  /** Local calendar day, yyyy-mm-dd. */
  day: string;
}

/**
 * Decide whether to send this run and with which sample rate. Each
 * (user, page, outcome, reason) is sent at most once per day; healthy runs
 * only for a stable 25% of user-page-days. Returns null to skip. Marks the
 * run as sent in `storage` when it returns a decision.
 */
export function decideParserRun(
  input: ParserRunDecisionInput,
  storage: KeyValueStore,
): { sampleRate: number } | null {
  const sampleRate = input.outcome === 'ok' ? PARSER_RUN_OK_SAMPLE_RATE : 1;
  if (input.outcome === 'ok' && sampleFraction(`${input.day}:${input.distinctId}:${input.page}`) >= sampleRate) {
    return null;
  }
  const dedupeKey = `${input.distinctId}|${input.page}|${input.outcome}|${input.reason ?? ''}`;
  let sent: { day: string; keys: string[] } = { day: input.day, keys: [] };
  try {
    const raw = JSON.parse(storage.getItem(PARSER_RUN_SENT_STORAGE_KEY) || 'null');
    if (raw && raw.day === input.day && Array.isArray(raw.keys)) sent = { day: raw.day, keys: raw.keys.slice(-200) };
  } catch {
    // Corrupt entry: start the day over.
  }
  if (sent.keys.includes(dedupeKey)) return null;
  sent.keys.push(dedupeKey);
  try {
    storage.setItem(PARSER_RUN_SENT_STORAGE_KEY, JSON.stringify(sent));
  } catch {
    // Without storage we can't dedupe; skip rather than risk a flood.
    return null;
  }
  return { sampleRate };
}
