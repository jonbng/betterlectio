// `parser_run` PostHog event: one sampled, deduped event per page parse so
// parser health can be broken down by page × school × extension version ×
// Lectio version (admin "Parser health" view).
//
// Privacy: properties are the page key, outcome, a static reason code, a
// row-count bucket, the numeric school id, Lectio's version number and the
// sanitized path (no query, no school id). Never names, titles or raw URLs.
// Firefox is skipped: its manifest declares `data_collection_permissions:
// none` and adding a category would be a manifest change.

import { capture, getContentDistinctId } from './posthog';
import { sanitizedPagePath } from './native-fallback';
import { toLocalISODate } from './local-date';
import {
  decideParserRun,
  lectioVersionFromDocument,
  rowCountBucket,
  schoolIdFromPath,
} from './parser-health';

export const PARSER_RUN_EVENT = 'parser_run';

/** Pages whose injector runs a parser health contract. */
export const PARSED_PAGES = new Set([
  'forside',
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

export interface ParserRunReport {
  page: string;
  outcome: 'ok' | 'fallback';
  /** contract = health check failed, exception = injector threw. */
  source?: 'contract' | 'exception' | null;
  reason?: string | null;
  rows?: number | null;
}

function isFirefox(): boolean {
  try {
    return /Firefox\//i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

/** Best effort; never throws. */
export function reportParserRun(report: ParserRunReport): void {
  try {
    if (!PARSED_PAGES.has(report.page) || isFirefox()) return;
    const distinctId = getContentDistinctId();
    if (!distinctId) return;
    const reason = report.reason ? report.reason.replace(/[^a-z0-9:_-]/gi, '_').slice(0, 80) : null;
    const decision = decideParserRun(
      { page: report.page, outcome: report.outcome, reason, distinctId, day: toLocalISODate(new Date()) },
      localStorage,
    );
    if (!decision) return;
    const path = sanitizedPagePath(window.location.pathname);
    capture(PARSER_RUN_EVENT, distinctId, {
      page: report.page,
      outcome: report.outcome,
      source: report.source ?? null,
      reason,
      rows_bucket: rowCountBucket(report.rows),
      school_id: schoolIdFromPath(window.location.pathname),
      lectio_version: lectioVersionFromDocument(document),
      sample_rate: decision.sampleRate,
      parser_run_schema: 1,
      // Override auto properties so no query string or school id is sent.
      $current_url: `${window.location.origin}${path}`,
      $pathname: path,
      page_path: path,
    });
  } catch {
    // Telemetry is best effort.
  }
}
