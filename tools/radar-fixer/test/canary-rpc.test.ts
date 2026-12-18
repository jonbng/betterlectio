// C5: the canary input can be read through one narrow, read-only RPC instead
// of the service-role key. Both paths must build the identical FixInput.
import { describe, expect, test } from 'bun:test';
import { parseInputFile } from '../src/cli';
import { parseReadMode, RADAR_READ_RPC, RpcCanaryReader, validateReadResult } from '../src/canary-rpc';
import { CanaryReader, loadCanaryInput } from '../src/inputs';
import { CTX, skeleton } from './helpers';

const OLD = 'a'.repeat(32);
const NEW = 'b'.repeat(32);
const ROW = {
  id: 41, run_id: 9, page: 'fravaer', status: 'changed', skeleton_hash: NEW, baseline_hash: OLD,
  counts: null, anchors: null, failures: null, diff: null, lectio_version: '24.120', truncated: false, created_at: '2026-12-18T05:15:00Z',
};
const ALERT = { id: 12, run_id: 9, pages: ['fravaer', 'karakterer'] };
const SKELETONS = [{ hash: OLD, skeleton: skeleton('opgjort') }, { hash: NEW, skeleton: skeleton('procent') }];

/** A fake PostgREST over the three radar tables (what the service-role reader sees). */
function fakeTables(): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url.pathname + url.search);
    const q = url.searchParams;
    let body: unknown[] = [];
    if (url.pathname.endsWith('/lectio_radar_alerts')) body = q.get('id') === 'eq.12' ? [ALERT] : [];
    else if (url.pathname.endsWith('/lectio_canary_pages')) {
      body = q.get('skeleton_hash') === `eq.${OLD}` ? [{ lectio_version: '24.092' }] : [ROW];
    } else if (url.pathname.endsWith('/lectio_canary_skeletons')) body = SKELETONS;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { fetch: f, urls };
}

/** A fake RPC endpoint returning the proposed radar_fixer_read shape. */
function fakeRpc(result: unknown = { alert: ALERT, page_row: ROW, baseline_lectio_version: '24.092', skeletons: SKELETONS }) {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init });
    return new Response(JSON.stringify(result), { status: 200 });
  }) as typeof fetch;
  return { fetch: f, calls };
}

const URL_ = 'https://project.supabase.co';
const CREDS = { apiKey: 'sb_publishable_test_key', token: 'eyJ.radar_fixer.role_token' };

describe('narrow RPC read path', () => {
  test('builds exactly the same input as the service-role table reads', async () => {
    const tables = fakeTables();
    const viaTables = await loadCanaryInput({ reader: new CanaryReader(URL_, 'service-key', tables.fetch), page: 'fravaer', alertId: 12, ctx: CTX });
    const rpc = fakeRpc();
    const viaRpc = await loadCanaryInput({ reader: new RpcCanaryReader(URL_, CREDS, 'fravaer', 12, rpc.fetch), page: 'fravaer', alertId: 12, ctx: CTX });
    expect(viaRpc).toEqual(viaTables);
    expect(viaRpc.findings?.baseline_lectio_version).toBe('24.092');
    expect(viaRpc.structureDiff.text).toContain('procent');
    expect(tables.urls.length).toBeGreaterThan(1);
  });

  test('one GET to the RPC, with the publishable key and the role token, never the service key', async () => {
    const rpc = fakeRpc();
    await loadCanaryInput({ reader: new RpcCanaryReader(URL_, CREDS, 'fravaer', 12, rpc.fetch), page: 'fravaer', alertId: 12, ctx: CTX });
    expect(rpc.calls).toHaveLength(1);
    const { url, init } = rpc.calls[0];
    expect(url.pathname).toBe(`/rest/v1/rpc/${RADAR_READ_RPC}`);
    expect(url.searchParams.get('p_page')).toBe('fravaer');
    expect(url.searchParams.get('p_alert_id')).toBe('12');
    expect(init?.method).toBe('GET');
    const headers = init?.headers as Record<string, string>;
    expect(headers.apikey).toBe(CREDS.apiKey);
    expect(headers.Authorization).toBe(`Bearer ${CREDS.token}`);
  });

  test('without an alert id the RPC is asked for the latest changed row only', async () => {
    const rpc = fakeRpc({ alert: null, page_row: ROW, baseline_lectio_version: null, skeletons: SKELETONS });
    const input = await loadCanaryInput({ reader: new RpcCanaryReader(URL_, CREDS, 'fravaer', null, rpc.fetch), page: 'fravaer', alertId: null, ctx: CTX });
    expect(rpc.calls[0].url.searchParams.has('p_alert_id')).toBe(false);
    expect(input.provenance[0]).toContain('latest non-ok canary page row');
  });

  test('malformed or mismatched responses are refused', () => {
    expect(() => validateReadResult([], 'fravaer', null)).toThrow();
    expect(() => validateReadResult({ alert: null, page_row: { ...ROW, page: 'karakterer' }, skeletons: [] }, 'fravaer', null)).toThrow(/another page/);
    expect(() => validateReadResult({ alert: ALERT, page_row: ROW, skeletons: [] }, 'fravaer', 13)).toThrow(/does not match/);
    expect(() => validateReadResult({ alert: null, page_row: ROW, skeletons: [{ hash: 'x', skeleton: {} }] }, 'fravaer', null)).toThrow(/skeleton/);
    expect(() => validateReadResult({ alert: null, page_row: ROW, skeletons: [SKELETONS[0], SKELETONS[1], SKELETONS[0]] }, 'fravaer', null)).toThrow(/skeletons/);
  });

  test('an HTTP error or missing credentials fail closed', async () => {
    const failing = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    const reader = new RpcCanaryReader(URL_, CREDS, 'fravaer', null, failing);
    await expect(loadCanaryInput({ reader, page: 'fravaer', alertId: null, ctx: CTX })).rejects.toThrow(/HTTP 401/);
    expect(() => new RpcCanaryReader(URL_, { apiKey: '', token: 'x' }, 'fravaer', null)).toThrow(/RADAR_SUPABASE_ANON_KEY/);
    expect(() => new RpcCanaryReader('http://insecure.example', CREDS, 'fravaer', null)).toThrow(/https/);
    expect(() => new RpcCanaryReader(URL_, CREDS, 'nope', null)).toThrow(/unknown page/);
  });

  test('read mode defaults to rpc; service_role is an explicit opt-in', () => {
    expect(parseReadMode(undefined)).toBe('rpc');
    expect(parseReadMode('')).toBe('rpc');
    expect(parseReadMode('service_role')).toBe('service_role');
    expect(() => parseReadMode('admin')).toThrow();
  });
});

describe('staged input file (input step → draft step)', () => {
  test('round-trips and is bound to the page', async () => {
    const input = await loadCanaryInput({ reader: new RpcCanaryReader(URL_, CREDS, 'fravaer', 12, fakeRpc().fetch), page: 'fravaer', alertId: 12, ctx: CTX });
    expect(parseInputFile(JSON.stringify(input), 'fravaer')).toEqual(input);
    expect(() => parseInputFile(JSON.stringify(input), 'karakterer')).toThrow(/another page/);
    expect(() => parseInputFile(JSON.stringify({ ...input, oldStructure: null }), 'fravaer')).toThrow(/malformed/);
  });
});
