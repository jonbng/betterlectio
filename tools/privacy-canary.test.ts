// Privacy canary: telemetry must never carry a student's name, elevid (other
// than as the identity itself), subject/hold, assignment title or message
// subject.
//
// How: every corpus fixture is loaded in memory and the values the parsers
// read are replaced with unique canary words (the student's own name in the
// page header, the elevid, a hold/subject, an assignment or lesson title, a
// message subject, a teacher/sender name). The pages then go through the real
// parsers, health checks and telemetry paths exactly as content.tsx wires
// them: ParseRunTracker + reportParserRun (parser_run ok / fallback /
// exception), reportPageFallback (page_fallback), captureException
// (blank-page-failsafe and PageHealthError), identifyIfNeeded (person
// properties) and the app_active / load_completed captures. PostHog is
// stubbed at the wire: browser.runtime.sendMessage records every `bl-ph:call`
// message (lib/posthog-wire.ts), and each recorded call is then replayed
// through the background handler (handlePostHogCall) into a real posthog-node
// client whose `fetch` is stubbed, so the HTTP bodies PostHog would receive
// ($exception_list / $exception_message, $current_url, $pathname, $set) are
// scanned too. No network: global fetch throws.
//
// The harness runs in its own `bun` process (this file with
// BL_PRIVACY_CANARY_HARNESS=1): lib/posthog.ts keeps per-context state (an
// exception cap of five, dedupe sets, the installed sink) that other test
// files in the same `bun test` process share, and the harness also needs
// browser globals (window, document, browser, storage) that must not leak
// into other tests.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const CORPUS = join(import.meta.dir, '../test-corpus');

/** Unique words; every one is searched for case-insensitively in every payload. */
const CANARY = {
  studentName: 'Pippilotta Kanarisen',
  elevid: '90817263544',
  subject: 'Kanarifag',
  title: 'Kanariopgave',
  messageSubject: 'Kanaribesked',
  person: 'Kanarilaerer',
} as const;
type CanaryKind = keyof typeof CANARY;

/** Lower-case needles per canary (multi-word values are checked word by word). */
const NEEDLES: Array<{ kind: CanaryKind; needle: string }> = (Object.keys(CANARY) as CanaryKind[]).flatMap((kind) =>
  CANARY[kind].toLowerCase().split(/\s+/).map((needle) => ({ kind, needle })),
);

/**
 * Explicit allowlist. Each entry is a payload path (regex over the dotted
 * path) where one canary may legitimately appear.
 *
 * - The elevid IS the PostHog identity by design (distinct id
 *   `lectio:<elevid>`, AGENTS.md → Analytics), and the person record carries
 *   it as `student_id`. It must appear nowhere else (never in URLs, paths or
 *   event properties).
 * - The numeric school id (999 in the corpus) is not a canary at all: it is
 *   a public number and the dimension dashboards break down by.
 */
const ALLOWED: Array<{ kind: CanaryKind; path: RegExp; why: string }> = [
  { kind: 'elevid', path: /^wire\.call\.distinctId$/, why: 'distinct id lectio:<elevid>' },
  { kind: 'elevid', path: /^wire\.call\.properties\.student_id$/, why: 'person property on identify' },
  { kind: 'elevid', path: /^http\.batch\.\d+\.distinct_id$/, why: 'distinct id' },
  { kind: 'elevid', path: /^http\.batch\.\d+\.(properties\.)?\$set\.student_id$/, why: 'person property on identify' },
  { kind: 'elevid', path: /^http\.batch\.\d+\.properties\.distinct_id$/, why: 'distinct id copy posthog-node adds' },
];

// Telemetry page keys and realistic Lectio paths per corpus page.
const PAGES: Record<string, { key: string; path: string }> = {
  forside: { key: 'forside', path: '/lectio/999/forside.aspx' },
  lektier: { key: 'lektier', path: '/lectio/999/material_lektieoversigt.aspx' },
  'opgaver-list': { key: 'opgaver', path: '/lectio/999/OpgaverElev.aspx' },
  'grades-report': { key: 'karakterer', path: '/lectio/999/grades/grade_report.aspx' },
  'beskeder-list': { key: 'beskeder', path: '/lectio/999/beskeder2.aspx' },
  'fravaer-overview': { key: 'fravaer', path: '/lectio/999/subnav/fravaerelev.aspx' },
  'fravaer-aarsager': { key: 'fravaer', path: '/lectio/999/subnav/fravaerelev_fravaersaarsager.aspx' },
  'schedule-week': { key: 'skema', path: '/lectio/999/SkemaNy.aspx' },
};

interface ManifestEntry {
  page: string;
  fixture: string;
  golden: string;
  lectioVersion: string;
  variant: string;
  kind: 'real' | 'synthetic';
  capturedAt: string | null;
}

// ── Injection (pure, shared by harness and tests) ─────────────────────────

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Golden keys whose string values are what the parsers read, per canary. */
function classify(page: string, key: string): CanaryKind | null {
  if (key === 'hold' || key === 'holdCode') return 'subject';
  if (key === 'subject') return page === 'grades-report' ? 'subject' : 'messageSubject';
  if (key === 'title' || key === 'activityTitle') return 'title';
  if (['teacher', 'teacherName', 'sender', 'senderFull', 'name', 'fullName'].includes(key)) return 'person';
  return null;
}

function collectCandidates(page: string, model: unknown): Map<CanaryKind, string[]> {
  const out = new Map<CanaryKind, string[]>();
  const walk = (value: unknown, key: string | null) => {
    if (Array.isArray(value)) return value.forEach((item) => walk(item, key));
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, k);
      return;
    }
    if (typeof value !== 'string' || !key) return;
    const kind = classify(page, key);
    if (!kind) return;
    const list = out.get(kind) ?? [];
    if (!list.includes(value)) list.push(value);
    out.set(kind, list);
  };
  walk(model, null);
  return out;
}

export interface Injected {
  html: string;
  /** What was replaced (original → canary), for the report. */
  replaced: Partial<Record<CanaryKind, string>>;
}

/** Replace the student's name, elevid and one value per parser-read field with canaries. */
export function injectCanaries(entry: ManifestEntry, html: string, model: unknown): Injected {
  const replaced: Injected['replaced'] = {};
  let out = html;
  const replaceAll = (kind: CanaryKind, value: string) => {
    if (!value || !out.includes(value)) return false;
    out = out.split(value).join(CANARY[kind]);
    replaced[kind] = value;
    return true;
  };

  // The logged-in student: page header "Eleven <name>(k), 2v - <page>".
  const header = /data-lectioContextCard="S(\d+)"><span class="ls-hidden-smallscreen">Eleven ([^<]+?)(?:\(k\))?, /.exec(out);
  if (header) {
    replaceAll('studentName', header[2].trim());
    replaceAll('elevid', header[1]);
  } else {
    const elevid = /elevid=(\d+)/i.exec(out)?.[1];
    if (elevid) replaceAll('elevid', elevid);
  }

  // One parser-read value per kind: the longest candidate that occurs
  // literally in the page and is not a substring of Lectio vocabulary.
  const candidates = collectCandidates(entry.page, model);
  for (const kind of ['subject', 'title', 'messageSubject', 'person'] as const) {
    const list = (candidates.get(kind) ?? [])
      .filter((v) => v.trim().length >= 4 && !/^\d+$/.test(v) && new RegExp(`[>" ]${escapeRegExp(v)}[<" ,(]`).test(out))
      .sort((a, b) => b.length - a.length);
    for (const value of list) {
      if (replaceAll(kind, value)) break;
    }
  }
  return { html: out, replaced };
}

// ── Payload scan (pure) ───────────────────────────────────────────────────

export interface Leak {
  kind: CanaryKind;
  path: string;
  value: string;
}

export function scanForCanaries(root: string, payload: unknown): Leak[] {
  const leaks: Leak[] = [];
  const check = (path: string, text: string) => {
    const lower = text.toLowerCase();
    for (const { kind, needle } of NEEDLES) {
      if (!lower.includes(needle)) continue;
      if (ALLOWED.some((a) => a.kind === kind && a.path.test(path))) continue;
      leaks.push({ kind, path, value: text.length > 160 ? `${text.slice(0, 160)}…` : text });
    }
  };
  const walk = (value: unknown, path: string) => {
    if (typeof value === 'string') return check(path, value);
    if (typeof value === 'number' || typeof value === 'bigint') return check(path, String(value));
    if (Array.isArray(value)) return value.forEach((item, i) => walk(item, `${path}.${i}`));
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        check(`${path}.<key>`, k);
        walk(v, `${path}.${k}`);
      }
    }
  };
  walk(payload, root);
  return leaks;
}

// ── Harness (runs in a child process) ─────────────────────────────────────

interface HarnessResult {
  wire: unknown[];
  http: unknown[];
  fixtures: Array<{
    fixture: string;
    replaced: Injected['replaced'];
    reachedParser: CanaryKind[];
    paths: string[];
  }>;
  networkAttempts: string[];
}

async function runHarness(): Promise<HarnessResult> {
  const { parseHTML } = await import('linkedom');
  const { canonicalizeEntry, studentIdOf } = await import('./corpus/canonical');
  const { renameHeaders, renameIdToken } = await import('./corpus/mutations');
  const pageHealth = await import('../lib/page-health');
  const { assertParsedPage, takeParsedPage } = await import('../lib/parser-health');
  const { ParseRunTracker } = await import('../lib/parse-run');
  const { reportParserRun } = await import('../lib/parser-telemetry');
  const { reportPageFallback } = await import('../lib/native-fallback');
  const { pushUrlToHistory } = await import('../lib/url-history');
  const { POSTHOG_MESSAGE_TYPE } = await import('../lib/posthog-wire');
  const { handlePostHogCall } = await import('../lib/posthog-node-sink');
  const { PostHog } = await import('posthog-node');
  const { parseFravaerOverview, parseFravaersaarsager } = await import('../lib/fravaer-parse');
  const { parseKaraktererFromDOM } = await import('../lib/karakterer-parser');
  const { parseOpgaveRowsFromDOM } = await import('../lib/opgaver-parser');
  const { parseFoldersFromDOM, parseThreadsFromDOM } = await import('../lib/beskeder-parser');
  const { parseScheduleWeek } = await import('../lib/schedule-week-parse');
  const { parseLektierFromDOM } = await import('../components/LektierPage');
  const { parseAktuelInfo, parseBeskeder, parseLektier } = await import('../components/ForsideDashboard');
  const { parseForsideOpgaver } = await import('../components/ForsideOpgaverCard');

  // ── browser stand-ins ──
  const networkAttempts: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    networkAttempts.push(String(input));
    throw new Error('privacy canary: network is disabled');
  }) as unknown as typeof fetch;

  class MemoryStorage {
    private map = new Map<string, string>();
    get length() { return this.map.size; }
    key(i: number) { return Array.from(this.map.keys())[i] ?? null; }
    getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
    setItem(k: string, v: string) { this.map.set(k, String(v)); }
    removeItem(k: string) { this.map.delete(k); }
    clear() { this.map.clear(); }
  }
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  define('localStorage', local);
  define('sessionStorage', session);
  define('screen', { width: 1440, height: 900 });
  define('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36', platform: 'Linux x86_64', language: 'da-DK' });

  const wire: Array<{ type: string; call: Record<string, unknown> }> = [];
  define('browser', {
    runtime: {
      sendMessage: async (message: { type: string; call: Record<string, unknown> }) => {
        if (message?.type === POSTHOG_MESSAGE_TYPE) wire.push(JSON.parse(JSON.stringify(message)));
        return { ok: true };
      },
      getManifest: () => ({ version: '0.0.51', manifest_version: 3 }),
      id: 'canary',
    },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
  });

  const realDate = Date;
  const manifest = JSON.parse(readFileSync(join(CORPUS, 'manifest.json'), 'utf8')) as { entries: ManifestEntry[] };
  const fixtures: HarnessResult['fixtures'] = [];

  const health = (page: string, doc: Document): { result: import('../lib/page-health').PageHealth; rows: number } => {
    const island = (id: string) => doc.getElementById(id);
    switch (page) {
      case 'fravaer-aarsager': {
        const data = parseFravaersaarsager(doc);
        return { result: pageHealth.checkFravaer(doc, { holds: [], ...data }, false), rows: data.records.length };
      }
      case 'fravaer-overview': {
        const holds = parseFravaerOverview(doc).holds;
        return { result: pageHealth.checkFravaer(doc, { holds, records: [], missingReasons: [] }, true), rows: holds.length };
      }
      case 'grades-report': {
        const data = parseKaraktererFromDOM(doc);
        return { result: pageHealth.checkKarakterer(doc, data), rows: data.grades.length };
      }
      case 'opgaver-list': {
        const rows = parseOpgaveRowsFromDOM(doc);
        return { result: pageHealth.checkOpgaver(doc, rows), rows: rows.length };
      }
      case 'lektier': {
        const rows = parseLektierFromDOM(doc);
        return { result: pageHealth.checkLektier(doc, rows), rows: rows.length };
      }
      case 'beskeder-list': {
        const threads = parseThreadsFromDOM(doc);
        return { result: pageHealth.checkBeskeder(doc, { threads, folders: parseFoldersFromDOM(doc) }), rows: threads.length };
      }
      case 'forside': {
        const a = island('s_m_Content_Content_AktuelInformationIsland_pa');
        const l = island('s_m_Content_Content_LektierIsland_pa');
        const o = island('s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa');
        const b = island('s_m_Content_Content_kommIsland_pa');
        const cards = {
          aktuelInfo: a ? parseAktuelInfo(a) : [],
          lektier: l ? parseLektier(l) : [],
          opgaver: o ? parseForsideOpgaver(o) : [],
          beskeder: b ? parseBeskeder(b).entries : [],
        };
        return { result: pageHealth.checkForside(doc, cards), rows: cards.lektier.length + cards.beskeder.length };
      }
      default:
        throw new Error(`no health mapping for ${page}`);
    }
  };

  for (const [index, entry] of manifest.entries.entries()) {
    const meta = PAGES[entry.page];
    if (!meta) throw new Error(`privacy canary: no page mapping for ${entry.page}`);
    const original = readFileSync(join(CORPUS, entry.fixture), 'utf8');
    const golden = JSON.parse(readFileSync(join(CORPUS, entry.golden), 'utf8')) as { model: unknown };
    const injected = injectCanaries(entry, original, golden.model);

    // Which canaries reach parser output (proves they sit in fields the parsers read).
    const model = JSON.stringify(await canonicalizeEntry(entry as never, injected.html)).toLowerCase();
    const reachedParser = (Object.keys(CANARY) as CanaryKind[]).filter((k) =>
      CANARY[k].toLowerCase().split(/\s+/).some((w) => model.includes(w)),
    );

    // Page context the way a student sees it: the URL carries elevid and
    // prevurl, the title and header carry the name, the profile cache holds
    // name, class and elevid.
    const href = `https://www.lectio.dk${meta.path}?elevid=${CANARY.elevid}&prevurl=forside.aspx%3Fq%3D${encodeURIComponent(CANARY.title)}`;
    const doc = parseHTML(injected.html).document as unknown as Document;
    try { doc.title = `${CANARY.studentName}, 2v - ${CANARY.subject} - Lectio`; } catch { /* linkedom */ }
    const location = new URL(href);
    define('document', doc);
    define('window', {
      location: { href, origin: location.origin, pathname: location.pathname, search: location.search, hash: '' },
      __IL_CACHED_PROFILE__: {
        name: CANARY.studentName.split(' ')[0],
        fullName: CANARY.studentName,
        className: '2v',
        studentId: CANARY.elevid,
        schoolId: '999',
        schoolName: 'Kanari Gymnasium',
      },
      addEventListener() {},
      removeEventListener() {},
      document: doc,
    });
    pushUrlToHistory(href);
    pushUrlToHistory(`https://www.lectio.dk/lectio/999/beskeder2.aspx?type=visbesked&id=${CANARY.elevid}&subject=${CANARY.messageSubject}`);

    // A fresh lib/posthog.ts per fixture: its exception cap (five per
    // context) and dedupe sets would otherwise hide later fixtures. The
    // helpers that import it themselves (reportParserRun, reportPageFallback)
    // use the shared instance; both forward to the same wire.
    const ph = await import(`../lib/posthog.ts?fixture=${index}`);
    const distinctId = ph.getDistinctId(CANARY.elevid);

    // Person properties exactly as content.tsx sends them, plus the keys the
    // egress filter must drop if a future callsite passes them.
    ph.identifyIfNeeded(distinctId, {
      school_id: '999',
      school_name: 'Kanari Gymnasium',
      school_year: '2026/27',
      dark_mode: false,
      theme_id: 'default',
      language: 'da',
      extension_version: '0.0.51',
      lectio_version: '24.092',
      name: CANARY.studentName,
      $name: CANARY.studentName,
      full_name: CANARY.studentName,
      student_name: CANARY.studentName,
      class_name: '2v',
      document_title: doc.title,
    });
    const pageProps = { school_id: '999', page: ph.getPageSlug(), extension_version: '0.0.51' };
    ph.captureOncePerSessionWindow('app_active', distinctId, { ...pageProps, platform: 'extension', auth_state: 'authenticated' });
    ph.captureLoadCompleted(`page:${meta.key}`, 'failure', 1234, distinctId, { ...pageProps, url: href, title: doc.title });

    const tracker = new ParseRunTracker({
      assert: assertParsedPage,
      takeRows: (page: string) => takeParsedPage(page)?.rows,
      lenient: () => null,
      showAnyway: () => false,
      report: reportParserRun,
    });

    // 1. Healthy page → parser_run ok. Ok runs are sampled at 25 % per
    //    user/page/day, so walk the calendar until one is sent.
    const parsed = entry.page === 'schedule-week' ? null : health(entry.page, doc);
    if (parsed) {
      const before = wire.length;
      for (let day = 1; day <= 60 && wire.length === before; day += 1) {
        const fixed = new realDate(2026, 10, day, 12, 0).getTime();
        globalThis.Date = class extends realDate {
          constructor(...args: unknown[]) { if (args.length === 0) super(fixed); else super(...(args as [])); }
          static now() { return fixed; }
        } as DateConstructor;
        try {
          tracker.check(meta.key, parsed.result, parsed.rows);
          tracker.succeeded(meta.key);
        } catch {
          tracker.failed(meta.key, new Error('unhealthy fixture'));
        } finally {
          globalThis.Date = realDate;
        }
      }
    } else {
      // Schedule: telemetry-only health run (page skema) from the parsed week.
      const studentId = studentIdOf(injected.html) ?? CANARY.elevid;
      const lessons = await parseScheduleWeek(doc, studentId).catch(() => []);
      try {
        tracker.check('skema', pageHealth.checkSchedule(doc, lessons), lessons.length);
        tracker.succeeded('skema');
      } catch (err) {
        tracker.failed('skema', err);
      }
    }

    // 2. A Lectio markup change: contract fails → parser_run fallback,
    //    page_fallback and the PageHealthError itself as an exception.
    const changed = parseHTML(injected.html).document as unknown as Document;
    renameHeaders(changed);
    renameIdToken(changed, 'Content_Content', 'Content_Indhold');
    define('document', changed);
    try {
      const run = entry.page === 'schedule-week'
        ? { result: pageHealth.checkSchedule(changed, []), rows: 0 }
        : health(entry.page, changed);
      tracker.check(meta.key, run.result, run.rows);
      tracker.succeeded(meta.key);
    } catch (err) {
      const { source, reason } = tracker.failed(meta.key, err);
      reportPageFallback(meta.key, source, reason);
      ph.captureException(err, undefined, { source: 'blank-page-failsafe', failsafe_stage: `inject:${meta.key}`, page_component: meta.key });
    }

    // 3. An injector that throws on the page (what safeInject sees) →
    //    parser_run exception fallback + blank-page-failsafe exception.
    define('document', doc);
    try {
      health(entry.page === 'schedule-week' ? 'lektier' : entry.page, null as unknown as Document);
    } catch (err) {
      const { source, reason } = tracker.failed(meta.key, err);
      reportPageFallback(meta.key, source, reason);
      ph.captureException(err, undefined, { source: 'blank-page-failsafe', failsafe_stage: `inject:${meta.key}`, page_component: meta.key });
    }
    await ph.flushAnalytics();

    fixtures.push({ fixture: entry.fixture, replaced: injected.replaced, reachedParser, paths: [meta.path] });
  }

  // Background side: replay every wire call into a real posthog-node client
  // whose transport is stubbed, and keep the request bodies.
  const http: unknown[] = [];
  const client = new PostHog('phc_privacy_canary', {
    host: 'https://eu.i.posthog.com',
    flushAt: 1000,
    flushInterval: 0,
    disableCompression: true,
    disableGeoip: true,
    fetch: async (_url: string, options: { body?: unknown }) => {
      const body = typeof options.body === 'string' ? options.body : String(options.body ?? '');
      try { http.push(JSON.parse(body)); } catch { http.push(body); }
      return { status: 200, text: async () => '{}', json: async () => ({}) } as never;
    },
  } as never);
  const sink = {
    capture(msg: { distinctId: string; event: string; properties: Record<string, unknown>; timestamp?: string }) {
      client.capture({ distinctId: msg.distinctId, event: msg.event, properties: msg.properties, ...(msg.timestamp ? { timestamp: new Date(msg.timestamp) } : {}) });
    },
    identify(msg: { distinctId: string; properties: Record<string, unknown> }) {
      client.identify({ distinctId: msg.distinctId, properties: msg.properties });
    },
    captureException(error: unknown, id: string, properties: Record<string, unknown>) {
      client.captureException(error, id, properties);
    },
    async flush() { await client.flush(); },
  };
  for (const message of wire) await handlePostHogCall(sink as never, message.call as never);
  // captureException builds its event asynchronously (stack parsing).
  await new Promise((resolve) => setTimeout(resolve, 50));
  await client.flush();
  await client.shutdown();

  return { wire, http, fixtures, networkAttempts };
}

if (process.env.BL_PRIVACY_CANARY_HARNESS === '1') {
  const result = await runHarness();
  // A file, not stdout: the result is a few hundred kB, and process.exit()
  // right after a large write to a pipe truncates it.
  writeFileSync(process.env.BL_PRIVACY_CANARY_OUT!, JSON.stringify(result));
  process.exit(0);
}

// ── Tests ─────────────────────────────────────────────────────────────────

let cached: HarnessResult | null = null;
function harness(): HarnessResult {
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), 'bl-privacy-canary-'));
  const out = join(dir, 'result.json');
  try {
    const proc = Bun.spawnSync([process.execPath, import.meta.path], {
      env: { ...process.env, BL_PRIVACY_CANARY_HARNESS: '1', BL_PRIVACY_CANARY_OUT: out, TZ: 'Europe/Copenhagen' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let text: string | null = null;
    try { text = readFileSync(out, 'utf8'); } catch { /* harness died before writing */ }
    if (proc.exitCode !== 0 || text === null) {
      throw new Error(`privacy canary harness failed (exit ${proc.exitCode}):\n${proc.stderr.toString().slice(-4000)}`);
    }
    cached = JSON.parse(text) as HarnessResult;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return cached;
}

describe('privacy canary', () => {
  test('canaries sit in fields the parsers read', () => {
    const { fixtures } = harness();
    expect(fixtures.length).toBeGreaterThan(0);
    const reached = new Set(fixtures.flatMap((f) => f.reachedParser));
    const injected = new Set(fixtures.flatMap((f) => Object.keys(f.replaced)));
    // Every page has the student in its header; the elevid is in its links.
    for (const f of fixtures) expect(Object.keys(f.replaced)).toContain('elevid');
    expect(injected.has('studentName')).toBe(true);
    for (const kind of ['elevid', 'subject', 'title', 'messageSubject', 'person'] as const) {
      expect({ kind, reached: reached.has(kind) }).toEqual({ kind, reached: true });
    }
  }, 120_000);

  test('every telemetry path produced payloads', () => {
    const { wire, http } = harness();
    const calls = wire.map((m) => (m as { call: { op: string; event?: string; properties?: Record<string, unknown> } }).call);
    const events = new Set(calls.filter((c) => c.op === 'capture').map((c) => c.event));
    for (const event of ['parser_run', 'page_fallback', 'app_active', 'load_completed']) expect(events.has(event)).toBe(true);
    expect(calls.some((c) => c.op === 'identify')).toBe(true);
    expect(calls.filter((c) => c.op === 'exception').length).toBeGreaterThanOrEqual(PAGES_COUNT());
    const outcomes = new Set(calls.filter((c) => c.event === 'parser_run').map((c) => c.properties?.outcome));
    expect(outcomes.has('ok')).toBe(true);
    expect(outcomes.has('fallback')).toBe(true);
    // The HTTP bodies the background would send include the exception events.
    const httpText = JSON.stringify(http);
    expect(httpText).toContain('"$exception"');
    expect(httpText).toContain('$exception_list');
    expect(httpText).toContain('$current_url');
    expect(httpText).toContain('$pathname');
    expect(httpText).toContain('$set');
  }, 120_000);

  test('no payload contains a canary', () => {
    const { wire, http } = harness();
    const leaks = [
      ...wire.flatMap((m) => scanForCanaries('wire', m)),
      ...http.flatMap((body) => scanForCanaries('http', body)),
    ];
    // Print the first few with their paths, so a failure says where.
    if (leaks.length) console.error('privacy canary leaks:\n' + leaks.slice(0, 20).map((l) => `  ${l.kind} at ${l.path}: ${l.value}`).join('\n'));
    expect(leaks).toEqual([]);
  }, 120_000);

  test('the stubs kept everything offline', () => {
    expect(harness().networkAttempts).toEqual([]);
  }, 120_000);
});

describe('canary scanner', () => {
  test('finds canaries in keys, nested values and numbers, case-insensitively', () => {
    const leaks = scanForCanaries('wire', {
      call: { properties: { a: { b: ['x', 'Hej PIPPILOTTA'] }, kanarifag: 1, n: 90817263544 } },
    });
    expect(leaks.map((l) => l.kind).sort()).toEqual(['elevid', 'studentName', 'subject']);
  });

  test('allowlist covers only the identity fields', () => {
    expect(scanForCanaries('wire', { call: { distinctId: `lectio:${CANARY.elevid}` } })).toEqual([]);
    expect(scanForCanaries('wire', { call: { properties: { student_id: CANARY.elevid } } })).toEqual([]);
    expect(scanForCanaries('wire', { call: { properties: { page_path: `/x?elevid=${CANARY.elevid}` } } })).toHaveLength(1);
    expect(scanForCanaries('wire', { call: { distinctId: CANARY.subject } })).toHaveLength(1);
  });
});

function PAGES_COUNT(): number {
  const manifest = JSON.parse(readFileSync(join(CORPUS, 'manifest.json'), 'utf8')) as { entries: unknown[] };
  return manifest.entries.length;
}
