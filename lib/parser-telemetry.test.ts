// reportParserRun / parser_run schema 2: Firefox gate, $current_url and
// $pathname override, numeric school_id, reason sanitizer, page filter,
// sampling/dedupe, and every schema-2 field.
import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  PARSED_PAGES,
  PARSER_RUN_EVENT,
  buildParserRunProperties,
  classifyHealthFailure,
  reportParserRun,
  sanitizeCheck,
  sanitizeLayout,
  sanitizeReason,
  splitReason,
  type ParserRunEnv,
  type ParserRunReport,
} from './parser-telemetry';
import { PARSER_RUN_SENT_STORAGE_KEY, sampleFraction } from './parser-health';

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

function memoryStorage() {
  const map = new Map<string, string>();
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

const { document: footerDoc } = parseHTML(
  '<html><body><div id="s_m_VersionInfoLink">Lectio version 24.096 · Anna Hansen</div></body></html>',
);

function env(over: Partial<ParserRunEnv> = {}): ParserRunEnv {
  return {
    userAgent: CHROME_UA,
    origin: 'https://www.lectio.dk',
    pathname: '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx',
    doc: footerDoc as unknown as Document,
    storage: memoryStorage(),
    distinctId: 'lectio:60123456789',
    day: '2026-12-18',
    rcRev: 'rev-7',
    appVersion: '0.0.51',
    ...over,
  };
}

const fallback: ParserRunReport = {
  page: 'fravaer',
  outcome: 'fallback',
  source: 'contract',
  reason: 'fravaer_records_partial',
  layout: 'fravaer:aarsager',
  rows: 3,
  nativeRows: 30,
};

describe('schema 2 properties', () => {
  test('a contract fallback carries every schema-2 field', () => {
    const props = buildParserRunProperties(fallback, env())!;
    expect(props).toEqual({
      parser_run_schema: 2,
      platform: 'extension',
      app_version: '0.0.51',
      page: 'fravaer',
      layout: 'fravaer:aarsager',
      outcome: 'fallback',
      source: 'contract',
      check: 'fravaer_records',
      kind: 'partial',
      reason: 'fravaer_records_partial',
      rows_bucket: '2-4',
      native_rows_bucket: '25-49',
      school_id: '94',
      lectio_version: '24.096',
      rc_rev: 'rev-7',
      sample_rate: 1,
      $current_url: 'https://www.lectio.dk/lectio/:school/subnav/fravaerelev_fravaersaarsager.aspx',
      $pathname: '/lectio/:school/subnav/fravaerelev_fravaersaarsager.aspx',
      page_path: '/lectio/:school/subnav/fravaerelev_fravaersaarsager.aspx',
    });
  });

  test('structured check/kind win over the reason string', () => {
    const props = buildParserRunProperties({ ...fallback, check: 'fravaer_sibling', kind: 'sibling_missing' }, env())!;
    expect(props.check).toBe('fravaer_sibling');
    expect(props.kind).toBe('sibling_missing');
  });

  test('guard, exception and remote sources', () => {
    expect(buildParserRunProperties({ page: 'karakterer', outcome: 'fallback', source: 'guard', reason: 'karakterer_was_nonempty' }, env()))
      .toMatchObject({ source: 'guard', check: 'karakterer', kind: 'was_nonempty' });
    expect(buildParserRunProperties({ page: 'opgaver', outcome: 'fallback', source: 'exception', reason: 'exception:TypeError' }, env()))
      .toMatchObject({ source: 'exception', check: null, kind: 'exception', reason: 'exception:TypeError' });
  });

  test('contract_ignored adds ignored_by and rule_id; other outcomes do not', () => {
    const ignored = buildParserRunProperties(
      { ...fallback, outcome: 'contract_ignored', ignoredBy: 'rule', ruleId: '12' },
      env(),
    )!;
    expect(ignored).toMatchObject({ outcome: 'contract_ignored', ignored_by: 'rule', rule_id: '12', sample_rate: 1 });
    expect('ignored_by' in buildParserRunProperties(fallback, env())!).toBe(false);
  });

  test('unknown native rows and rows give "unknown" buckets; missing footer gives null version', () => {
    const props = buildParserRunProperties({ page: 'profil', outcome: 'fallback', reason: 'profil_all_fields_empty' }, env({ doc: null }))!;
    expect(props).toMatchObject({ rows_bucket: 'unknown', native_rows_bucket: 'unknown', lectio_version: null, layout: null, source: null });
  });
});

describe('privacy', () => {
  test('$current_url and $pathname drop the query string and school id', () => {
    const props = buildParserRunProperties(fallback, env({ pathname: '/lectio/517/subnav/fravaerelev.aspx?elevid=60123456789&prevurl=x' }))!;
    expect(props.$current_url).toBe('https://www.lectio.dk/lectio/:school/subnav/fravaerelev.aspx');
    expect(props.$pathname).toBe('/lectio/:school/subnav/fravaerelev.aspx');
    expect(JSON.stringify(props)).not.toContain('60123456789');
    expect(JSON.stringify(props)).not.toContain('Anna');
  });

  test('school_id is the numeric path segment only', () => {
    expect(buildParserRunProperties(fallback, env({ pathname: '/lectio/94/forside.aspx' }))!.school_id).toBe('94');
    expect(buildParserRunProperties(fallback, env({ storage: memoryStorage(), pathname: '/lectio/abc/forside.aspx' }))!.school_id).toBeNull();
    expect(buildParserRunProperties(fallback, env({ storage: memoryStorage(), pathname: '/forside.aspx' }))!.school_id).toBeNull();
  });

  test('reason is sanitized to [a-z0-9:_-] and at most 80 chars', () => {
    expect(sanitizeReason('Anna Hansen <b>')).toBe('Anna_Hansen__b_');
    expect(sanitizeReason('x'.repeat(200))).toHaveLength(80);
    expect(sanitizeReason('')).toBeNull();
    const props = buildParserRunProperties({ ...fallback, reason: 'weird reason/with?query=1' }, env())!;
    expect(props.reason).toBe('weird_reason_with_query_1');
  });

  test('layout and check only pass a strict charset', () => {
    expect(sanitizeLayout('fravaer:aarsager')).toBe('fravaer:aarsager');
    expect(sanitizeLayout('Fravær <script>')).toBeNull();
    expect(sanitizeCheck('Fravaer Records')).toBe('fravaer_records');
    expect(sanitizeCheck('x'.repeat(60))).toHaveLength(40);
    expect(sanitizeCheck('___')).toBeNull();
  });
});

describe('gates', () => {
  test('Firefox sends nothing (manifest declares no data collection)', () => {
    const storage = memoryStorage();
    expect(buildParserRunProperties(fallback, env({ userAgent: FIREFOX_UA, storage }))).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  test('unknown pages are dropped; skema is a parsed page now', () => {
    expect(buildParserRunProperties({ ...fallback, page: 'findskema' }, env())).toBeNull();
    expect(buildParserRunProperties({ ...fallback, page: 'modulregnskaber' }, env())).toBeNull();
    expect(PARSED_PAGES.has('skema')).toBe(true);
    expect(buildParserRunProperties({ page: 'skema', outcome: 'fallback', reason: 'skema_bricks_partial' }, env())).not.toBeNull();
  });

  test('no identified student, no event', () => {
    expect(buildParserRunProperties(fallback, env({ distinctId: undefined }))).toBeNull();
  });

  test('each (user, page, outcome, reason) is sent once per day', () => {
    const storage = memoryStorage();
    expect(buildParserRunProperties(fallback, env({ storage }))).not.toBeNull();
    expect(buildParserRunProperties(fallback, env({ storage }))).toBeNull();
    expect(buildParserRunProperties({ ...fallback, outcome: 'contract_ignored' }, env({ storage }))).not.toBeNull();
    expect(buildParserRunProperties(fallback, env({ storage, day: '2026-12-19' }))).not.toBeNull();
    expect(storage.getItem(PARSER_RUN_SENT_STORAGE_KEY)).toContain('2026-12-19');
  });

  test('ok runs are sampled per user-page-day at 0.25', () => {
    const okReport: ParserRunReport = { page: 'lektier', outcome: 'ok', rows: 5 };
    let sent = 0;
    for (let i = 0; i < 400; i++) {
      const distinctId = `lectio:${1000 + i}`;
      const props = buildParserRunProperties(okReport, env({ storage: memoryStorage(), distinctId }));
      const expected = sampleFraction(`2026-12-18:${distinctId}:lektier`) < 0.25;
      expect(props !== null).toBe(expected);
      if (props) {
        sent++;
        expect(props.sample_rate).toBe(0.25);
      }
    }
    expect(sent).toBeGreaterThan(60);
    expect(sent).toBeLessThan(140);
  });
});

describe('reportParserRun', () => {
  test('captures parser_run with the distinct id through the injected sink', () => {
    const calls: Array<[string, string, Record<string, unknown>]> = [];
    reportParserRun(fallback, { env: () => env(), capture: (e, id, p) => void calls.push([e, id, p]) });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(PARSER_RUN_EVENT);
    expect(calls[0][1]).toBe('lectio:60123456789');
    expect(calls[0][2].parser_run_schema).toBe(2);
  });

  test('never throws, even when the environment does', () => {
    expect(() => reportParserRun(fallback, { env: () => { throw new Error('no window'); } })).not.toThrow();
    expect(() => reportParserRun(fallback, { env: () => env(), capture: () => { throw new Error('sink'); } })).not.toThrow();
  });

  test('Firefox: the sink is never called', () => {
    let called = false;
    reportParserRun(fallback, { env: () => env({ userAgent: FIREFOX_UA }), capture: () => { called = true; } });
    expect(called).toBe(false);
  });
});

describe('reason → check/kind', () => {
  test('splitReason', () => {
    expect(splitReason('fravaer_records_partial')).toEqual({ check: 'fravaer_records', kind: 'partial' });
    expect(splitReason('forside_lektier_empty')).toEqual({ check: 'forside_lektier', kind: 'empty' });
    expect(splitReason('fravaer_oversigt_was_nonempty')).toEqual({ check: 'fravaer_oversigt', kind: 'was_nonempty' });
    expect(splitReason('fravaer_sibling_missing')).toEqual({ check: 'fravaer', kind: 'sibling_missing' });
    expect(splitReason('opgaver_fields_missing')).toEqual({ check: 'opgaver_fields', kind: 'missing' });
    expect(splitReason('karakterer_no_columns')).toEqual({ check: 'karakterer_no_columns', kind: null });
    expect(splitReason('exception:TypeError')).toEqual({ check: null, kind: 'exception' });
    expect(splitReason(null)).toEqual({ check: null, kind: null });
  });

  test('classifyHealthFailure: guard vs contract, structured fields win', () => {
    expect(classifyHealthFailure({ reason: 'opgaver_was_nonempty' })).toMatchObject({ source: 'guard', kind: 'was_nonempty' });
    expect(classifyHealthFailure({ reason: 'opgaver_partial' })).toMatchObject({ source: 'contract', check: 'opgaver', nativeRows: null });
    expect(classifyHealthFailure({ reason: 'x_partial', check: 'fravaer_records', kind: 'empty', nativeRows: 12 }))
      .toMatchObject({ check: 'fravaer_records', kind: 'empty', nativeRows: 12 });
    expect(classifyHealthFailure({ reason: 'x_partial', kind: 'bogus', nativeRows: 'many' }))
      .toMatchObject({ kind: 'partial', nativeRows: null });
  });
});
