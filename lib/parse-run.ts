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
//   (contract, guard, exception or remote).
//
// Pure apart from the injected deps, so the whole path is unit tested.

import { isPageHealthError } from './page-health';
import type { GuardOptions } from './parser-health';
import type { LenientMatch } from './remote-config';
import { classifyHealthFailure, type ParserRunKind, type ParserRunReport, type ParserRunSource } from './parser-telemetry';
import type { FallbackSource } from './native-fallback';

type HealthResult = { ok: true } | { ok: false; reason: string };

export interface ParseRunDeps {
  /** `assertParsedPage` from lib/parser-health. */
  assert: (page: string, result: HealthResult, rows: number, guard?: GuardOptions) => void;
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
  check(page: string, result: HealthResult, rows: number, guard?: GuardOptions, layout?: string): void {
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
