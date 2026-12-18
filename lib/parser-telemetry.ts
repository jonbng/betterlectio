// `parser_run` PostHog event, schema 2 (shared with iOS and Android; see
// plan/reports/dec18/radar-plan.md §3). One sampled, deduped event per page
// parse, so parser health can be broken down by page × layout × check × kind ×
// school × extension version × Lectio version, and every non-ok run can be
// traced to its cause (contract, guard, exception, remote rule) and to the
// remote-config revision the client held.
//
// Privacy: properties are static codes (page, layout, outcome, source, check,
// kind, reason), row-count buckets, the numeric school id, Lectio's version
// number, the config revision and the sanitized path (no query, no school
// id). Never names, titles, HTML or raw URLs.
// Firefox is skipped: its manifest declares `data_collection_permissions:
// none` and adding a category would be a manifest change.

import { capture, getContentDistinctId } from './posthog';
import { sanitizedPagePath } from './native-fallback';
import { toLocalISODate } from './local-date';
import { remoteConfigTelemetry } from './remote-config';
import {
  decideParserRun,
  lectioVersionFromDocument,
  rowCountBucket,
  schoolIdFromPath,
  type KeyValueStore,
} from './parser-health';

export const PARSER_RUN_EVENT = 'parser_run';
export const PARSER_RUN_SCHEMA = 2;

/** Pages whose injector (or schedule parse) runs a parser health contract. */
export const PARSED_PAGES = new Set([
  'forside',
  'skema',
  'members',
  'beskeder',
  'beskeder-thread',
  'lektier',
  'opgaver',
  'fravaer',
  'karakterer',
  'dokumenter',
  'profil',
]);

export type ParserRunOutcome = 'ok' | 'fallback' | 'contract_ignored' | 'suspect_empty' | 'error';
export type ParserRunSource = 'contract' | 'guard' | 'exception' | 'remote';
export type ParserRunKind =
  | 'empty'
  | 'partial'
  | 'missing'
  | 'was_nonempty'
  | 'sibling_missing'
  | 'exception'
  | 'threw';

const KINDS: readonly ParserRunKind[] = ['empty', 'partial', 'missing', 'was_nonempty', 'sibling_missing', 'exception', 'threw'];
/** Reason suffixes, longest first so `_sibling_missing` wins over `_missing`. */
const REASON_SUFFIX_KINDS: readonly ParserRunKind[] = ['was_nonempty', 'sibling_missing', 'partial', 'missing', 'empty'];

export interface ParserRunReport {
  page: string;
  outcome: ParserRunOutcome;
  source?: ParserRunSource | null;
  /** Static reason code, `${check}_${kind}` for contracts (admin compat). */
  reason?: string | null;
  /** Contract step, e.g. `fravaer_records`. Derived from `reason` when absent. */
  check?: string | null;
  kind?: ParserRunKind | null;
  /** Page layout, e.g. `fravaer:aarsager`. */
  layout?: string | null;
  rows?: number | null;
  /** What Lectio's own page showed (contract's native count), when known. */
  nativeRows?: number | null;
  /** contract_ignored only: who overrode the contract. */
  ignoredBy?: 'rule' | 'user' | null;
  /** contract_ignored only: the lenient rule's server id. */
  ruleId?: string | null;
}

// ── Pure helpers ────────────────────────────────────────────────────────

/** Reason codes: [a-z0-9:_-], at most 80 chars; anything else becomes `_`. */
export function sanitizeReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const clean = String(reason).replace(/[^a-z0-9:_-]/gi, '_').slice(0, 80);
  return clean || null;
}

/** Check codes: [a-z0-9_]{1,40}, lowercased; otherwise null. */
export function sanitizeCheck(check: string | null | undefined): string | null {
  if (!check) return null;
  const clean = String(check).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
  return /^[a-z0-9_]{1,40}$/.test(clean) && /[a-z0-9]/.test(clean) ? clean : null;
}

/** Layout keys: [a-z0-9:_-]{1,40}; otherwise null. */
export function sanitizeLayout(layout: string | null | undefined): string | null {
  if (!layout) return null;
  const clean = String(layout).toLowerCase();
  return /^[a-z0-9][a-z0-9:_-]{0,39}$/.test(clean) ? clean : null;
}

function isKind(value: unknown): value is ParserRunKind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value);
}

/**
 * Split a reason code into check + kind: `fravaer_records_partial` →
 * `fravaer_records` + `partial`; `exception:TypeError` → kind `exception`.
 * A reason without a known kind suffix is its own check with kind null.
 */
export function splitReason(reason: string | null | undefined): { check: string | null; kind: ParserRunKind | null } {
  if (!reason) return { check: null, kind: null };
  const r = reason.toLowerCase();
  if (r.startsWith('exception:') || r === 'exception') return { check: null, kind: 'exception' };
  for (const kind of REASON_SUFFIX_KINDS) {
    if (r.endsWith(`_${kind}`)) return { check: sanitizeCheck(r.slice(0, -(kind.length + 1))), kind };
  }
  return { check: sanitizeCheck(r), kind: null };
}

/**
 * Classify a failed health check. Uses structured fields when the error
 * carries them (`check`, `kind`, `nativeRows`, `source`) and falls back to the
 * reason string. A was-non-empty failure comes from the guard, not the
 * page's own contract.
 */
export function classifyHealthFailure(err: {
  reason: string;
  check?: unknown;
  kind?: unknown;
  nativeRows?: unknown;
  source?: unknown;
}): { source: 'contract' | 'guard'; reason: string; check: string | null; kind: ParserRunKind | null; nativeRows: number | null } {
  const split = splitReason(err.reason);
  const check = typeof err.check === 'string' ? sanitizeCheck(err.check) ?? split.check : split.check;
  const kind = isKind(err.kind) ? err.kind : split.kind;
  const nativeRows = typeof err.nativeRows === 'number' && Number.isFinite(err.nativeRows) ? err.nativeRows : null;
  const source = err.source === 'guard' || kind === 'was_nonempty' ? 'guard' : 'contract';
  return { source, reason: err.reason, check, kind, nativeRows };
}

// ── Event ───────────────────────────────────────────────────────────────

export interface ParserRunEnv {
  userAgent: string;
  origin: string;
  pathname: string;
  doc: Document | null;
  storage: KeyValueStore;
  distinctId: string | undefined;
  /** Local calendar day, yyyy-mm-dd (dedupe/sampling key). */
  day: string;
  rcRev: string | null;
  appVersion: string | null;
}

/**
 * Build the event properties, or null when the run is not sent (Firefox,
 * unknown page, no identified student, sampled out or already sent today).
 * Records the run as sent in `env.storage` when it returns properties.
 */
export function buildParserRunProperties(report: ParserRunReport, env: ParserRunEnv): Record<string, unknown> | null {
  if (!PARSED_PAGES.has(report.page)) return null;
  if (/Firefox\//i.test(env.userAgent)) return null;
  if (!env.distinctId) return null;
  const reason = sanitizeReason(report.reason);
  const split = splitReason(reason);
  const check = sanitizeCheck(report.check) ?? split.check;
  const kind = isKind(report.kind) ? report.kind : split.kind;
  const decision = decideParserRun(
    // decideParserRun only distinguishes 'ok' (sampled) from everything else.
    { page: report.page, outcome: report.outcome as 'ok' | 'fallback', reason, distinctId: env.distinctId, day: env.day },
    env.storage,
  );
  if (!decision) return null;
  const path = sanitizedPagePath(env.pathname);
  const props: Record<string, unknown> = {
    parser_run_schema: PARSER_RUN_SCHEMA,
    platform: 'extension',
    app_version: env.appVersion,
    page: report.page,
    layout: sanitizeLayout(report.layout),
    outcome: report.outcome,
    source: report.source ?? null,
    check,
    kind,
    reason,
    rows_bucket: rowCountBucket(report.rows),
    native_rows_bucket: rowCountBucket(report.nativeRows),
    school_id: schoolIdFromPath(env.pathname),
    lectio_version: env.doc ? lectioVersionFromDocument(env.doc) : null,
    rc_rev: env.rcRev,
    sample_rate: decision.sampleRate,
    // Override auto properties so no query string or school id is sent.
    $current_url: `${env.origin}${path}`,
    $pathname: path,
    page_path: path,
  };
  if (report.outcome === 'contract_ignored') {
    props.ignored_by = report.ignoredBy ?? null;
    props.rule_id = report.ruleId ?? null;
  }
  return props;
}

function liveEnv(): ParserRunEnv {
  let appVersion: string | null = null;
  try {
    appVersion = browser.runtime.getManifest().version ?? null;
  } catch {
    // Not in an extension context (tests).
  }
  return {
    userAgent: navigator.userAgent,
    origin: window.location.origin,
    pathname: window.location.pathname,
    doc: document,
    storage: localStorage,
    distinctId: getContentDistinctId(),
    day: toLocalISODate(new Date()),
    rcRev: remoteConfigTelemetry().rcRev,
    appVersion,
  };
}

export interface ParserRunDeps {
  capture: (event: string, distinctId: string, properties: Record<string, unknown>) => void;
  env: () => ParserRunEnv;
}

/** Best effort; never throws. `deps` exists for tests. */
export function reportParserRun(report: ParserRunReport, deps: Partial<ParserRunDeps> = {}): void {
  try {
    const env = (deps.env ?? liveEnv)();
    const props = buildParserRunProperties(report, env);
    if (!props || !env.distinctId) return;
    (deps.capture ?? capture)(PARSER_RUN_EVENT, env.distinctId, props);
  } catch {
    // Telemetry is best effort.
  }
}
