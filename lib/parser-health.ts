// Parser health beyond the per-page contracts in `page-health.ts`:
//
// 1. "Was non-empty last time": a page that parsed > 0 rows on the last visit
//    and 0 now, whose parser anchor is gone, while Lectio's page clearly
//    shows content, is a health failure. This catches the case where Lectio
//    renames both the anchor we parse *and* the native signals the contract
//    compares against (the contract then passes vacuously with native = 0).
//    The content signal here is deliberately anchor-free: data rows in any
//    table of Lectio's content area. A present-but-empty anchor is a real
//    empty page (new school year, everything handed in) and never fires, and
//    after two guard-only failures on different days a 0 becomes the new
//    normal, so the guard can't keep a student on native Lectio for weeks.
// 2. Bookkeeping for the `parser_run` telemetry event (see
//    `lib/parser-telemetry.ts`): row-count buckets, the Lectio version string
//    from the footer, the school id from the URL, sampling and daily dedupe.
//
// Pure and DOM-light so it can be unit tested; storage is passed in.
// Never put personal data in anything returned from here: only counts,
// static codes, numeric school ids and Lectio's version number.

import {
  assertPageHealth,
  contentArea,
  dataRowCount,
  HEALTHY,
  healthFailure,
  isOutsideLectioContent,
  parserAnchorFound,
  type PageHealth,
} from './page-health';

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
  let max = 0;
  for (const table of Array.from(contentArea(root).querySelectorAll('table'))) {
    if (isOutsideLectioContent(table)) continue;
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

/**
 * `n`/`at`: last healthy row count and when it was seen. `strikes`: local
 * days (yyyy-mm-dd) on which the guard alone failed this key since then.
 */
interface LastRowsEntry {
  n: number;
  at: number;
  strikes?: string[];
}

type LastRowsMap = Record<string, LastRowsEntry>;

/** Guard-only failures on this many different days make 0 the new normal. */
export const GUARD_STRIKES_TO_ACCEPT = 2;

function readLastRowsMap(storage: KeyValueStore): LastRowsMap {
  try {
    const raw = JSON.parse(storage.getItem(LAST_ROWS_STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as LastRowsMap) : {};
  } catch {
    return {};
  }
}

function readEntry(storage: KeyValueStore, key: string, now: number): LastRowsEntry | null {
  const entry = readLastRowsMap(storage)[key];
  if (!entry || typeof entry.n !== 'number' || typeof entry.at !== 'number') return null;
  if (now - entry.at > LAST_ROWS_MAX_AGE_MS) return null;
  return entry;
}

export function readLastRows(storage: KeyValueStore, key: string, now: number): number | null {
  return readEntry(storage, key, now)?.n ?? null;
}

/** Days on which the guard alone failed `key` since its last healthy visit. */
export function readGuardStrikes(storage: KeyValueStore, key: string, now: number): string[] {
  const strikes = readEntry(storage, key, now)?.strikes;
  return Array.isArray(strikes) ? strikes.filter((d) => typeof d === 'string').slice(-GUARD_STRIKES_TO_ACCEPT) : [];
}

/** Local calendar day for `now`, yyyy-mm-dd. */
export function localDay(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function writeLastRows(storage: KeyValueStore, key: string, rows: number, now: number): void {
  writeEntry(storage, key, { n: Math.max(0, Math.round(rows)), at: now });
}

/** Record a guard-only failure today, keeping the last good count and its age. */
function writeGuardStrike(storage: KeyValueStore, key: string, now: number): void {
  const entry = readEntry(storage, key, now);
  if (!entry) return;
  const day = localDay(now);
  const strikes = readGuardStrikes(storage, key, now).filter((d) => d !== day);
  writeEntry(storage, key, { n: entry.n, at: entry.at, strikes: [...strikes, day].slice(-GUARD_STRIKES_TO_ACCEPT) });
}

function writeEntry(storage: KeyValueStore, key: string, entry: LastRowsEntry): void {
  try {
    const map = readLastRowsMap(storage);
    map[key] = entry;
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
    return healthFailure(what, 'was_nonempty', nativeContentRows);
  }
  return HEALTHY;
}

// ── Guard scope ─────────────────────────────────────────────────────────

/**
 * Local-only storage scope for the guard: school + the logged-in user +
 * the student whose page is shown (`elevid` in the URL). A teacher, parent
 * or student looking at several students' pages gets one memory per viewed
 * student, so one student's empty page is never compared with another's
 * full one. Viewing your own pages keeps the original `school:viewer` scope,
 * so memories from older versions stay valid. Never sent anywhere.
 */
export function parserGuardScope(input: {
  schoolId: string;
  viewerId: string | null | undefined;
  viewedElevId?: string | null;
}): string {
  const viewer = (input.viewerId ?? '').trim();
  const viewed = (input.viewedElevId ?? '').trim();
  const base = `${input.schoolId}:${viewer}`;
  return viewed && viewed !== viewer ? `${base}:e${viewed}` : base;
}

/** The `elevid` query parameter of a Lectio URL search string, or null. */
export function viewedElevIdFromSearch(search: string | null | undefined): string | null {
  const match = /[?&]elevid=(\d{1,20})(?:&|#|$)/i.exec(search || '');
  return match ? match[1] : null;
}

// ── Parse bookkeeping for one page view ─────────────────────────────────

export interface ParsedPageRecord {
  rows: number;
}

const parsedPages = new Map<string, ParsedPageRecord>();

export interface GuardOptions {
  /** Stable per-layout key, e.g. "fravaer:oversigt". Enables the guard. */
  key: string;
  /** Local-only scope, see `parserGuardScope`. */
  scope: string;
  storage: KeyValueStore;
  root: Root;
  now?: number;
  /**
   * Did the parser find its anchor element (table/island)? An empty parse
   * with the anchor present is a real empty page and never trips the guard.
   * Omitted: looked up from `PARSER_ANCHORS[key]` on `root`. A key without
   * registered anchors counts as anchor missing (the pre-anchor behaviour).
   */
  anchorFound?: boolean;
}

/** Outcome of the guard for one parse (exposed for telemetry and tests). */
export type GuardDecision =
  | 'off' // no guard options
  | 'remembered' // healthy parse, count remembered
  | 'anchor_present' // 0 rows with the parser's anchor on the page: trusted
  | 'fired' // was-non-empty failure
  | 'accepted_zero' // fired on enough earlier days: 0 is the new normal
  | 'contract_failed'; // the page contract failed first; memory untouched

let lastGuardDecision: GuardDecision = 'off';

/** Decision of the most recent `assertParsedPage` call. */
export function lastParserGuardDecision(): GuardDecision {
  return lastGuardDecision;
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
  lastGuardDecision = guard ? (result.ok ? 'remembered' : 'contract_failed') : 'off';
  if (guard && health.ok) {
    const now = guard.now ?? Date.now();
    const storeKey = `${guard.scope}:${guard.key}`;
    const last = readLastRows(guard.storage, storeKey, now);
    // Only look further when the guard could actually fire.
    if (rows === 0 && last != null && last > 0) {
      const anchorFound = guard.anchorFound ?? parserAnchorFound(guard.key, guard.root) ?? false;
      if (anchorFound) {
        lastGuardDecision = 'anchor_present';
      } else {
        const what = guard.key.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
        const verdict = checkWasNonEmpty(what, rows, last, broadNativeRows(guard.root));
        if (!verdict.ok) {
          // Strikes are distinct days, so this is "already failed on 2 days".
          const strikes = readGuardStrikes(guard.storage, storeKey, now);
          if (strikes.length >= GUARD_STRIKES_TO_ACCEPT) {
            lastGuardDecision = 'accepted_zero';
          } else {
            lastGuardDecision = 'fired';
            health = verdict;
            writeGuardStrike(guard.storage, storeKey, now);
          }
        }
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
