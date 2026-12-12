// Step 1: obtain the anonymized inputs for one page.
//
// Two sources, both already anonymized at capture time:
//  - canary: lectio_canary_pages / lectio_canary_skeletons (structure only,
//    no text except Lectio header vocabulary), read with GET-only PostgREST
//    calls to three allowlisted tables;
//  - fixture: two anonymized lectio-corpus fixtures (old layout vs new layout)
//    that are listed in the corpus manifest (i.e. passed build-corpus's
//    source-based leak check).
// Everything is re-validated by leak-check.ts before it is used.
import { existsSync, readFileSync } from 'fs';
import { join, normalize, relative, resolve, isAbsolute } from 'path';
import {
  checkDiff,
  checkFindings,
  checkFixtureHtml,
  checkGolden,
  checkSkeleton,
  type CanaryFindings,
  type LeakContext,
} from './leak-check';
import { getPage } from './pages';
import { lineDiff, minimizeFixtureHtml, renderSkeleton, type SkeletonNodeLike } from './render';

export interface StructureBlock {
  label: string;
  text: string;
  truncated: boolean;
}

export interface GoldenBlock {
  fixture: string;
  lectioVersion: string;
  json: string;
}

export interface FixInput {
  page: string;
  source: 'canary' | 'fixture';
  /** Provenance for the PR body (no personal data: ids/hashes/paths only). */
  provenance: string[];
  oldStructure: StructureBlock;
  newStructure: StructureBlock;
  structureDiff: StructureBlock;
  /** Canary findings (anchors/failures/count buckets), canary mode only. */
  findings: CanaryFindings | null;
  goldens: GoldenBlock[];
  notes: string[];
}

// ── Egress guard ───────────────────────────────────────────────────────────

/**
 * Wrap globalThis.fetch so this process can only talk to the given hosts
 * (Anthropic API, the project's Supabase). lectio.dk is refused outright.
 */
export function installEgressGuard(allowedHosts: string[], target: { fetch: typeof fetch } = globalThis): void {
  const allowed = new Set(allowedHosts.map((h) => h.toLowerCase()));
  const original = target.fetch.bind(target);
  const guarded = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const host = url.hostname.toLowerCase();
    if (host === 'lectio.dk' || host.endsWith('.lectio.dk')) {
      return Promise.reject(new Error('egress guard: radar-fixer never contacts lectio.dk'));
    }
    if (url.protocol !== 'https:' || !allowed.has(host)) {
      return Promise.reject(new Error(`egress guard: host not allowed (${host})`));
    }
    return original(input as RequestInfo, init);
  }) as typeof fetch;
  target.fetch = guarded;
}

// ── Canary source ──────────────────────────────────────────────────────────

const CANARY_TABLES = new Set(['lectio_radar_alerts', 'lectio_canary_pages', 'lectio_canary_skeletons']);
const HASH_RE = /^[0-9a-f]{32}$/;

export class CanaryReader {
  private readonly base: URL;

  constructor(
    supabaseUrl: string,
    private readonly serviceKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const url = new URL(supabaseUrl);
    if (url.protocol !== 'https:') throw new Error('SUPABASE_URL must be https');
    this.base = url;
  }

  /** GET-only, allowlisted-table PostgREST read. */
  async select<T>(table: string, query: string): Promise<T[]> {
    if (!CANARY_TABLES.has(table)) throw new Error(`table not allowed: ${table}`);
    const url = new URL(`/rest/v1/${table}?${query}`, this.base);
    const res = await this.fetchImpl(url.href, {
      method: 'GET',
      headers: { apikey: this.serviceKey, Authorization: `Bearer ${this.serviceKey}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`canary read ${table} failed: HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) throw new Error(`canary read ${table}: unexpected body`);
    return body as T[];
  }
}

interface PageRow {
  id: number;
  run_id: number;
  page: string;
  status: string;
  skeleton_hash: string | null;
  baseline_hash: string | null;
  counts: Record<string, string> | null;
  anchors: Record<string, string> | null;
  failures: Array<{ code: string; severity: string }> | null;
  diff: unknown;
  lectio_version: string | null;
  truncated: boolean;
  created_at: string;
}

const PAGE_COLUMNS = 'id,run_id,page,status,skeleton_hash,baseline_hash,counts,anchors,failures,diff,lectio_version,truncated,created_at';

export async function loadCanaryInput(opts: {
  reader: CanaryReader;
  page: string;
  alertId?: number | null;
  ctx: LeakContext;
  corpusDir?: string | null;
}): Promise<FixInput> {
  const { reader, page, ctx } = opts;
  getPage(page); // validates the key before it is interpolated anywhere
  let row: PageRow | undefined;
  const provenance: string[] = [];

  if (opts.alertId != null) {
    if (!Number.isSafeInteger(opts.alertId) || opts.alertId <= 0) throw new Error('alert id must be a positive integer');
    const alerts = await reader.select<{ id: number; run_id: number | null; pages: string[] }>(
      'lectio_radar_alerts',
      `id=eq.${opts.alertId}&select=id,run_id,pages`,
    );
    const alert = alerts[0];
    if (!alert) throw new Error(`alert ${opts.alertId} not found`);
    if (alert.run_id == null) throw new Error(`alert ${opts.alertId} has no canary run`);
    if (!alert.pages.includes(page)) throw new Error(`alert ${opts.alertId} does not concern page "${page}"`);
    provenance.push(`radar alert #${alert.id}`, `canary run #${alert.run_id}`);
    [row] = await reader.select<PageRow>(
      'lectio_canary_pages',
      `run_id=eq.${Number(alert.run_id)}&page=eq.${page}&select=${PAGE_COLUMNS}&limit=1`,
    );
  } else {
    [row] = await reader.select<PageRow>(
      'lectio_canary_pages',
      `page=eq.${page}&status=in.(changed,degraded,broken)&skeleton_hash=not.is.null&baseline_hash=not.is.null&select=${PAGE_COLUMNS}&order=id.desc&limit=1`,
    );
    if (row) provenance.push(`latest non-ok canary page row (run #${row.run_id})`);
  }
  if (!row) throw new Error(`no canary row with a changed structure for page "${page}"`);
  if (!row.skeleton_hash || !HASH_RE.test(row.skeleton_hash)) throw new Error('canary row has no skeleton');
  if (!row.baseline_hash || !HASH_RE.test(row.baseline_hash)) {
    throw new Error('canary row has no baseline skeleton to compare against');
  }

  const skeletons = await reader.select<{ hash: string; skeleton: unknown }>(
    'lectio_canary_skeletons',
    `page=eq.${page}&hash=in.(${row.baseline_hash},${row.skeleton_hash})&select=hash,skeleton`,
  );
  const before = skeletons.find((s) => s.hash === row!.baseline_hash)?.skeleton;
  const after = skeletons.find((s) => s.hash === row!.skeleton_hash)?.skeleton;
  if (!before || !after) throw new Error('baseline or current skeleton missing (pruned?)');

  // Closed-world leak checks: anything unexpected aborts here.
  checkSkeleton(before, 'old_skeleton');
  checkSkeleton(after, 'new_skeleton');
  if (row.diff != null) checkDiff(row.diff, 'canary_diff');

  let baselineVersion: string | null = null;
  const prev = await reader.select<{ lectio_version: string | null }>(
    'lectio_canary_pages',
    `page=eq.${page}&skeleton_hash=eq.${row.baseline_hash}&select=lectio_version&order=id.desc&limit=1`,
  );
  baselineVersion = prev[0]?.lectio_version ?? null;

  const findings: CanaryFindings = {
    status: row.status,
    lectio_version: row.lectio_version,
    baseline_lectio_version: baselineVersion,
    counts: row.counts,
    anchors: row.anchors,
    failures: row.failures,
    truncated: Boolean(row.truncated),
  };
  checkFindings(findings);
  provenance.push(`skeleton ${row.baseline_hash.slice(0, 8)} → ${row.skeleton_hash.slice(0, 8)}`);

  const oldR = renderSkeleton((before as { root: SkeletonNodeLike }).root);
  const newR = renderSkeleton((after as { root: SkeletonNodeLike }).root);
  const diffR = lineDiff(oldR.text, newR.text);
  const notes = [
    'Canary skeletons contain structure only (tags, digit-free ids/classes, Lectio header vocabulary, count buckets). They contain no cell text, tooltips or dates, so formats inside text cannot be inferred from them.',
  ];
  if (findings.truncated || (after as { truncated?: boolean }).truncated) notes.push('The current skeleton hit the canary node cap and is truncated.');

  return {
    page,
    source: 'canary',
    provenance,
    oldStructure: { label: `previous canary skeleton (Lectio ${baselineVersion ?? 'unknown'})`, ...oldR },
    newStructure: { label: `current skeleton (Lectio ${row.lectio_version ?? 'unknown'})`, ...newR },
    structureDiff: {
      label: 'line diff of the rendered skeletons',
      text: diffR.text + (row.diff ? `\n\ncanary structured diff:\n${JSON.stringify(row.diff, null, 1)}` : ''),
      truncated: diffR.truncated,
    },
    findings,
    goldens: opts.corpusDir ? loadGoldens(opts.corpusDir, page, ctx) : [],
    notes,
  };
}

// ── Corpus / fixture source ────────────────────────────────────────────────

interface ManifestEntry {
  page: string;
  fixture: string;
  golden: string;
  lectioVersion: string;
  variant: string;
  kind: string;
}

function readManifest(corpusDir: string): ManifestEntry[] {
  const path = join(corpusDir, 'manifest.json');
  if (!existsSync(path)) throw new Error(`corpus manifest not found at ${path}`);
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { entries?: ManifestEntry[] };
  if (!Array.isArray(manifest.entries)) throw new Error('corpus manifest has no entries');
  return manifest.entries;
}

/** Resolve a corpus-relative path without allowing escapes from the corpus dir. */
function insideCorpus(corpusDir: string, rel: string): string {
  if (isAbsolute(rel)) throw new Error('fixture paths must be corpus-relative');
  const abs = resolve(corpusDir, normalize(rel));
  const back = relative(resolve(corpusDir), abs);
  if (back.startsWith('..') || isAbsolute(back)) throw new Error('fixture path escapes the corpus');
  return abs;
}

const MAX_GOLDEN_CHARS = 12_000;

/** Goldens for the page (newest Lectio version first, at most 2), leak-checked. */
export function loadGoldens(corpusDir: string, page: string, ctx: LeakContext, only?: string[]): GoldenBlock[] {
  const corpusPage = getPage(page).corpusPage;
  if (!corpusPage || !existsSync(join(corpusDir, 'manifest.json'))) return [];
  const entries = readManifest(corpusDir)
    .filter((e) => e.page === corpusPage && (!only || only.includes(e.fixture)))
    .sort((a, b) => b.lectioVersion.localeCompare(a.lectioVersion, undefined, { numeric: true }))
    .slice(0, only ? only.length : 2);
  const out: GoldenBlock[] = [];
  for (const e of entries) {
    const path = insideCorpus(corpusDir, e.golden);
    if (!existsSync(path)) continue;
    const raw = readFileSync(path, 'utf8');
    checkGolden(raw, ctx, `golden:${e.golden}`);
    let json = JSON.stringify(JSON.parse(raw).model ?? JSON.parse(raw), null, 1);
    if (json.length > MAX_GOLDEN_CHARS) {
      json = json.slice(0, MAX_GOLDEN_CHARS) + `\n… [golden truncated, ${json.length - MAX_GOLDEN_CHARS} more characters]`;
    }
    out.push({ fixture: e.fixture, lectioVersion: e.lectioVersion, json });
  }
  return out;
}

export function loadFixtureInput(opts: {
  corpusDir: string;
  page: string;
  oldFixture: string;
  newFixture: string;
  ctx: LeakContext;
}): FixInput {
  const { corpusDir, page, ctx } = opts;
  const corpusPage = getPage(page).corpusPage;
  if (!corpusPage) throw new Error(`page "${page}" has no corpus fixtures`);
  const entries = readManifest(corpusDir);
  const pick = (rel: string) => {
    const entry = entries.find((e) => e.fixture === rel);
    if (!entry) throw new Error(`fixture is not in the corpus manifest (not leak-checked by build-corpus): ${rel}`);
    if (entry.page !== corpusPage) throw new Error(`fixture ${rel} belongs to corpus page ${entry.page}, not ${corpusPage}`);
    const html = readFileSync(insideCorpus(corpusDir, rel), 'utf8');
    checkFixtureHtml(html, ctx, `fixture:${rel}`);
    return { entry, html };
  };
  const oldF = pick(opts.oldFixture);
  const newF = pick(opts.newFixture);
  const oldR = minimizeFixtureHtml(oldF.html);
  const newR = minimizeFixtureHtml(newF.html);
  const diffR = lineDiff(oldR.text, newR.text);
  const notes = [
    'Fixtures are anonymized lectio-corpus pages: names and free text are consistent fake words, ids are fake digits, the school id is 999, percentages/fractions/grades are synthetic in the original format. Lectio UI vocabulary, dates and times are real.',
  ];
  if (oldR.truncated || newR.truncated) notes.push('At least one fixture was truncated for the prompt.');
  return {
    page,
    source: 'fixture',
    provenance: [`corpus fixture ${opts.oldFixture}`, `corpus fixture ${opts.newFixture}`],
    oldStructure: { label: `old layout fixture ${opts.oldFixture} (Lectio ${oldF.entry.lectioVersion})`, ...oldR },
    newStructure: { label: `new layout fixture ${opts.newFixture} (Lectio ${newF.entry.lectioVersion})`, ...newR },
    structureDiff: { label: 'line diff of the minimized fixtures', text: diffR.text, truncated: diffR.truncated },
    findings: null,
    goldens: loadGoldens(corpusDir, page, ctx, [opts.oldFixture, opts.newFixture]),
    notes,
  };
}
