import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  assertRequestSafe,
  checkDiff,
  checkFindings,
  checkFixtureHtml,
  checkGolden,
  checkSkeleton,
  checkSource,
  LeakError,
  parseDenylist,
  sanitizeTestOutput,
  secretValuesFromEnv,
} from '../src/leak-check';
import { CTX, skeleton } from './helpers';

function leakRule(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof LeakError) return err.rule;
    throw err;
  }
}

const cleanDiff = () => ({
  significance: 'major',
  ids: { added: ['s_m_Content_Content_new_pa'], removed: [] },
  classes: { added: ['ls-table-layout#'], removed: ['old-class'] },
  tables: {
    added: ['#s_m_Content_Content_ctl#_pa>table[0]'],
    removed: [],
    changed: [{ key: 's_m_Content_Content_GV', headers_added: ['procent'], headers_removed: ['#text'], cols_before: 4, cols_after: 5 }],
  },
  paths: { added_count: 2, removed_count: 0, added: ['#s_m_Content_Content_GV>tr>th', '…>div.lf-island>h2'], removed: [] },
});

describe('canary skeleton (closed world)', () => {
  test('a well-formed skeleton passes', () => {
    expect(() => checkSkeleton(skeleton())).not.toThrow();
  });

  test('an id with a digit run (student/activity id) fails', () => {
    const s = skeleton();
    (s.root.k[0] as { i: string }).i = 's_m_Content_Content_elev_58123';
    expect(leakRule(() => checkSkeleton(s))).toBe('token_shape');
  });

  test('free text in a header fails (only Lectio vocabulary or shape tokens)', () => {
    expect(leakRule(() => checkSkeleton(skeleton('Testperson Hansen')))).toBe('header_not_vocabulary');
  });

  test('unknown keys and attributes fail closed', () => {
    const s = skeleton() as Record<string, unknown>;
    (s.root as Record<string, unknown>).text = 'hello';
    expect(leakRule(() => checkSkeleton(s))).toBe('unknown_key');
    const s2 = skeleton();
    (s2.root.k[0] as Record<string, unknown>).a = { title: 'Lærer' };
    expect(leakRule(() => checkSkeleton(s2))).toBe('attr_not_allowed');
  });

  test('a non-bucket multiplicity (exact count) fails', () => {
    const s = skeleton();
    (s.root.k[0].k![0].k![1] as { n: string }).n = '17';
    expect(leakRule(() => checkSkeleton(s))).toBe('bucket_shape');
  });

  test('error messages never include the offending value', () => {
    try {
      checkSkeleton(skeleton('Testperson Hansen'));
      throw new Error('expected a leak error');
    } catch (err) {
      expect(String((err as Error).message).toLowerCase()).not.toContain('testperson');
    }
  });
});

describe('canary diff and findings (closed world)', () => {
  test('a well-formed diff passes, including h1-h6 tags in paths', () => {
    expect(() => checkDiff(cleanDiff())).not.toThrow();
    const d = cleanDiff();
    d.paths.added.push('#x>h2.title');
    expect(() => checkDiff(d)).not.toThrow();
  });

  test('digits in a diff path or token fail', () => {
    const d = cleanDiff();
    d.paths.added.push('#s_m_Content>tr>td.elev58123');
    expect(leakRule(() => checkDiff(d))).toBe('path_digits');
    const d2 = cleanDiff();
    d2.ids.added.push('ctl00_12345');
    expect(leakRule(() => checkDiff(d2))).toBe('token_shape');
  });

  test('findings: codes, buckets and anchor routes only', () => {
    const ok = {
      status: 'broken',
      lectio_version: '24.092',
      baseline_lectio_version: '24.031',
      counts: { forside_lektier_rows: '6-20' },
      anchors: { aktuel_island: 'missing' },
      failures: [{ code: 'anchor_missing:aktuel_island', severity: 'warn' }],
      truncated: false,
    };
    expect(() => checkFindings(ok)).not.toThrow();
    expect(leakRule(() => checkFindings({ ...ok, counts: { rows: '13' } }))).toBe('bucket_shape');
    expect(leakRule(() => checkFindings({ ...ok, failures: [{ code: 'Testperson Hansen', severity: 'warn' }] }))).toBe('code_shape');
    expect(leakRule(() => checkFindings({ ...ok, lectio_version: 'v24 build 7' }))).toBe('version_shape');
  });
});

describe('fixture, golden and source scans', () => {
  const clean = '<div class="lf-island"><a href="/lectio/999/SkemaNy.aspx?elevid=81726354">Mopak Tirelu</a><span>12/12-2026 08:15</span></div>';

  test('a clean anonymized fixture passes', () => {
    expect(() => checkFixtureHtml(clean, CTX, 'fixture')).not.toThrow();
  });

  test.each([
    ['cpr_number', '<td>010203-1234</td>'],
    ['email', '<td>someone@school.dk</td>'],
    ['phone_dk', '<td>Tlf. 12 34 56 78</td>'],
    ['real_school_id', '<a href="/lectio/94/forside.aspx">x</a>'],
    ['aspnet_state', '<input type="hidden" name="__VIEWSTATE" value="dDwtMTIzNDU2Nzg5MDs7Pg==" />'],
    ['data_uri', '<img src="data:image/png;base64,iVBORw0KGgo=" />'],
    ['inline_script', '<script>var elevid = 1;</script>'],
    ['cookie_header', 'autologinkeyV2=abc'],
    ['denylist', '<td>TESTPERSON HANSEN</td>'],
  ])('fixture rule %s', (rule, html) => {
    expect(leakRule(() => checkFixtureHtml(`<div>${html}</div>`, CTX, 'fixture'))).toBe(rule);
  });

  test('goldens are scanned for personal data too', () => {
    expect(() => checkGolden('{"holds":[{"hold":"Mopak 1x"}]}', CTX, 'golden')).not.toThrow();
    expect(leakRule(() => checkGolden('{"teacher":"testperson hansen"}', CTX, 'golden'))).toBe('denylist');
  });

  test('source may mention project addresses but not personal e-mails or secrets', () => {
    expect(() => checkSource('// contact: support@betterlectio.dk\nconst x = 1;', CTX, 'src')).not.toThrow();
    expect(leakRule(() => checkSource('// by someone@gmail.com', CTX, 'src'))).toBe('email');
    expect(leakRule(() => checkSource('const k = "sk-ant-abcdefghijklmnop";', CTX, 'src'))).toBe('anthropic_key');
  });

  // Opportunistic: run against the real anonymized corpus when it is vendored.
  const corpusDir = process.env.RADAR_CORPUS_DIR ?? join(import.meta.dir, '../../../test-corpus');
  const manifestPath = join(corpusDir, 'manifest.json');
  test.skipIf(!existsSync(manifestPath))('every vendored corpus fixture and golden passes the scan', () => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { entries: Array<{ fixture: string; golden: string }> };
    const ctx = { denylist: [], secrets: [] };
    for (const e of manifest.entries) {
      expect(() => checkFixtureHtml(readFileSync(join(corpusDir, e.fixture), 'utf8'), ctx, e.fixture)).not.toThrow();
      expect(() => checkGolden(readFileSync(join(corpusDir, e.golden), 'utf8'), ctx, e.golden)).not.toThrow();
    }
  });
});

describe('request gate and helpers', () => {
  test('blocks credentials, env secret values and denylisted names anywhere in the request', () => {
    const base = JSON.stringify({ system: 'You are the fixer', messages: [{ role: 'user', content: 'diff' }] });
    expect(() => assertRequestSafe(base, CTX)).not.toThrow();
    expect(leakRule(() => assertRequestSafe(base + 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.abcdefghijk', CTX))).toBe('jwt');
    expect(leakRule(() => assertRequestSafe(base + 'ghp_abcdefghijklmnopqrstuvwxyz0123', CTX))).toBe('github_token');
    expect(leakRule(() => assertRequestSafe(base + 'sk-ant-test-secret-value-123456', CTX))).toBe('anthropic_key');
    expect(leakRule(() => assertRequestSafe(base + 'Example Gymnasium', CTX))).toBe('denylist');
    expect(leakRule(() => assertRequestSafe(base + 'my-own-literal-secret', { denylist: [], secrets: ['my-own-literal-secret'] }))).toBe('secret_value');
  });

  test('test output with personal data is withheld, clean output passes through', () => {
    expect(sanitizeTestOutput('3 pass\n0 fail', CTX)).toBe('3 pass\n0 fail');
    expect(sanitizeTestOutput('Expected: "someone@school.dk"', CTX)).toBeNull();
    expect(sanitizeTestOutput('Received: "Testperson Hansen"', CTX)).toBeNull();
  });

  test('denylist parsing normalizes and drops short terms', () => {
    expect(parseDenylist('Testperson Hansen\nSorø Akademi, ab ;  ')).toEqual(['testperson hansen', 'sorø akademi']);
    expect(parseDenylist(undefined)).toEqual([]);
  });

  test('secret values are collected from the environment', () => {
    expect(secretValuesFromEnv({ ANTHROPIC_API_KEY: 'sk-ant-xxxxxxxxxx', GH_TOKEN: 'short', OTHER: 'ignored-value' })).toEqual(['sk-ant-xxxxxxxxxx']);
  });
});
