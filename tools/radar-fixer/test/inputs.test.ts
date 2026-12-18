import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CanaryReader, installEgressGuard, loadCanaryInput, loadFixtureInput } from '../src/inputs';
import { LeakError } from '../src/leak-check';
import { lineDiff, minimizeFixtureHtml, renderSkeleton } from '../src/render';
import { CTX, skeleton } from './helpers';

const H1 = 'a'.repeat(32);
const H2 = 'b'.repeat(32);

function fakeSupabase(over: { newSkeleton?: unknown } = {}) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    const u = new URL(url);
    let body: unknown = [];
    if (u.pathname.endsWith('/lectio_radar_alerts')) body = [{ id: 7, run_id: 3, pages: ['fravaer'] }];
    else if (u.pathname.endsWith('/lectio_canary_pages') && u.searchParams.get('run_id')) {
      body = [{
        id: 30, run_id: 3, page: 'fravaer', status: 'broken', skeleton_hash: H2, baseline_hash: H1,
        counts: { fravaer_rows: '6-20' }, anchors: { absence_table: 'headers' },
        failures: [{ code: 'emptied:fravaer_rows', severity: 'warn' }],
        diff: null, lectio_version: '24.092', truncated: false, created_at: '2026-12-12T05:15:00Z',
      }];
    } else if (u.pathname.endsWith('/lectio_canary_pages')) body = [{ lectio_version: '24.031' }];
    else if (u.pathname.endsWith('/lectio_canary_skeletons')) {
      body = [{ hash: H1, skeleton: skeleton('opgjort') }, { hash: H2, skeleton: over.newSkeleton ?? skeleton('procent') }];
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { reader: new CanaryReader('https://proj.supabase.co', 'service-key', fetchImpl), calls };
}

describe('canary input', () => {
  test('reads only allowlisted tables with GET and renders both skeletons', async () => {
    const { reader, calls } = fakeSupabase();
    const input = await loadCanaryInput({ reader, page: 'fravaer', alertId: 7, ctx: CTX });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname.split('/').pop())).toEqual([
      'lectio_radar_alerts', 'lectio_canary_pages', 'lectio_canary_skeletons', 'lectio_canary_pages',
    ]);
    expect(input.oldStructure.text).toContain('h="opgjort"');
    expect(input.newStructure.text).toContain('h="procent"');
    expect(input.structureDiff.text).toContain('+');
    expect(input.findings?.failures?.[0].code).toBe('emptied:fravaer_rows');
    expect(input.findings?.baseline_lectio_version).toBe('24.031');
  });

  test('a skeleton that fails the closed-world check aborts the run', async () => {
    const bad = skeleton('procent');
    (bad.root.k[0] as { i: string }).i = 'elev_4412345';
    const { reader } = fakeSupabase({ newSkeleton: bad });
    await expect(loadCanaryInput({ reader, page: 'fravaer', alertId: 7, ctx: CTX })).rejects.toBeInstanceOf(LeakError);
  });

  test('rejects unknown tables, unknown pages and non-https URLs', async () => {
    const { reader } = fakeSupabase();
    await expect(reader.select('students', 'select=*')).rejects.toThrow('table not allowed');
    await expect(loadCanaryInput({ reader, page: 'logout', ctx: CTX })).rejects.toThrow('unknown page');
    expect(() => new CanaryReader('http://proj.supabase.co', 'k')).toThrow('https');
  });
});

describe('fixture input', () => {
  test('requires manifest membership and stays inside the corpus', () => {
    const dir = mkdtempSync(join(tmpdir(), 'radar-corpus-'));
    try {
      mkdirSync(join(dir, 'fixtures/fravaer-overview'), { recursive: true });
      mkdirSync(join(dir, 'goldens/fravaer-overview'), { recursive: true });
      const row = (n: number) => `<tr><td><a href="/lectio/999/x.aspx?id=8172635${n}">Mopak</a></td><td>12,5%</td></tr>`;
      const page = (extra: string) => `<html><head><script src="/lectio/999/x.js"></script><style>td{}</style></head><body><table class="lf-grid"><tr><th>Opgjort</th>${extra}</tr>${[1, 2, 3, 4, 5, 6].map(row).join('')}</table></body></html>`;
      writeFileSync(join(dir, 'fixtures/fravaer-overview/old.html'), page(''));
      writeFileSync(join(dir, 'fixtures/fravaer-overview/new.html'), page('<th>Procent</th>'));
      writeFileSync(join(dir, 'fixtures/fravaer-overview/unlisted.html'), page(''));
      writeFileSync(join(dir, 'goldens/fravaer-overview/old.json'), JSON.stringify({ model: { holds: [] } }));
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        entries: [
          { page: 'fravaer-overview', fixture: 'fixtures/fravaer-overview/old.html', golden: 'goldens/fravaer-overview/old.json', lectioVersion: '24.031', variant: 'real', kind: 'real' },
          { page: 'fravaer-overview', fixture: 'fixtures/fravaer-overview/new.html', golden: 'goldens/fravaer-overview/new.json', lectioVersion: '24.092', variant: 'real', kind: 'real' },
        ],
      }));
      const input = loadFixtureInput({ corpusDir: dir, page: 'fravaer', oldFixture: 'fixtures/fravaer-overview/old.html', newFixture: 'fixtures/fravaer-overview/new.html', ctx: CTX });
      expect(input.newStructure.text).toContain('Procent');
      expect(input.newStructure.text).not.toContain('<script');
      expect(input.newStructure.text).not.toContain('<style');
      expect(input.newStructure.text).toContain('collapsed');
      expect(input.goldens).toHaveLength(1);
      expect(() => loadFixtureInput({ corpusDir: dir, page: 'fravaer', oldFixture: 'fixtures/fravaer-overview/unlisted.html', newFixture: 'fixtures/fravaer-overview/new.html', ctx: CTX })).toThrow('not in the corpus manifest');
      expect(() => loadFixtureInput({ corpusDir: dir, page: 'fravaer', oldFixture: '../../etc/passwd', newFixture: 'fixtures/fravaer-overview/new.html', ctx: CTX })).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('egress guard', () => {
  test('blocks lectio.dk and any host not on the allowlist', async () => {
    const target = { fetch: (async () => new Response('ok')) as unknown as typeof fetch };
    installEgressGuard(['api.anthropic.com', 'proj.supabase.co'], target);
    await expect(target.fetch('https://www.lectio.dk/lectio/94/forside.aspx')).rejects.toThrow('never contacts lectio.dk');
    await expect(target.fetch('https://evil.example.com/')).rejects.toThrow('not allowed');
    await expect(target.fetch('http://api.anthropic.com/v1/messages')).rejects.toThrow('not allowed');
    expect(await (await target.fetch('https://api.anthropic.com/v1/messages')).text()).toBe('ok');
  });
});

describe('rendering', () => {
  test('skeleton lines carry tag, id, classes, attrs, header and bucket', () => {
    const { text } = renderSkeleton(skeleton().root);
    expect(text).toContain('table#s_m_Content_Content_SFTabStudentAbsenceDataTable.ls-table-layout#.lf-grid');
    expect(text).toContain('th [colspan=#] h="opgjort"');
    expect(text).toContain('tr ×6-20');
  });

  test('line diff shows only changed lines with context', () => {
    const d = lineDiff('a\nb\nc\nd', 'a\nb\nX\nd');
    expect(d.text).toContain('- c');
    expect(d.text).toContain('+ X');
    expect(d.text).not.toContain('  a');
  });

  test('minimizer drops scripts and collapses long identical runs', () => {
    const html = `<html><body><ul>${'<li class="x"><a>y</a></li>'.repeat(10)}</ul><script>alert(1)</script></body></html>`;
    const { text } = minimizeFixtureHtml(html);
    expect(text.match(/<li/g)?.length).toBe(3);
    expect(text).not.toContain('alert');
  });

  test('minimizer output does not depend on CRLF vs LF line endings', () => {
    const lf = '<html><body>\n<table>\n  <tr><td>Hold</td></tr>\n\n\n\n<tr><td>2v HI</td></tr>\n</table>\n</body></html>';
    const crlf = lf.replace(/\n/g, '\r\n');
    const a = minimizeFixtureHtml(lf).text;
    const b = minimizeFixtureHtml(crlf).text;
    expect(b).not.toContain('\r');
    expect(b).toBe(a);
  });
});
