#!/usr/bin/env node
// Whole-extension check on anonymized Lectio pages (test-corpus/), offline.
//
// Loads the built Chrome extension into Chromium and answers every
// www.lectio.dk GET from test-corpus/ (routes.json). Lectio writes (POST and
// friends) get a 403 and are counted (only the few in allowlist.json `writes`,
// each with its reason, do not fail the run); every other host is aborted and
// counted. Nothing leaves the machine: on top of the route, the browser's
// host resolver maps every name to NOTFOUND, so a request the route never
// saw (preconnect, a worker fetch) still cannot reach the network.
//
// Per page: BetterLectio mounted, the page's redesign rendered, no native
// fallback, no console errors, __VIEWSTATE untouched, and turning the
// redesign off (bypass) brings Lectio's own nodes back. Screenshots go to
// plan/reports/dec18/fixture-e2e/ (never into the repo).
//
//   plan/tools/heavy bun run test:fixtures              build + every page
//   plan/tools/heavy node tools/fixture-e2e/run.mjs --no-build --page forside
//
// See tools/fixture-e2e/README.md.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LECTIO_ORIGIN,
  allowedConsoleError,
  allowedHost,
  allowedWrite,
  elevIdFromFixture,
  fillTemplate,
  formatTable,
  injectViewState,
  isFullPage,
  isLectioHost,
  invalidWriteEntry,
  isWriteMethod,
  planRuns,
  postbackTarget,
  resolveRoute,
  stubResponse,
  weekParamFromFixture,
} from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const CORPUS = path.join(ROOT, 'test-corpus');
const EXT = path.join(ROOT, '.output', 'chrome-mv3');
const SEED_PATH = '/__fixture-e2e/seed';
const FALLBACK_PILL = '#il-native-fallback-pill';
const BOUNDARY_TEXT = 'Noget gik galt med BetterLectio her';

// ── CLI ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { build: true, pages: [], all: false, out: null, routes: null, headed: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} mangler en værdi`);
      return next;
    };
    if (arg === '--no-build') opts.build = false;
    else if (arg === '--page') opts.pages.push(...value().split(',').map((s) => s.trim()).filter(Boolean));
    else if (arg.startsWith('--page=')) opts.pages.push(...arg.slice(7).split(',').map((s) => s.trim()).filter(Boolean));
    else if (arg === '--all') opts.all = true;
    else if (arg === '--out') opts.out = value();
    else if (arg === '--routes') opts.routes = value();
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(readFileSync(path.join(HERE, 'README.md'), 'utf8'));
      process.exit(0);
    } else throw new Error(`ukendt argument: ${arg}`);
  }
  return opts;
}

/** Screenshots never go into the repo: plan/ next to the checkout, else the OS temp dir. */
function resolveOutDir(requested) {
  const candidates = [
    requested,
    process.env.FIXTURE_E2E_OUT,
    existsSync(path.resolve(ROOT, '..', 'plan')) ? path.resolve(ROOT, '..', 'plan', 'reports', 'dec18', 'fixture-e2e') : null,
    path.join(tmpdir(), 'betterlectio-fixture-e2e'),
  ].filter(Boolean);
  const out = path.resolve(candidates[0]);
  const rel = path.relative(ROOT, out);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(`screenshots må ikke ligge i repoet (${out}); brug --out uden for ${ROOT}`);
  }
  mkdirSync(out, { recursive: true });
  return out;
}

// ── Fixtures ───────────────────────────────────────────────────────────

const fixtureCache = new Map();
function readFixture(rel) {
  if (!fixtureCache.has(rel)) fixtureCache.set(rel, readFileSync(path.resolve(CORPUS, rel), 'utf8'));
  return fixtureCache.get(rel);
}

function viewStateSentinel(rel) {
  return `fixture-e2e-${createHash('sha256').update(rel).digest('hex').slice(0, 16)}`;
}

/** Fixture HTML as served: the empty __VIEWSTATE gets a sentinel value. */
function servedFixture(rel) {
  const sentinel = viewStateSentinel(rel);
  const { html, injected } = injectViewState(readFixture(rel), sentinel);
  return { html, sentinel: injected ? sentinel : null };
}

function nativeContentIds(html) {
  return [...new Set([...html.matchAll(/\bid="(s_m_Content_Content_[^"]+)"/g)].map((m) => m[1]))];
}

// ── One page ───────────────────────────────────────────────────────────

/**
 * Real storage keys read from the code (see README): onboarding wizard,
 * "Hvad er nyt", first-run tour, version bookkeeping (lectio.dk
 * localStorage) and the notification opt-in prompt (chrome.storage.local).
 */
function localStorageSeed(version) {
  const now = new Date().toISOString();
  return {
    'bl-welcome-popup-seen-v1': 'true', // components/AppOverlays.tsx WELCOME_STORAGE_KEY
    'bl-whats-new-v1': JSON.stringify({ lastSeenVersion: version, at: now }), // lib/whats-new.ts
    'bl-tour-v1': JSON.stringify({ status: 'skipped', step: 'finish', completed: [], celebrate: null, updatedAt: now }), // lib/onboarding-tour.ts
    betterlectio_version_info: JSON.stringify({ version, firstInstalledAt: now, lastUpdatedAt: now }), // lib/version-info.ts
  };
}

function extensionStorageSeed() {
  // lib/notifications/types.ts STORAGE_KEYS.prompt: the one-time opt-in toast.
  return { 'bl-notify:prompt': { shownAt: Date.now(), answer: 'dismissed' } };
}

async function runPage(chromium, run, ctx) {
  const { config, allow, outDir, opts, version } = ctx;
  const started = Date.now();
  const result = {
    page: run.page,
    name: run.name,
    fixture: run.fixture,
    url: null,
    rootMounted: false,
    rendered: false,
    fallback: null,
    consoleErrors: [],
    allowedConsole: 0,
    causes: [],
    viewState: { expected: null, rendered: null, native: null },
    native: { restored: false, rootGone: false, missingIds: [], headerVisible: false },
    lectioWrites: [],
    /** Writes matching an allowlist `writes` entry: still answered 403, listed, not a failure. */
    allowedWrites: [],
    foreign: {},
    escaped: [],
    served: [],
    unmapped: [],
    stubs: 0,
    screenshots: [],
    failures: [],
    ms: 0,
  };

  const html = readFixture(run.fixture);
  if (!isFullPage(html)) {
    result.skipped = 'fixturen er et parser-udsnit, ikke en hel Lectio-side';
    return result;
  }
  const vars = { elevid: elevIdFromFixture(html), week: weekParamFromFixture(html) };
  result.url = `${LECTIO_ORIGIN}${fillTemplate(run.url, vars)}`;
  result.viewState.expected = viewStateSentinel(run.fixture);
  const routes = { ...config.routes, [run.route]: run.fixture };

  const userDataDir = mkdtempSync(path.join(tmpdir(), 'bl-fixture-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: !opts.headed,
    viewport: { width: 1440, height: 900 },
    locale: 'da-DK',
    timezoneId: 'Europe/Copenhagen',
    serviceWorkers: 'allow',
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      // Belt and braces: whatever the route does not see cannot resolve.
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });

  const routed = new WeakSet();
  let inFlight = 0;
  let lastActivity = Date.now();

  await context.route('**/*', async (route) => {
    const request = route.request();
    routed.add(request);
    let url;
    try { url = new URL(request.url()); } catch { return route.abort(); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return route.continue();

    if (!isLectioHost(url.hostname)) {
      result.foreign[url.hostname] = (result.foreign[url.hostname] ?? 0) + 1;
      return route.abort('blockedbyclient');
    }
    if (isWriteMethod(request.method())) {
      let body = null;
      try { body = request.postData(); } catch { /* binary body */ }
      const contentType = request.headers()['content-type'] ?? '';
      const write = { method: request.method(), path: url.pathname, type: request.resourceType(), target: postbackTarget(body, contentType) };
      const allowed = allowedWrite({ page: run.page, method: write.method, path: write.path, body, contentType }, allow.writes);
      if (allowed) result.allowedWrites.push({ ...write, reason: allowed.reason });
      else result.lectioWrites.push(write);
      return route.fulfill({ status: 403, contentType: 'text/plain; charset=utf-8', body: 'fixture-e2e: skrivning til Lectio er blokeret' });
    }

    inFlight++;
    lastActivity = Date.now();
    try {
      if (url.hostname === 'www.lectio.dk' && url.pathname === SEED_PATH) {
        return await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!DOCTYPE html><html><head><title>seed</title></head><body></body></html>' });
      }
      const hit = url.hostname === 'www.lectio.dk' ? resolveRoute(routes, url.href) : null;
      if (hit && (request.resourceType() === 'document' || request.resourceType() === 'fetch' || request.resourceType() === 'xhr' || request.resourceType() === 'other')) {
        const served = servedFixture(hit.fixture);
        result.served.push({ path: url.pathname, fixture: hit.fixture, type: request.resourceType() });
        return await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          // What Lectio's own page script stamps on every authenticated load
          // (LectioCookie.setCookieGlobal): the session counts as fresh.
          headers: { 'set-cookie': `LastAuthenticatedPageLoad2=${Date.now()}; Path=/; Secure; SameSite=Strict` },
          body: served.html,
        });
      }
      const stub = stubResponse(request.resourceType(), url.pathname);
      if (stub.kind === 'stub') result.stubs++;
      else result.unmapped.push(`${request.resourceType()} ${url.pathname}${url.search}`);
      return await route.fulfill({ status: stub.status, contentType: stub.contentType, body: stub.body });
    } finally {
      inFlight--;
      lastActivity = Date.now();
    }
  });

  const noteEscaped = (request) => {
    if (routed.has(request)) return;
    const u = request.url();
    if (/^https?:/i.test(u)) result.escaped.push(`${request.method()} ${u.split('?')[0]}`);
  };
  context.on('requestfinished', noteEscaped);
  context.on('requestfailed', noteEscaped);

  const onConsole = (source) => (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === 'warning' && /\[BetterLectio\].*(native|failed|Layout)/i.test(text)) result.causes.push(`${source}: ${text.slice(0, 300)}`);
    if (type !== 'error') return;
    const entry = { source, text: text.slice(0, 500), url: msg.location()?.url ?? '' };
    if (allowedConsoleError(entry, allow.consoleErrors)) result.allowedConsole++;
    else result.consoleErrors.push(entry);
  };
  const watchWorker = (worker) => { try { worker.on('console', onConsole('worker')); } catch { /* older Playwright */ } };

  try {
    // 1. Seed extension storage through the service worker.
    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    watchWorker(sw);
    context.on('serviceworker', watchWorker);
    await sw.evaluate(async (seed) => { await chrome.storage.local.set(seed); }, extensionStorageSeed());

    const page = context.pages()[0] ?? await context.newPage();
    page.on('console', onConsole('page'));
    page.on('pageerror', (err) => {
      const entry = { source: 'page', text: `pageerror: ${String(err?.message ?? err).slice(0, 500)}`, url: '' };
      if (allowedConsoleError(entry, allow.consoleErrors)) result.allowedConsole++;
      else result.consoleErrors.push(entry);
    });

    // 2. Seed lectio.dk localStorage on a blank same-origin page.
    await page.goto(`${LECTIO_ORIGIN}${SEED_PATH}`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((seed) => { for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }, localStorageSeed(version));

    const settle = async (minMs = 1500, maxMs = 10_000) => {
      const t0 = Date.now();
      await page.waitForTimeout(minMs);
      while (Date.now() - t0 < maxMs) {
        if (inFlight === 0 && Date.now() - lastActivity > 800) return;
        await page.waitForTimeout(200);
      }
    };
    const readyTimeout = 20_000;

    // 3. Redesigned page.
    await page.goto(result.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('il-ready'), null, { timeout: readyTimeout });
    await page.waitForFunction(({ sel, pill, boundary }) => (
      !!document.querySelector(sel)
      || !!document.querySelector(pill)
      || document.documentElement.classList.contains('il-failsafe')
      || (document.getElementById('il-root')?.textContent ?? '').includes(boundary)
    ), { sel: run.rendered, pill: FALLBACK_PILL, boundary: BOUNDARY_TEXT }, { timeout: readyTimeout }).catch(() => {});
    await settle();

    const state = await page.evaluate(({ sel, pill, boundary }) => {
      const pillEl = document.querySelector(pill);
      const boundaryHit = (document.getElementById('il-root')?.textContent ?? '').includes(boundary);
      return {
        rootMounted: !!document.getElementById('il-root'),
        rendered: !!document.querySelector(sel),
        pill: pillEl ? (pillEl.querySelector('[data-il-pill-label]')?.textContent ?? pillEl.textContent ?? '').trim() : null,
        failsafe: document.documentElement.classList.contains('il-failsafe'),
        boundary: boundaryHit,
        viewState: document.querySelector('input[name="__VIEWSTATE"]')?.value ?? null,
      };
    }, { sel: run.rendered, pill: FALLBACK_PILL, boundary: BOUNDARY_TEXT });
    result.rootMounted = state.rootMounted;
    result.rendered = state.rendered;
    result.viewState.rendered = state.viewState;
    if (state.pill !== null) result.fallback = `pill: ${state.pill}`;
    else if (state.failsafe) result.fallback = 'failsafe (il-failsafe)';
    else if (state.boundary) result.fallback = 'PageErrorBoundary';

    result.screenshots.push(await screenshot(page, path.join(outDir, `${run.name}.png`)));

    // 4. Redesign off (the sidebar's bypass, lib/bypass-redesigns.ts) → Lectio's own nodes.
    await page.evaluate(() => localStorage.setItem('bl-bypass-redesigns', JSON.stringify({ activatedAt: Date.now() })));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('il-ready'), null, { timeout: readyTimeout });
    await settle(800, 6000);
    const ids = nativeContentIds(html);
    const nativeState = await page.evaluate((expectedIds) => {
      const header = document.querySelector('.ls-master-header');
      const rect = header?.getBoundingClientRect();
      return {
        rootGone: !document.getElementById('il-root'),
        missingIds: expectedIds.filter((id) => !document.getElementById(id)),
        headerVisible: !!rect && rect.height > 0 && getComputedStyle(document.documentElement).visibility !== 'hidden',
        formPresent: !!document.getElementById('aspnetForm'),
        viewState: document.querySelector('input[name="__VIEWSTATE"]')?.value ?? null,
      };
    }, ids);
    result.viewState.native = nativeState.viewState;
    result.native = {
      restored: nativeState.rootGone && nativeState.missingIds.length === 0 && nativeState.headerVisible && nativeState.formPresent,
      rootGone: nativeState.rootGone,
      missingIds: nativeState.missingIds,
      headerVisible: nativeState.headerVisible,
      checkedIds: ids.length,
    };
    result.screenshots.push(await screenshot(page, path.join(outDir, `${run.name}--native.png`)));
  } catch (err) {
    result.failures.push(`kørslen fejlede: ${err?.message ?? err}`);
  } finally {
    await context.close().catch(() => {});
    rmSync(userDataDir, { recursive: true, force: true });
  }

  // ── Verdict ──
  if (!result.rootMounted) result.failures.push('BetterLectio-roden (#il-root) blev ikke monteret');
  if (!result.rendered) result.failures.push(`redesignet blev ikke tegnet (${run.rendered} mangler)`);
  if (result.fallback) result.failures.push(`faldt tilbage til Lectio: ${result.fallback}`);
  if (result.consoleErrors.length) result.failures.push(`${result.consoleErrors.length} konsolfejl`);
  if (result.viewState.expected && result.viewState.rendered !== result.viewState.expected) result.failures.push(`__VIEWSTATE ændret i redesignet (${result.viewState.rendered})`);
  if (result.viewState.expected && result.viewState.native !== result.viewState.expected) result.failures.push(`__VIEWSTATE ændret med redesignet slået fra (${result.viewState.native})`);
  if (!result.native.restored) {
    const why = [
      !result.native.rootGone && '#il-root er der stadig',
      result.native.missingIds?.length && `${result.native.missingIds.length} Lectio-elementer mangler (${result.native.missingIds.slice(0, 3).join(', ')})`,
      !result.native.headerVisible && 'Lectio-headeren er ikke synlig',
    ].filter(Boolean).join('; ');
    result.failures.push(`redesign slået fra gav ikke Lectio's egen side tilbage${why ? `: ${why}` : ''}`);
  }
  if (result.lectioWrites.length) result.failures.push(`${result.lectioWrites.length} skrivning(er) til Lectio: ${result.lectioWrites.map((w) => `${w.method} ${w.path}${w.target ? ` (__EVENTTARGET=${w.target})` : ''}`).join(', ')}`);
  const badHosts = Object.keys(result.foreign).filter((h) => !allowedHost(h, allow.foreignHosts));
  if (badHosts.length) result.failures.push(`kald til værter uden for allowlist: ${badHosts.join(', ')}`);
  if (result.escaped.length) result.failures.push(`${result.escaped.length} forespørgsel(er) gik uden om routen: ${[...new Set(result.escaped)].slice(0, 3).join(', ')}`);
  result.ms = Date.now() - started;
  return result;
}

/**
 * The shell scrolls inside its own container, so a plain full-page shot is
 * one viewport. Grow the viewport to the tallest scroller first (≤ 8000 px).
 */
async function screenshot(page, file) {
  const original = page.viewportSize();
  try {
    const height = await page.evaluate(() => {
      let max = document.documentElement.scrollHeight;
      for (const el of document.querySelectorAll('body *')) {
        const style = getComputedStyle(el);
        if (!/(auto|scroll)/.test(style.overflowY)) continue;
        const extra = el.scrollHeight - el.clientHeight;
        if (extra > 0) max = Math.max(max, window.innerHeight + extra);
      }
      return max;
    });
    if (original && height > original.height) {
      await page.setViewportSize({ width: original.width, height: Math.min(height, 8000) });
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: file, fullPage: true });
  } finally {
    if (original) await page.setViewportSize(original).catch(() => {});
  }
  return file;
}

// ── Main ───────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const config = JSON.parse(readFileSync(opts.routes ? path.resolve(opts.routes) : path.join(HERE, 'routes.json'), 'utf8'));
  const allow = JSON.parse(readFileSync(path.join(HERE, 'allowlist.json'), 'utf8'));
  for (const list of [allow.foreignHosts, allow.consoleErrors]) {
    for (const entry of list ?? []) if (!entry.reason) throw new Error(`allowlist-post uden reason: ${JSON.stringify(entry)}`);
  }
  for (const entry of allow.writes ?? []) {
    const problem = invalidWriteEntry(entry);
    if (problem) throw new Error(`ugyldig writes-post i allowlist.json (${problem}): ${JSON.stringify(entry)}`);
  }
  const manifest = JSON.parse(readFileSync(path.join(CORPUS, 'manifest.json'), 'utf8'));
  const outDir = resolveOutDir(opts.out);

  if (opts.build) {
    console.log('[fixture-e2e] bygger Chrome-udgaven (bun run build) …');
    const build = spawnSync('bun', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (build.status !== 0) throw new Error(`bun run build fejlede (${build.status})`);
  }
  if (!existsSync(path.join(EXT, 'manifest.json'))) throw new Error(`${EXT} findes ikke; kør uden --no-build`);
  const version = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version;

  const { runs, skipped } = planRuns({
    pages: config.pages,
    routes: config.routes,
    manifest,
    only: opts.pages,
    all: opts.all,
    exists: (rel) => existsSync(path.resolve(CORPUS, rel)),
  });
  if (runs.length === 0) throw new Error('ingen sider at køre');

  const { chromium } = await import('playwright');
  const results = [];
  for (const run of runs) {
    process.stdout.write(`[fixture-e2e] ${run.name} (${run.fixture}) … `);
    const result = await runPage(chromium, run, { config, allow, outDir, opts, version });
    results.push(result);
    console.log(result.skipped ? `sprunget over: ${result.skipped}` : result.failures.length ? `FEJL (${result.ms} ms)` : `ok (${result.ms} ms)`);
  }

  const ran = results.filter((r) => !r.skipped);
  const header = ['side', 'render', 'fallback', 'fejl', 'POSTs', 'fremmede', 'native', 'viewstate', 'resultat'];
  const rows = ran.map((r) => [
    r.name,
    r.rendered ? 'ja' : 'NEJ',
    r.fallback ? 'JA' : 'nej',
    String(r.consoleErrors.length),
    r.allowedWrites.length ? `${r.lectioWrites.length} (+${r.allowedWrites.length} tilladt)` : String(r.lectioWrites.length),
    Object.entries(r.foreign).map(([h, n]) => `${h.replace(/^.*\.(supabase\.co)$/, '*.$1')}:${n}`).join(' ') || '0',
    r.native.restored ? 'ok' : 'NEJ',
    r.viewState.expected ? (r.viewState.rendered === r.viewState.expected && r.viewState.native === r.viewState.expected ? 'uændret' : 'ÆNDRET') : 'n/a',
    r.failures.length ? 'FEJL' : 'ok',
  ]);
  console.log(`\n${formatTable(header, rows)}\n`);

  for (const r of ran) {
    const lines = [];
    if (r.failures.length) lines.push(...r.failures.map((f) => `  ✗ ${f}`));
    for (const w of r.allowedWrites) lines.push(`  · tilladt skrivning (besvaret 403): ${w.method} ${w.path}${w.target ? ` (__EVENTTARGET=${w.target})` : ''}`);
    if (r.causes.length) lines.push(...[...new Set(r.causes)].map((c) => `  · årsag: ${c}`));
    for (const e of r.consoleErrors.slice(0, 8)) lines.push(`  · konsol (${e.source}): ${e.text}${e.url ? ` [${e.url.split('?')[0]}]` : ''}`);
    if (opts.verbose || r.failures.length) {
      const unmapped = [...new Set(r.unmapped)];
      if (unmapped.length) lines.push(`  · uden fixture (404): ${unmapped.slice(0, 10).join(', ')}${unmapped.length > 10 ? ' …' : ''}`);
    }
    if (opts.verbose) lines.push(`  · serveret: ${r.served.length}, stubs: ${r.stubs}, tilladte konsollinjer: ${r.allowedConsole}`);
    if (lines.length) console.log(`${r.name}:\n${lines.join('\n')}`);
  }
  for (const s of skipped) console.log(`sprunget over: ${s.page} (${s.reason})`);
  for (const r of results.filter((x) => x.skipped)) console.log(`sprunget over: ${r.name} (${r.skipped})`);

  const totalWrites = ran.reduce((n, r) => n + r.lectioWrites.length, 0);
  const failed = ran.filter((r) => r.failures.length);
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify({
    ranAt: new Date().toISOString(),
    extensionVersion: version,
    seconds: Number(seconds),
    lectioWrites: totalWrites,
    allowedWrites: ran.reduce((n, r) => n + r.allowedWrites.length, 0),
    results,
    skipped,
  }, null, 2)}\n`);
  const totalAllowed = ran.reduce((n, r) => n + r.allowedWrites.length, 0);
  console.log(`\n${ran.length} side(r) på ${seconds} s, ${totalWrites} ikke-tilladte Lectio-skrivninger${totalAllowed ? ` (+${totalAllowed} tilladt)` : ''}, ${failed.length} med fejl. Screenshots: ${outDir}`);
  process.exitCode = failed.length || totalWrites ? 1 : 0;
}

main().catch((err) => {
  console.error(`[fixture-e2e] ${err?.stack ?? err}`);
  process.exitCode = 2;
});
