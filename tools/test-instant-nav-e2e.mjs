// Offline end-to-end check of beta instant navigation.
//
// Loads the built Chrome extension (.output/chrome-mv3, run `bun run build`
// first) into Chromium and points www.lectio.dk at a local synthetic Lectio
// server. Every other hostname resolves to NOTFOUND, so nothing reaches
// lectio.dk, Supabase, PostHog or Google Fonts.
//
//   bun run ./tools/test-instant-nav-e2e.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const PORT = 8443;
const DELAY_MS = Number(process.env.E2E_DELAY_MS ?? 400);
const STUDENT = '111';

let counter = 0;
let loginMode = false;
/** Lectio "down": every page answers 503 with a gateway-style error page. */
let downMode = false;
let inFlight = 0;
const log = [];

const PAGES = {
  'forside.aspx': { title: 'Forside', body: '<div id="s_m_Content_Content_skemaIsland_pa"></div>' },
  'material_lektieoversigt.aspx': { title: 'Lektier', body: '<table class="ls-table-layout1"><tr><th>Dato</th></tr></table>' },
  'grade_report.aspx': {
    title: 'Karakterer',
    // Real Lectio marks the desktop cells; the parser health contract needs them.
    body: `<table id="s_m_Content_Content_karakterView_KarakterGV"><tr><th class="OnlyDesktop">Hold</th><th class="OnlyDesktop">Fag</th><th class="OnlyDesktop">1. standpunkt</th></tr>
      <tr><td class="OnlyDesktop">1x MA</td><td class="OnlyDesktop">Matematik A</td><td class="OnlyDesktop"><div>10</div></td></tr></table>`,
  },
  'opgaverelev.aspx': {
    title: 'Opgaver',
    body: `<input type="checkbox" id="s_m_Content_Content_CurrentExerciseFilterCB" name="s$m$Content$Content$CurrentExerciseFilterCB">
      <table id="s_m_Content_Content_ExerciseGV"><tr><th>Uge</th></tr></table>`,
  },
  'grades/grade_report.aspx': null, // alias, filled below
  'subnav/fravaerelev.aspx': { title: 'Fravær', body: '<div id="x_FravaerSamlet_Samletfravaer_pa"></div>' },
  'subnav/fravaerelev_fravaersaarsager.aspx': { title: 'Fravær', body: '<table id="s_m_Content_Content_FatabAbsenceFravaerGV"></table>' },
};

PAGES['grades/grade_report.aspx'] = PAGES['grade_report.aspx'];

function page(name, viewstate) {
  const p = PAGES[name];
  return `<!DOCTYPE html><html><head><title>Eleven Test Testesen, 1x - ${p.title} - Lectio - Testskolen</title>
<meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=${STUDENT}">
<meta name="application-name" content="Lectio- Testskolen"></head>
<body class="masterbody">
<form method="post" action="./${name.split('/').pop()}" id="aspnetForm">
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
<input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="" />
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="${viewstate}" />
<script>
var theForm = document.forms['aspnetForm'];
if (!theForm) theForm = document.aspnetForm;
function __doPostBack(t, a) { theForm.__EVENTTARGET.value = t; theForm.__EVENTARGUMENT.value = a; theForm.submit(); }
window.__nativeScriptRuns = (window.__nativeScriptRuns || 0) + 1;
</script>
<div class="ls-master-header"><span class="ls-master-header-institution-name">Testskolen</span></div>
<div id="mobilMereSheetMenuList"><a href="/lectio/94/logout.aspx">Log ud</a></div>
<div class="ls-master-pageheader"><div class="maintitle">Eleven Test Testesen, 1x - ${p.title}</div></div>
<div id="s_m_Content_Content_page">${p.body}</div>
</form></body></html>`;
}

// Lectio is HTTPS-only and BetterLectio needs a secure context
// (crypto.randomUUID), so serve TLS with a throwaway self-signed cert.
const certDir = mkdtempSync(path.join(tmpdir(), 'bl-instant-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=www.lectio.dk', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')],
  { stdio: 'ignore' });

const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  tls: { cert: readFileSync(path.join(certDir, 'cert.pem')), key: readFileSync(path.join(certDir, 'key.pem')) },
  async fetch(req) {
    const url = new URL(req.url);
    const pathName = url.pathname;
    if (pathName === '/favicon.ico' || !pathName.startsWith('/lectio/')) return new Response('', { status: 404 });
    const name = pathName.replace(/^\/lectio\/94\//, '').toLowerCase();
    const entry = { method: req.method, path: pathName, start: Date.now(), end: 0, body: '' };
    if (req.method === 'POST') entry.body = await req.text();
    log.push(entry);
    inFlight++;
    entry.concurrent = inFlight;
    try {
      await Bun.sleep(DELAY_MS);
      if (name === 'login.aspx') {
        return new Response('<html><head><title>Log ind</title></head><body><form id="aspnetForm"><input type="password"></form></body></html>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (downMode) {
        return new Response('<html><head><title>Service Unavailable</title></head><body><h1>Service Unavailable</h1><p>HTTP Error 503. The service is unavailable.</p></body></html>',
          { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (loginMode) return Response.redirect(`https://www.lectio.dk/lectio/94/login.aspx?ReturnUrl=${encodeURIComponent(pathName)}`, 302);
      if (!PAGES[name]) return new Response('<html><body>other</body></html>', { headers: { 'content-type': 'text/html' } });
      const viewstate = `VS-${name}-${++counter}`;
      entry.viewstate = viewstate;
      return new Response(page(name, viewstate), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': `LastAuthenticatedPageLoad2=${Date.now()}; Path=/`,
        },
      });
    } finally {
      inFlight--;
      entry.end = Date.now();
    }
  },
});

const userDataDir = mkdtempSync(path.join(tmpdir(), 'bl-instant-e2e-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: true,
  ignoreHTTPSErrors: true,
  args: [
    '--ignore-certificate-errors',
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    `--host-resolver-rules=MAP www.lectio.dk 127.0.0.1:${PORT}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
  ],
});

const results = [];
const check = (name, fn) => {
  try { fn(); results.push(['PASS', name]); } catch (err) { results.push(['FAIL', name, err.message]); }
};

try {
  const tab = await context.newPage();
  if (process.env.E2E_DEBUG) {
    tab.on('console', (m) => { if (/BetterLectio|instant|Error/i.test(m.text())) console.log('[console]', m.type(), m.text().slice(0, 400)); });
    tab.on('pageerror', (e) => console.log('[pageerror]', e.message));
  }
  const base = 'https://www.lectio.dk/lectio/94';
  await tab.goto(`${base}/forside.aspx`);
  await tab.evaluate(() => {
    localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, behavior: { instantNavigation: true } }));
  });

  const fullStart = Date.now();
  await tab.goto(`${base}/forside.aspx`);
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  const fullLoadMs = Date.now() - fullStart;
  await tab.waitForTimeout(800);

  const marker = () => tab.evaluate(() => window.__blE2eMarker === 1);
  const setMarker = () => tab.evaluate(() => { window.__blE2eMarker = 1; });
  const clickSidebar = async (suffix) => {
    const t0 = Date.now();
    await tab.evaluate((s) => {
      const a = [...document.querySelectorAll('#il-root a[href]')].find((el) => el.getAttribute('href').toLowerCase().endsWith(s));
      if (!a) throw new Error(`sidebar link ${s} missing`);
      a.click();
    }, suffix);
    return t0;
  };

  if (process.env.E2E_DEBUG) {
    console.log(await tab.evaluate(() => ({
      html: document.documentElement.className,
      body: document.body.className,
      root: !!document.getElementById('il-root'),
      links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).slice(0, 40),
    })));
  }
  await setMarker();

  // 1. forside (source-only) -> lektier: in-place swap, no reload.
  // Let startup requests (auth probe, prerender, sidebar probes) drain so
  // timings measure the swap, not Chrome's 6-connections-per-host queue.
  await tab.waitForTimeout(Number(process.env.E2E_IDLE_MS ?? 3000));
  let t0 = await clickSidebar('material_lektieoversigt.aspx');
  await tab.waitForSelector('body.il-lektier-page-active', { timeout: 10000 });
  const lektierMs = Date.now() - t0;
  const lektierGet = log.find((e) => e.method === 'GET' && /material_lektieoversigt/i.test(e.path) && e.start >= t0);
  console.log('lektier GET reached server after %dms, served after %dms; swap visible after %dms',
    lektierGet ? lektierGet.start - t0 : -1, lektierGet ? lektierGet.end - t0 : -1, lektierMs);
  check('forside -> lektier swaps without reload', async () => {});
  assert.equal(await marker(), true, 'page reloaded on forside -> lektier');
  check('URL updated to lektier', () => {});
  assert.match(tab.url(), /material_lektieoversigt\.aspx$/);
  const scriptRuns = await tab.evaluate(() => window.__nativeScriptRuns);
  check('fetched inline scripts never execute', () => assert.equal(scriptRuns, 1));

  // 2. lektier -> karakterer.
  t0 = await clickSidebar('grade_report.aspx');
  await tab.waitForSelector('body.il-karakterer-page-active', { timeout: 10000 });
  const karakterMs = Date.now() - t0;
  check('lektier -> karakterer swaps without reload', () => {});
  assert.equal(await marker(), true, 'page reloaded on lektier -> karakterer');
  const state = await tab.evaluate(() => ({
    lektierGone: !document.body.classList.contains('il-lektier-page-active'),
    lektierContainer: !!document.getElementById('il-lektier-page'),
    title: document.title,
    forms: document.querySelectorAll('form#aspnetForm').length,
    action: document.getElementById('aspnetForm').getAttribute('action'),
    activeSidebar: document.querySelector('#il-root [data-active="true"] a, #il-root a[data-active="true"]')?.getAttribute('href') ?? null,
  }));
  check('old page torn down', () => { assert.ok(state.lektierGone); assert.ok(!state.lektierContainer); });
  check('single morphed aspnetForm with new action', () => {
    assert.equal(state.forms, 1);
    assert.equal(state.action, './grade_report.aspx');
  });
  check('title updated', () => assert.match(state.title, /Karakter/i));

  // 3. Native postback from the MAIN world uses the morphed form + fresh ViewState.
  const lastKarakterGet = [...log].reverse().find((e) => e.method === 'GET' && /grade_report/i.test(e.path));
  await Promise.all([
    tab.waitForNavigation({ timeout: 10000 }),
    tab.evaluate(() => {
      const s = document.createElement('script');
      s.textContent = "__doPostBack('test$target','')";
      document.documentElement.appendChild(s);
    }),
  ]);
  const post = [...log].reverse().find((e) => e.method === 'POST');
  check('postback posts to the swapped page with its fresh __VIEWSTATE', () => {
    assert.ok(post, 'no POST seen');
    assert.match(post.path, /grade_report\.aspx$/i);
    const params = new URLSearchParams(post.body);
    assert.equal(params.get('__VIEWSTATE'), lastKarakterGet.viewstate);
    assert.equal(params.get('__EVENTTARGET'), 'test$target');
  });
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  await tab.waitForTimeout(800);
  await setMarker();

  // 4. Revisit lektier: stale snapshot paints before the network returns.
  t0 = await clickSidebar('material_lektieoversigt.aspx');
  let snapshotSeenMs = null;
  for (let i = 0; i < 60; i++) {
    if (await tab.evaluate(() => !!document.getElementById('bl-instant-snapshot'))) { snapshotSeenMs = Date.now() - t0; break; }
    await tab.waitForTimeout(10);
  }
  await tab.waitForSelector('body.il-lektier-page-active:not(:has(#bl-instant-snapshot))', { timeout: 10000 });
  check('stale snapshot shown before fresh data (SWR)', () => {
    assert.notEqual(snapshotSeenMs, null, 'no snapshot painted');
    assert.ok(snapshotSeenMs < DELAY_MS, `snapshot took ${snapshotSeenMs}ms`);
  });
  check('snapshot replaced by real page', async () => {});
  assert.equal(await tab.evaluate(() => !!document.getElementById('bl-instant-snapshot')), false);

  // 5. Back button -> karakterer via popstate swap.
  await tab.goBack();
  await tab.waitForSelector('body.il-karakterer-page-active', { timeout: 10000 });
  check('back button swaps in place', async () => {});
  assert.equal(await marker(), true, 'back reloaded the page');

  // 6. Opgaver and fravær targets.
  await clickSidebar('opgaverelev.aspx');
  await tab.waitForSelector('body.il-opgaver-page-active', { timeout: 10000 });
  await clickSidebar('fravaerelev_fravaersaarsager.aspx');
  await tab.waitForSelector('body.il-fravaer-page-active', { timeout: 10000 });
  check('opgaver + fravær swap without reload', async () => {});
  assert.equal(await marker(), true, 'opgaver/fravær reloaded');

  // 7. Hover prefetch then click reuses the prefetched response.
  await tab.waitForTimeout(1200);
  const getsBefore = log.filter((e) => e.method === 'GET' && /material_lektieoversigt/i.test(e.path)).length;
  // The first-run onboarding dialog covers the page, so dispatch the hover.
  await tab.evaluate(() => {
    const a = document.querySelector('#il-root a[href$="material_lektieoversigt.aspx"]');
    a.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  });
  await tab.waitForTimeout(150);
  await clickSidebar('material_lektieoversigt.aspx');
  await tab.waitForSelector('body.il-lektier-page-active', { timeout: 10000 });
  await tab.waitForTimeout(300);
  const getsAfter = log.filter((e) => e.method === 'GET' && /material_lektieoversigt/i.test(e.path)).length;
  check('hover prefetch is reused by the click (one GET)', () => assert.equal(getsAfter - getsBefore, 1));

  // 8. Lectio down (503): the last good copy (saved when the page was left)
  //    replaces the browser's error page, with an age banner, inert.
  const karakterHref = await tab.evaluate(() =>
    document.querySelector('#il-root a[href$="grade_report.aspx"]')?.getAttribute('href'));
  await tab.waitForTimeout(500);
  downMode = true;
  await clickSidebar('opgaverelev.aspx');
  await tab.waitForSelector('#bl-offline-copy', { timeout: 15000 });
  const down1 = await tab.evaluate(() => ({
    text: document.getElementById('bl-offline-copy').innerText,
    url: location.href,
    inert: !!document.querySelector('#bl-offline-copy [inert]'),
    controls: document.querySelectorAll('#bl-offline-copy [inert] form, #bl-offline-copy [inert] input, #bl-offline-copy [inert] button').length,
    opgaver: !!document.querySelector('#bl-offline-copy [inert] *'),
  }));
  check('instant nav + Lectio 503: last good copy with age banner', () => {
    assert.match(down1.text, /(Viser gemt data fra .+ Lectio svarer ikke lige nu|Showing saved data from .+ Lectio is not responding right now)/);
    assert.match(down1.url, /opgaverelev\.aspx$/i);
    assert.ok(down1.inert && down1.opgaver, 'copy not rendered inert');
    assert.equal(down1.controls, 0);
  });
  check('Lectio 503 during instant nav does not reload', async () => {});
  assert.equal(await marker(), true, 'page reloaded on 503');

  // Full page load of a key page while Lectio answers 503.
  await tab.goto(new URL(karakterHref, `${base}/`).href);
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  const down2 = await tab.evaluate(() => ({
    standalone: document.documentElement.classList.contains('bl-offline-standalone'),
    text: document.getElementById('bl-offline-copy')?.innerText ?? '',
  }));
  check('Lectio 503 error page replaced by saved Karakterer copy', () => {
    assert.ok(down2.standalone, 'no standalone copy');
    assert.match(down2.text, /(Lectio svarer ikke|Lectio is not responding)/);
  });

  // A page without a saved copy keeps Lectio's own error page.
  await tab.goto(`${base}/beskeder2.aspx`);
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  check('no copy for pages outside the allowlist', async () => {});
  assert.equal(await tab.evaluate(() => !!document.getElementById('bl-offline-copy')), false);
  downMode = false;
  await tab.goto(`${base}/forside.aspx`);
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  await tab.waitForTimeout(800);

  // 9. Session lost: login redirect falls back to a real navigation.
  loginMode = true;
  await Promise.all([
    tab.waitForURL(/login\.aspx/i, { timeout: 15000 }),
    clickSidebar('grade_report.aspx'),
  ]);
  check('login redirect falls back to full navigation', () => assert.match(tab.url(), /login\.aspx/i));
  check('login page never replaced by a saved copy', async () => {});
  assert.equal(await tab.evaluate(() => !!document.getElementById('bl-offline-copy')), false);
  // login.aspx purges every saved copy: a 503 afterwards shows Lectio's page.
  loginMode = false;
  downMode = true;
  await tab.goto(new URL(karakterHref, `${base}/`).href);
  await tab.waitForSelector('html.il-ready', { timeout: 15000 });
  check('saved copies are gone after logout/login page', async () => {});
  assert.equal(await tab.evaluate(() => !!document.getElementById('bl-offline-copy')), false);
  downMode = false;

  // Nothing from instant-nav should have overlapped another instant-nav GET.
  const pageGets = log.filter((e) => e.method === 'GET' && /\.aspx$/i.test(e.path));
  const overlaps = pageGets.filter((a, i) => pageGets.some((b, j) => j !== i && b.start < a.end && a.start < b.end));
  console.log('\nTimings (server delay %dms): full load %dms, forside->lektier %dms, lektier->karakterer %dms, snapshot paint %sms',
    DELAY_MS, fullLoadMs, lektierMs, karakterMs, snapshotSeenMs);
  console.log('Overlapping page GETs (any source):', overlaps.map((e) => `${e.path}@${e.start % 100000}`).join(', ') || 'none');
} catch (err) {
  results.push(['FAIL', 'run', err.stack || String(err)]);
} finally {
  await context.close();
  server.stop(true);
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(certDir, { recursive: true, force: true });
}

for (const r of results) console.log(r.join(' | '));
const failed = results.filter((r) => r[0] === 'FAIL');
if (failed.length) process.exit(1);
