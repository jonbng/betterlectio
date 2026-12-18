// The health-check → outcome path that safeInject runs, driven by the real
// corpus fixture, the real parser, the real contract and the real remote
// config parser. Proves a `lenient` rule turns a fravaer_records_partial
// fallback into a render + `contract_ignored`.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { parseFravaersaarsager } from './fravaer-parse';
import { PageHealthError, checkFravaer, checkSchedule, isPageHealthError } from './page-health';
import { assertParsedPage, clearParsedPages, parserGuardScope, takeParsedPage, viewedElevIdFromSearch, type GuardOptions } from './parser-health';
import { parseRemoteConfig, resolveLenient, type RemoteConfig } from './remote-config';
import { ParseRunTracker, fravaerSiblingDegraded, reportScheduleRun, scheduleOwnerFor, type ScheduleRunDeps } from './parse-run';
import { parseScheduleWeekFor } from './schedule-week-parse';
import type { ParserRunReport } from './parser-telemetry';

const FIXTURE = join(import.meta.dir, '..', 'test-corpus', 'fixtures', 'fravaer-aarsager', '24.092-real.html');
const ctx = { version: '0.0.51', browser: 'chrome', schoolId: '94', now: Date.parse('2026-12-18T12:00:00Z') };

function setup(config: RemoteConfig | null, showAnyway = false) {
  const reports: ParserRunReport[] = [];
  const tracker = new ParseRunTracker({
    assert: assertParsedPage,
    takeRows: (page) => takeParsedPage(page)?.rows,
    lenient: (page, failure) => resolveLenient(config, page, failure, ctx),
    showAnyway: () => showAnyway,
    report: (r) => void reports.push(r),
  });
  return { tracker, reports };
}

/** Mimics safeInject: run the injector, then succeeded() or failed(). */
function inject(tracker: ParseRunTracker, page: string, injector: () => void): { rendered: boolean; fallback?: { source: string; reason: string } } {
  try {
    injector();
    tracker.succeeded(page);
    return { rendered: true };
  } catch (err) {
    return { rendered: false, fallback: tracker.failed(page, err) };
  }
}

/** The real årsager fixture with the parser "broken": it now only finds 1 record. */
function brokenAarsagerInjector(tracker: ParseRunTracker, rendered: string[]) {
  return () => {
    const { document } = parseHTML(readFileSync(FIXTURE, 'utf8'));
    const parsed = parseFravaersaarsager(document as unknown as Document);
    expect(parsed.records.length).toBeGreaterThanOrEqual(8); // sanity: the real parse is healthy
    const data = { holds: [], records: parsed.records.slice(0, 1), missingReasons: parsed.missingReasons };
    tracker.check('fravaer', checkFravaer(document as unknown as Document, data, false), data.records.length, undefined, 'fravaer:aarsager');
    rendered.push('fravaer');
  };
}

describe('lenient contract rules (fixture-driven)', () => {
  test('without a rule, fravaer_records_partial falls back to native with a contract parser_run', () => {
    clearParsedPages();
    const { tracker, reports } = setup(null);
    const rendered: string[] = [];
    const result = inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, rendered));
    expect(result).toEqual({ rendered: false, fallback: { source: 'contract', reason: 'fravaer_records_partial' } });
    expect(rendered).toEqual([]);
    expect(reports).toEqual([
      expect.objectContaining({
        page: 'fravaer', outcome: 'fallback', source: 'contract', reason: 'fravaer_records_partial',
        check: 'fravaer_records', kind: 'partial', layout: 'fravaer:aarsager', rows: 1,
      }),
    ]);
  });

  test('a lenient rule renders anyway and reports contract_ignored with the rule id', () => {
    clearParsedPages();
    const config = parseRemoteConfig({
      rules: [{ id: 'r-77', key: 'contract:fravaer:fravaer_records_partial', mode: 'lenient' }],
    })!;
    const { tracker, reports } = setup(config);
    const rendered: string[] = [];
    expect(inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, rendered))).toEqual({ rendered: true });
    expect(rendered).toEqual(['fravaer']);
    expect(reports).toEqual([
      expect.objectContaining({
        page: 'fravaer', outcome: 'contract_ignored', source: 'contract', reason: 'fravaer_records_partial',
        check: 'fravaer_records', kind: 'partial', layout: 'fravaer:aarsager', rows: 1,
        ignoredBy: 'rule', ruleId: 'r-77',
      }),
    ]);
  });

  test('a whole-page and a per-check lenient rule work too; another page\'s rule does not', () => {
    for (const key of ['contract:fravaer', 'contract:fravaer:fravaer_records']) {
      clearParsedPages();
      const { tracker, reports } = setup(parseRemoteConfig({ rules: [{ key, mode: 'lenient' }] }));
      expect(inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, [])).rendered).toBe(true);
      expect(reports[0].outcome).toBe('contract_ignored');
    }
    clearParsedPages();
    const { tracker } = setup(parseRemoteConfig({ rules: [{ key: 'contract:karakterer', mode: 'lenient' }] }));
    expect(inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, [])).rendered).toBe(false);
  });

  test('a lenient rule for another school does not apply', () => {
    clearParsedPages();
    const config = parseRemoteConfig({ rules: [], scopedRules: [{ key: 'contract:fravaer', mode: 'lenient', schoolIds: [7] }] });
    const { tracker } = setup(config);
    expect(inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, [])).rendered).toBe(false);
  });

  test('the session "Vis BetterLectio alligevel" override renders and reports ignored_by user', () => {
    clearParsedPages();
    const { tracker, reports } = setup(null, true);
    expect(inject(tracker, 'fravaer', brokenAarsagerInjector(tracker, [])).rendered).toBe(true);
    expect(reports[0]).toMatchObject({ outcome: 'contract_ignored', ignoredBy: 'user', ruleId: null });
  });

  test('the healthy fixture renders with an ok parser_run and no override involved', () => {
    clearParsedPages();
    let asked = 0;
    const reports: ParserRunReport[] = [];
    const tracker = new ParseRunTracker({
      assert: assertParsedPage,
      takeRows: (page) => takeParsedPage(page)?.rows,
      lenient: () => { asked++; return null; },
      showAnyway: () => { asked++; return false; },
      report: (r) => void reports.push(r),
    });
    const { document } = parseHTML(readFileSync(FIXTURE, 'utf8'));
    const parsed = parseFravaersaarsager(document as unknown as Document);
    const data = { holds: [], ...parsed };
    expect(inject(tracker, 'fravaer', () => tracker.check('fravaer', checkFravaer(document as unknown as Document, data, false), data.records.length, undefined, 'fravaer:aarsager')).rendered).toBe(true);
    expect(asked).toBe(0);
    expect(reports).toEqual([expect.objectContaining({ outcome: 'ok', layout: 'fravaer:aarsager', rows: data.records.length })]);
  });
});

describe('ParseRunTracker outcomes', () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  }

  test('a guard failure is source guard; lenient covers it too', () => {
    const { document } = parseHTML('<html><body><div id="masterContent"><table>' +
      '<tr><td>a</td><td>b</td></tr>'.repeat(5) + '</table></div></body></html>');
    const storage = memoryStorage();
    const guard: GuardOptions = { key: 'karakterer', scope: '94:1', storage, root: document as unknown as Document, now: 1000 };
    assertParsedPage('karakterer', { ok: true }, 6, guard); // last visit: 6 rows
    takeParsedPage('karakterer');

    const plain = setup(null);
    const r1 = inject(plain.tracker, 'karakterer', () => plain.tracker.check('karakterer', { ok: true }, 0, { ...guard, now: 2000 }));
    expect(r1.fallback).toEqual({ source: 'guard', reason: 'karakterer_was_nonempty' });
    expect(plain.reports[0]).toMatchObject({ source: 'guard', kind: 'was_nonempty', check: 'karakterer' });

    const lenient = setup(parseRemoteConfig({ rules: [{ key: 'contract:karakterer:karakterer_was_nonempty', mode: 'lenient' }] }));
    const r2 = inject(lenient.tracker, 'karakterer', () => lenient.tracker.check('karakterer', { ok: true }, 0, { ...guard, now: 3000 }));
    expect(r2.rendered).toBe(true);
    expect(lenient.reports[0]).toMatchObject({ outcome: 'contract_ignored', source: 'guard' });
  });

  test('exceptions are never ignored and report kind exception', () => {
    clearParsedPages();
    const { tracker, reports } = setup(parseRemoteConfig({ rules: [{ key: 'contract:lektier', mode: 'lenient' }] }), true);
    const r = inject(tracker, 'lektier', () => { throw new TypeError('x is undefined'); });
    expect(r.fallback).toEqual({ source: 'exception', reason: 'exception:TypeError' });
    expect(reports[0]).toMatchObject({ outcome: 'fallback', source: 'exception', kind: 'exception' });
  });

  test('a degraded render reports outcome error with the sibling check/kind', () => {
    clearParsedPages();
    const { tracker, reports } = setup(null);
    inject(tracker, 'fravaer', () => {
      tracker.check('fravaer', { ok: true }, 4, undefined, 'fravaer:oversigt');
      tracker.markDegraded('fravaer', { check: 'fravaer_sibling', kind: 'sibling_missing', reason: 'fravaer_sibling_missing' });
    });
    expect(reports).toEqual([expect.objectContaining({
      outcome: 'error', source: 'contract', check: 'fravaer_sibling', kind: 'sibling_missing', layout: 'fravaer:oversigt', rows: 4,
    })]);
  });

  test('structured nativeRows from the contract result or error are forwarded', () => {
    clearParsedPages();
    const { tracker, reports } = setup(null);
    inject(tracker, 'lektier', () => tracker.check('lektier', { ok: true, nativeRows: 12 } as { ok: true }, 12));
    expect(reports[0]).toMatchObject({ outcome: 'ok', nativeRows: 12 });
    const err = Object.assign(new PageHealthError('lektier', 'lektier_empty'), { check: 'lektier', kind: 'empty', nativeRows: 9 });
    expect(isPageHealthError(err)).toBe(true);
    inject(tracker, 'lektier', () => { throw err; });
    expect(reports[1]).toMatchObject({ outcome: 'fallback', check: 'lektier', kind: 'empty', nativeRows: 9 });
  });

  test('remote fallbacks report source remote; reset forgets a page view', () => {
    const { tracker, reports } = setup(null);
    tracker.check('opgaver', { ok: true }, 3, undefined, 'opgaver');
    expect(tracker.remote('opgaver', '*')).toEqual({ source: 'remote', reason: 'remote:*' });
    expect(reports[0]).toMatchObject({ outcome: 'fallback', source: 'remote', reason: 'remote:*', layout: 'opgaver' });
    tracker.check('lektier', { ok: true }, 3, undefined, 'lektier');
    tracker.reset();
    expect(tracker.layoutOf('lektier')).toBeNull();
    clearParsedPages();
  });
});

describe('fravær sibling → degraded render', () => {
  test('object form (status + reason) from the combined data', () => {
    expect(fravaerSiblingDegraded({ sibling: { status: 'ok', reason: null, partial: false } })).toBeNull();
    expect(fravaerSiblingDegraded({ sibling: { status: 'missing', reason: 'fravaer_sibling_missing', partial: true } })).toEqual({
      check: 'fravaer', kind: 'sibling_missing', reason: 'fravaer_sibling_missing',
    });
    expect(fravaerSiblingDegraded({ sibling: { status: 'unhealthy', reason: 'sibling_fravaer_records_partial', partial: true } })).toEqual({
      check: 'sibling_fravaer_records', kind: 'partial', reason: 'sibling_fravaer_records_partial',
    });
  });

  test('bare status string, and defaults when the reason is absent or unsafe', () => {
    expect(fravaerSiblingDegraded({ sibling: 'missing' })).toMatchObject({ kind: 'sibling_missing', reason: 'fravaer_sibling_missing' });
    expect(fravaerSiblingDegraded({ sibling: 'unhealthy', siblingReason: 'Navn Efternavn <b>' })).toMatchObject({
      reason: 'sibling_fravaer_partial', kind: 'partial',
    });
    expect(fravaerSiblingDegraded({ sibling: { status: 'unhealthy' } })).toMatchObject({ reason: 'sibling_fravaer_partial' });
  });

  test('current-page-only data, ok siblings and junk are not degraded', () => {
    for (const data of [{}, null, undefined, { sibling: 'ok' }, { sibling: 42 }, { sibling: { status: 'weird' } }, 'x']) {
      expect(fravaerSiblingDegraded(data)).toBeNull();
    }
  });

  test('a missing sibling renders and sends one parser_run error with the sibling check/kind', () => {
    clearParsedPages();
    const { tracker, reports } = setup(null);
    const r = inject(tracker, 'fravaer', () => {
      tracker.check('fravaer', { ok: true }, 4, undefined, 'fravaer:oversigt');
      const degraded = fravaerSiblingDegraded({ sibling: { status: 'missing', reason: 'fravaer_sibling_missing' } });
      if (degraded) tracker.markDegraded('fravaer', degraded);
    });
    expect(r.rendered).toBe(true);
    expect(reports).toEqual([expect.objectContaining({
      outcome: 'error', source: 'contract', check: 'fravaer', kind: 'sibling_missing', reason: 'fravaer_sibling_missing', layout: 'fravaer:oversigt',
    })]);
  });
});

describe('guard scope as content.tsx builds it (viewed student)', () => {
  /** content.tsx parserGuard(): school + viewer + the viewed elevid from the URL. */
  const scopeFor = (search: string, viewer: string | null = '123') =>
    parserGuardScope({ schoolId: '94', viewerId: viewer, viewedElevId: viewedElevIdFromSearch(search) });

  test('own pages keep the old school:viewer scope; other students get their own', () => {
    expect(scopeFor('')).toBe('94:123');
    expect(scopeFor('?elevid=123&prevurl=x')).toBe('94:123');
    expect(scopeFor('?elevid=456')).toBe('94:123:e456');
    expect(scopeFor('?elevid=45a6')).toBe('94:123');
  });

  test("a viewed student's empty page is never compared with the viewer's full one", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const rowsHtml = Array.from({ length: 6 }, (_, i) => `<tr><td>r${i}</td><td>x</td><td>y</td></tr>`).join('');
    const { document } = parseHTML(`<html><body><div id="masterContent"><table><tr><th>a</th><th>b</th><th>c</th></tr>${rowsHtml}</table></div></body></html>`);
    const guard = (search: string): GuardOptions => ({ key: 'opgaver', scope: scopeFor(search), storage, root: document as unknown as Document });
    clearParsedPages();
    assertParsedPage('opgaver', { ok: true }, 25, guard(''));
    // Same viewer, other student with 0 rows: a different scope, so no was_nonempty.
    expect(() => assertParsedPage('opgaver', { ok: true }, 0, guard('?elevid=456'))).not.toThrow();
    // Control: the viewer's own scope does fire on the same page (anchor gone, content present).
    expect(() => assertParsedPage('opgaver', { ok: true }, 0, guard(''))).toThrow(PageHealthError);
    clearParsedPages();
  });
});

describe('schedule parser_run (page skema)', () => {
  const WEEK = join(import.meta.dir, '..', 'test-corpus', 'fixtures', 'schedule-week', '24.092-real-w51.html');
  const load = () => {
    const html = readFileSync(WEEK, 'utf8');
    const { document } = parseHTML(html);
    const id = /elevid=(\d+)/.exec(html)![1];
    return { doc: document as unknown as Document, id };
  };
  const deps = (reports: ParserRunReport[], parse: ScheduleRunDeps['parse'] = parseScheduleWeekFor): ScheduleRunDeps => ({
    parse,
    check: checkSchedule,
    report: (r) => void reports.push(r),
  });

  test('the real week parses healthy: one ok run with rows', async () => {
    const { doc, id } = load();
    const reports: ParserRunReport[] = [];
    const run = await reportScheduleRun(doc, { param: 'elevid', id }, 'skema:week', deps(reports));
    expect(reports).toEqual([run!]);
    expect(run).toMatchObject({ page: 'skema', outcome: 'ok', layout: 'skema:week' });
    expect(run!.rows).toBeGreaterThan(10);
  });

  test('a parser that loses a whole day reports a contract error (never a fallback)', async () => {
    const { doc, id } = load();
    const reports: ParserRunReport[] = [];
    const lossy: ScheduleRunDeps['parse'] = async (d, owner) => {
      const all = await parseScheduleWeekFor(d, owner);
      const firstDay = all[0]!.lesson_date;
      return all.filter((l) => l.lesson_date !== firstDay);
    };
    const run = await reportScheduleRun(doc, { param: 'elevid', id }, 'skema:forside', deps(reports, lossy));
    expect(run).toMatchObject({ page: 'skema', outcome: 'error', source: 'contract', check: 'skema_day', kind: 'empty', reason: 'skema_day_empty', layout: 'skema:forside' });
    expect(run!.nativeRows).toBeGreaterThan(run!.rows!);
  });

  test('a parser that finds nothing reports skema_bricks_empty', async () => {
    const { doc, id } = load();
    const reports: ParserRunReport[] = [];
    const run = await reportScheduleRun(doc, { param: 'elevid', id }, 'skema:week', deps(reports, async () => []));
    expect(run).toMatchObject({ outcome: 'error', source: 'contract', check: 'skema_bricks', kind: 'empty', rows: 0 });
  });

  test('parse errors: shape errors are threw, identity mismatch is not ours, others are exceptions', async () => {
    const { doc, id } = load();
    const reports: ParserRunReport[] = [];
    const { document: empty } = parseHTML(`<html><body><a href="?elevid=${id}">x</a></body></html>`);
    const threw = await reportScheduleRun(empty as unknown as Document, { param: 'elevid', id }, 'skema:week', deps(reports));
    expect(threw).toMatchObject({ outcome: 'error', source: 'exception', check: 'schedule_table_missing', kind: 'threw' });
    expect(await reportScheduleRun(doc, { param: 'elevid', id: '1' }, 'skema:week', deps(reports))).toBeNull();
    const boom = await reportScheduleRun(doc, { param: 'elevid', id }, 'skema:week', deps(reports, async () => { throw new TypeError('x'); }));
    expect(boom).toMatchObject({ outcome: 'error', source: 'exception', kind: 'exception', reason: 'exception:TypeError' });
    expect(reports).toHaveLength(2);
  });

  test('never throws, even when the reporter does', async () => {
    const { doc, id } = load();
    const run = await reportScheduleRun(doc, { param: 'elevid', id }, 'skema:week', {
      parse: parseScheduleWeekFor, check: checkSchedule, report: () => { throw new Error('sink down'); },
    });
    expect(run).toBeNull();
  });

  test('scheduleOwnerFor', () => {
    expect(scheduleOwnerFor('', '123')).toEqual({ param: 'elevid', id: '123' });
    expect(scheduleOwnerFor('?week=512026', '123')).toEqual({ param: 'elevid', id: '123' });
    expect(scheduleOwnerFor('?type=elev&elevid=456', '123')).toEqual({ param: 'elevid', id: '456' });
    expect(scheduleOwnerFor('?type=laerer&laererid=789', '123')).toEqual({ param: 'laererid', id: '789' });
    expect(scheduleOwnerFor('?type=stamklasse&klasseid=1', '123')).toBeNull();
    expect(scheduleOwnerFor('?type=lokale&lokaleid=1', '123')).toBeNull();
    expect(scheduleOwnerFor('', null)).toBeNull();
    expect(scheduleOwnerFor('', 'abc')).toBeNull();
  });
});
