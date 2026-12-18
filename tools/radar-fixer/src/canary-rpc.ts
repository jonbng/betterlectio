// Narrow canary read path (C5): one read-only RPC instead of the
// service-role key.
//
// Contract (proposed migration, owner-applied; see README "Supabase read path"):
//
//   public.radar_fixer_read(p_page text, p_alert_id bigint default null)
//     returns jsonb, STABLE, SECURITY DEFINER, execute granted only to the
//     dedicated NOLOGIN role `radar_fixer` (never anon/authenticated/public).
//   {
//     "alert": {"id", "run_id", "pages"} | null,       -- only when p_alert_id is set
//     "page_row": {<lectio_canary_pages columns>} | null, -- the alert's row for p_page,
//                                                       -- else the newest changed/degraded/broken row
//     "baseline_lectio_version": text | null,           -- newest row whose skeleton_hash = page_row.baseline_hash
//     "skeletons": [{"hash", "skeleton"}]               -- only page_row.baseline_hash and page_row.skeleton_hash
//   }
//
// It is called with a GET (PostgREST allows GET for STABLE functions), so the
// fixer stays GET-only. The caller authenticates with a JWT whose role is
// `radar_fixer` (RADAR_SUPABASE_READ_TOKEN) plus the project's publishable
// key as `apikey`. A leaked token can read anonymized radar structure and
// nothing else.
//
// RpcCanaryReader answers loadCanaryInput()'s table reads from that single
// response, so both read paths share one input builder (inputs.ts).
import { CanaryReader } from './inputs';
import { getPage } from './pages';

export const RADAR_READ_RPC = 'radar_fixer_read';
export type SupabaseReadMode = 'rpc' | 'service_role';

const HASH_RE = /^[0-9a-f]{32}$/;
const MAX_RESPONSE_CHARS = 2_000_000;

export interface RadarFixerReadResult {
  alert: { id: number; run_id: number | null; pages: string[] } | null;
  page_row: Record<string, unknown> | null;
  baseline_lectio_version: string | null;
  skeletons: Array<{ hash: string; skeleton: unknown }>;
}

export function parseReadMode(raw: string | undefined): SupabaseReadMode {
  const v = (raw ?? '').trim() || 'rpc';
  if (v !== 'rpc' && v !== 'service_role') throw new Error('RADAR_SUPABASE_READ_MODE must be rpc or service_role');
  return v;
}

/** Validate the RPC response shape (closed checks; unknown fields are ignored, never used). */
export function validateReadResult(raw: unknown, page: string, alertId: number | null): RadarFixerReadResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('radar_fixer_read: unexpected response');
  const r = raw as Record<string, unknown>;
  let alert: RadarFixerReadResult['alert'] = null;
  if (r.alert != null) {
    const a = r.alert as Record<string, unknown>;
    if (typeof a !== 'object' || !Number.isSafeInteger(a.id) || (a.run_id != null && !Number.isSafeInteger(a.run_id)) || !Array.isArray(a.pages) || !a.pages.every((p) => typeof p === 'string')) {
      throw new Error('radar_fixer_read: malformed alert');
    }
    if (alertId == null || a.id !== alertId) throw new Error('radar_fixer_read: alert does not match the request');
    alert = { id: a.id as number, run_id: (a.run_id as number | null) ?? null, pages: a.pages as string[] };
  }
  let pageRow: Record<string, unknown> | null = null;
  if (r.page_row != null) {
    if (typeof r.page_row !== 'object' || Array.isArray(r.page_row)) throw new Error('radar_fixer_read: malformed page_row');
    pageRow = r.page_row as Record<string, unknown>;
    if (pageRow.page !== page) throw new Error('radar_fixer_read: page_row is for another page');
  }
  const baseline = r.baseline_lectio_version;
  if (baseline != null && (typeof baseline !== 'string' || baseline.length > 40)) throw new Error('radar_fixer_read: malformed baseline_lectio_version');
  const skeletons = r.skeletons ?? [];
  if (!Array.isArray(skeletons) || skeletons.length > 2) throw new Error('radar_fixer_read: malformed skeletons');
  for (const s of skeletons) {
    if (!s || typeof s !== 'object' || !HASH_RE.test(String((s as { hash?: unknown }).hash))) throw new Error('radar_fixer_read: malformed skeleton');
  }
  return { alert, page_row: pageRow, baseline_lectio_version: (baseline as string | null) ?? null, skeletons: skeletons as RadarFixerReadResult['skeletons'] };
}

export class RpcCanaryReader extends CanaryReader {
  private readonly rpcUrl: URL;
  private result: Promise<RadarFixerReadResult> | null = null;

  constructor(
    supabaseUrl: string,
    private readonly creds: { apiKey: string; token: string },
    private readonly page: string,
    private readonly alertId: number | null,
    private readonly rpcFetch: typeof fetch = fetch,
  ) {
    super(supabaseUrl, creds.token, rpcFetch);
    getPage(page);
    if (!creds.apiKey || !creds.token) throw new Error('rpc read mode needs RADAR_SUPABASE_ANON_KEY and RADAR_SUPABASE_READ_TOKEN');
    if (alertId != null && (!Number.isSafeInteger(alertId) || alertId <= 0)) throw new Error('alert id must be a positive integer');
    const url = new URL(`/rest/v1/rpc/${RADAR_READ_RPC}`, new URL(supabaseUrl));
    url.searchParams.set('p_page', page);
    if (alertId != null) url.searchParams.set('p_alert_id', String(alertId));
    this.rpcUrl = url;
  }

  private load(): Promise<RadarFixerReadResult> {
    this.result ??= (async () => {
      const res = await this.rpcFetch(this.rpcUrl.href, {
        method: 'GET',
        headers: { apikey: this.creds.apiKey, Authorization: `Bearer ${this.creds.token}`, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`${RADAR_READ_RPC} failed: HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_RESPONSE_CHARS) throw new Error(`${RADAR_READ_RPC}: response too large`);
      return validateReadResult(JSON.parse(text), this.page, this.alertId);
    })();
    return this.result;
  }

  /** Serve loadCanaryInput()'s reads from the single RPC response. */
  override async select<T>(table: string, query: string): Promise<T[]> {
    const q = new URLSearchParams(query);
    const data = await this.load();
    if (table === 'lectio_radar_alerts') {
      if (q.get('id') !== `eq.${this.alertId}`) throw new Error('rpc reader: unexpected alert query');
      return (data.alert ? [data.alert] : []) as T[];
    }
    if (q.get('page') !== `eq.${this.page}`) throw new Error('rpc reader: query for another page');
    if (table === 'lectio_canary_pages') {
      const byHash = q.get('skeleton_hash');
      if (byHash?.startsWith('eq.')) {
        // Baseline Lectio version lookup.
        const row = data.page_row;
        return (row && byHash === `eq.${row.baseline_hash}` ? [{ lectio_version: data.baseline_lectio_version }] : []) as T[];
      }
      return (data.page_row ? [data.page_row] : []) as T[];
    }
    if (table === 'lectio_canary_skeletons') {
      const m = /^in\.\(([0-9a-f,]+)\)$/.exec(q.get('hash') ?? '');
      if (!m) throw new Error('rpc reader: unexpected skeleton query');
      const wanted = new Set(m[1].split(','));
      return data.skeletons.filter((s) => wanted.has(s.hash)) as T[];
    }
    throw new Error(`table not allowed: ${table}`);
  }
}
