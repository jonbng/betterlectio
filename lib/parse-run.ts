// Per-page-view bookkeeping between an injector's health check and
// `safeInject`'s outcome, and the one place that decides:
//
// - contract/guard failure → throw PageHealthError (safeInject falls back to
//   native Lectio), unless a remote `lenient` rule (`contract:<page>[:<reason>
//   |:<check>]`) or the student's session "Vis BetterLectio alligevel" says to
//   render anyway, in which case the page renders and `parser_run` reports
//   `contract_ignored`;
// - which single `parser_run` a page view sends: ok, contract_ignored, error
//   (rendered with incomplete data, e.g. a fravær sibling page), or fallback
//   (contract, guard, exception or remote);
// - the fravær sibling state (partial data notice) and the schedule parser
//   health run (page `skema`, telemetry only: outcome ok or error).
//
// Pure apart from the injected deps, so the whole path is unit tested.

import { isPageHealthError, type PageHealth } from './page-health';
import type { GuardOptions } from './parser-health';
import type { LenientMatch } from './remote-config';
import { classifyHealthFailure, splitReason, type ParserRunKind, type ParserRunReport, type ParserRunSource } from './parser-telemetry';
import type { FallbackSource } from './native-fallback';


export interface ParseRunDeps {
  /** `assertParsedPage` from lib/parser-health. */
  assert: (page: string, result: PageHealth, rows: number, guard?: GuardOptions) => void;
  /** Rows recorded by `assert` (consumed once): `takeParsedPage(page)?.rows`. */
  takeRows: (page: string) => number | undefined;
  /** Remote lenient lookup (`getRemoteLenient`). */
  lenient: (page: string, failure: { reason: string; check: string | null }) => LenientMatch | null;
  /** Session "Vis BetterLectio alligevel" for this page. */
  showAnyway: (page: string) => boolean;
  report: (run: ParserRunReport) => void;
  log?: (message: string) => void;
}

export interface Degraded {
  check: string;
  kind: ParserRunKind;
  reason: string;
}

interface Ignored {
  failure: ReturnType<typeof classifyHealthFailure>;
  ignoredBy: 'rule' | 'user';
  ruleId: string | null;
}

function nativeRowsOf(value: unknown): number | null {
  const n = (value as { nativeRows?: unknown } | null)?.nativeRows;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export class ParseRunTracker {
  private readonly ignored = new Map<string, Ignored>();
  private readonly degraded = new Map<string, Degraded>();
  private readonly layouts = new Map<string, string>();
  private readonly nativeRows = new Map<string, number>();

  constructor(private readonly deps: ParseRunDeps) {}

  /**
   * Injectors call this instead of `assertParsedPage`. Throws PageHealthError
   * on a failed check unless it is ignored (see the module comment).
   */
  check(page: string, result: PageHealth, rows: number, guard?: GuardOptions, layout?: string): void {
    if (layout) this.layouts.set(page, layout);
    const native = nativeRowsOf(result);
    if (native != null) this.nativeRows.set(page, native);
    try {
      this.deps.assert(page, result, rows, guard);
    } catch (err) {
      if (!isPageHealthError(err)) throw err;
      const failure = classifyHealthFailure(err);
      const lenient = this.deps.lenient(page, { reason: failure.reason, check: failure.check });
      if (!lenient && !this.deps.showAnyway(page)) throw err;
      this.deps.log?.(`[BetterLectio] ${page} health check failed (${failure.reason}) but is ignored (${lenient ? lenient.matchedKey : 'show-anyway'})`);
      this.ignored.set(page, { failure, ignoredBy: lenient ? 'rule' : 'user', ruleId: lenient?.ruleId ?? null });
    }
  }

  /** The page rendered, but from incomplete data the student is told about. */
  markDegraded(page: string, degraded: Degraded): void {
    this.degraded.set(page, degraded);
  }

  layoutOf(page: string): string | null {
    return this.layouts.get(page) ?? null;
  }

  /** The injector finished without throwing: send its one parser_run. */
  succeeded(page: string): void {
    const rows = this.deps.takeRows(page);
    const ignored = this.ignored.get(page);
    const degraded = this.degraded.get(page);
    const layout = this.layoutOf(page);
    const nativeRows = this.nativeRows.get(page) ?? null;
    this.reset(page);
    if (ignored) {
      this.deps.report({
        page,
        outcome: 'contract_ignored',
        source: ignored.failure.source,
        reason: ignored.failure.reason,
        check: ignored.failure.check,
        kind: ignored.failure.kind,
        layout,
        rows,
        nativeRows: ignored.failure.nativeRows ?? nativeRows,
        ignoredBy: ignored.ignoredBy,
        ruleId: ignored.ruleId,
      });
    } else if (degraded) {
      this.deps.report({ page, outcome: 'error', source: 'contract', ...degraded, layout, rows, nativeRows });
    } else if (rows !== undefined) {
      this.deps.report({ page, outcome: 'ok', layout, rows, nativeRows });
    }
  }

  /**
   * The injector threw (sync or async): send the fallback parser_run and
   * return what the native fallback needs (source + static reason).
   */
  failed(page: string, err: unknown): { source: FallbackSource; reason: string } {
    const rows = this.deps.takeRows(page);
    const layout = this.layoutOf(page);
    const nativeRows = this.nativeRows.get(page) ?? null;
    this.reset(page);
    if (isPageHealthError(err)) {
      const failure = classifyHealthFailure(err);
      this.deps.report({
        page,
        outcome: 'fallback',
        source: failure.source,
        reason: failure.reason,
        check: failure.check,
        kind: failure.kind,
        layout,
        rows,
        nativeRows: failure.nativeRows ?? nativeRows,
      });
      return { source: failure.source, reason: failure.reason };
    }
    const name = err instanceof Error ? err.name : typeof err;
    const reason = `exception:${name}`.slice(0, 60);
    this.deps.report({ page, outcome: 'fallback', source: 'exception', reason, kind: 'exception', layout, rows });
    return { source: 'exception', reason };
  }

  /** A remote `native` rule kept or took the page away. */
  remote(page: string, matchedKey: string | null): { source: ParserRunSource & FallbackSource; reason: string } {
    const reason = `remote:${matchedKey ?? page}`;
    this.deps.report({ page, outcome: 'fallback', source: 'remote', reason, layout: this.layoutOf(page) });
    this.reset(page);
    return { source: 'remote', reason };
  }

  /** Forget one page, or everything (new page view after an instant-nav swap). */
  reset(page?: string): void {
    if (page === undefined) {
      this.ignored.clear();
      this.degraded.clear();
      this.layouts.clear();
      this.nativeRows.clear();
      return;
    }
    this.ignored.delete(page);
    this.degraded.delete(page);
    this.layouts.delete(page);
    this.nativeRows.delete(page);
  }
}

// ── Fravær sibling ──────────────────────────────────────────────────────

const SIBLING_REASON_RE = /^[a-z0-9_]{1,60}$/;

/**
 * The fravær view combines the current page with the other fravær page
 * (fetched). When that sibling could not be fetched or failed its own
 * contract, the page still renders, with a visible "Kunne ikke hente alle
 * data" notice and one `parser_run{outcome:'error'}`.
 *
 * Accepts the combined data's `sibling` as an object
 * (`{status:'ok'|'missing'|'unhealthy', reason}`) or as a bare status
 * string. Returns null when the sibling is fine or not reported (current-page
 * data only). check/kind come from the reason (`fravaer_sibling_missing` →
 * `fravaer` + `sibling_missing`; `sibling_fravaer_records_partial` →
 * `sibling_fravaer_records` + `partial`).
 */
export function fravaerSiblingDegraded(data: unknown): Degraded | null {
  const raw = (data as { sibling?: unknown; siblingReason?: unknown } | null)?.sibling;
  let status: unknown = raw;
  let reason: unknown = (data as { siblingReason?: unknown } | null)?.siblingReason;
  if (raw && typeof raw === 'object') {
    status = (raw as { status?: unknown }).status;
    reason = (raw as { reason?: unknown }).reason;
  }
  if (status !== 'missing' && status !== 'unhealthy') return null;
  const fallbackReason = status === 'missing' ? 'fravaer_sibling_missing' : 'sibling_fravaer_partial';
  const code = typeof reason === 'string' && SIBLING_REASON_RE.test(reason) ? reason : fallbackReason;
  const split = splitReason(code);
  return {
    check: split.check ?? 'fravaer_sibling',
    kind: split.kind ?? (status === 'missing' ? 'sibling_missing' : 'partial'),
    reason: code,
  };
}

// ── Schedule (page `skema`) ─────────────────────────────────────────────

/** Whose SkemaNy week a page shows, for the parser's identity guard. */
export interface ScheduleRunOwner {
  param: 'elevid' | 'laererid';
  id: string;
}

/**
 * The owner of the SkemaNy page at `search`: an explicit `elevid`/`laererid`,
 * or the logged-in student on their own page (no id in the URL). Class, room
 * and hold schedules have no person owner: null (not measured).
 */
export function scheduleOwnerFor(
  search: string | null | undefined,
  ownStudentId: string | null | undefined,
): ScheduleRunOwner | null {
  const s = search || '';
  const elev = /[?&]elevid=(\d{1,20})(?:&|#|$)/i.exec(s)?.[1];
  if (elev) return { param: 'elevid', id: elev };
  const laerer = /[?&]laererid=(\d{1,20})(?:&|#|$)/i.exec(s)?.[1];
  if (laerer) return { param: 'laererid', id: laerer };
  if (/[?&](klasseid|lokaleid|holdelementid|holdid|ressourceid|gruppeid)=/i.test(s)) return null;
  const own = (ownStudentId ?? '').trim();
  return /^\d{1,20}$/.test(own) ? { param: 'elevid', id: own } : null;
}

export interface ScheduleRunDeps {
  /** `parseScheduleWeekFor` from lib/schedule-week-parse. */
  parse: (doc: Document, owner: ScheduleRunOwner) => Promise<ReadonlyArray<{ lesson_date?: string | null }>>;
  /** `checkSchedule` from lib/page-health. */
  check: (doc: Document, parsed: ReadonlyArray<{ lesson_date?: string | null }>) => PageHealth;
  report: (run: ParserRunReport) => void;
}

/** Parse errors that mean "not this owner's schedule", not "parser broken". */
const SCHEDULE_CONTEXT_ERRORS = new Set(['schedule_identity_mismatch']);

/**
 * Measure the shared week parser on a SkemaNy document (the schedule page's
 * pristine DOM, or the week the forside panel fetched) and send one
 * `parser_run` for page `skema`. Telemetry only: the schedule is shown from
 * Lectio's own bricks either way, so a failed contract is outcome `error`
 * (never `fallback`), and a parse error is source `exception`, kind `threw`.
 * Resolves to the report it sent (null when nothing was sent). Never throws.
 */
export async function reportScheduleRun(
  doc: Document,
  owner: ScheduleRunOwner,
  layout: string,
  deps: ScheduleRunDeps,
): Promise<ParserRunReport | null> {
  let run: ParserRunReport;
  try {
    let parsed: ReadonlyArray<{ lesson_date?: string | null }>;
    try {
      parsed = await deps.parse(doc, owner);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && SCHEDULE_CONTEXT_ERRORS.has(code)) return null;
      if (typeof code === 'string' && /^[a-z0-9_]{1,40}$/.test(code)) {
        run = { page: 'skema', outcome: 'error', source: 'exception', reason: code, check: code, kind: 'threw', layout };
      } else {
        const name = err instanceof Error ? err.name : typeof err;
        run = { page: 'skema', outcome: 'error', source: 'exception', reason: `exception:${name}`.slice(0, 60), kind: 'exception', layout };
      }
      deps.report(run);
      return run;
    }
    const health = deps.check(doc, parsed);
    if (health.ok) {
      run = { page: 'skema', outcome: 'ok', layout, rows: parsed.length };
    } else {
      const failure = classifyHealthFailure(health);
      run = {
        page: 'skema',
        outcome: 'error',
        source: 'contract',
        reason: failure.reason,
        check: failure.check,
        kind: failure.kind,
        layout,
        rows: parsed.length,
        nativeRows: failure.nativeRows,
      };
    }
    deps.report(run);
    return run;
  } catch {
    return null;
  }
}
