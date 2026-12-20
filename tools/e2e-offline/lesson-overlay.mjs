// Offline browser harness for the lesson overlay's load-error states. Nothing
// reaches lectio.dk (or any other host): DNS for every host maps to NOTFOUND,
// every request is answered from local fixtures or aborted, and every non-GET
// is aborted and fails the run.
//
// Usage (after a build; heavy-wrapped on shared machines):
//   bun run build
//   node tools/e2e-offline/lesson-overlay.mjs [scenario|all]
//
// Scenarios:
//   offline      browser offline: URL unchanged, offline card, back online -> lesson
//   unavailable  503: URL unchanged, unavailable card, Prøv igen after a 200 -> lesson
//   reachable    network error while Lectio's forside answers: unavailable card
//   openlink     503 card: clicking Åbn i Lectio navigates the page to the lesson
//   login        login page answer: overlay closes and the page navigates (one GET, no retry)
//   dark         offline card in dark mode (screenshot only)
//
// Fixtures are private real Lectio HTML and are never committed. Point the
// harness at them with BL_FIXTURE_DIR (dir with SkemaNy.html, forside.html,
// aktivitetforside2.html). Missing fixtures -> exit 0 with "skipped".
// Screenshots go to OUT (default: a temp dir).

import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXT = process.env.EXT || join(ROOT, '.output/chrome-mv3');
const OUT = process.env.OUT || join(tmpdir(), 'bl-e2e-lesson-overlay');
const DIR = process.env.BL_FIXTURE_DIR || '/home/jonathan/code/betterlectio/plan/fixtures-private/live-2026-12-12';
const CSS = process.env.BL_FIXTURE_CSS || join(ROOT, 'lectio-html/lectio-css.css');

const files = {
  skema: join(DIR, 'SkemaNy.html'),
  forside: join(DIR, 'forside.html'),
  aktivitet: join(DIR, 'aktivitetforside2.html'),
};
for (const [name, path] of Object.entries(files)) {
  if (!existsSync(path)) {
    console.log(`skipped: fixture ${name} missing (${path})`);
    process.exit(0);
  }
}
if (!existsSync(join(EXT, 'manifest.json'))) {
  console.error(`No build at ${EXT}. Run \`bun run build\` first.`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const fx = Object.fromEntries(Object.entries(files).map(([k, p]) => [k, readFileSync(p)]));
const css = existsSync(CSS) ? readFileSync(CSS) : '';
const LOGIN = `<!DOCTYPE html><html><head><title>Lectio – Log ind</title></head><body>
<form method="post" action="./login.aspx?prevurl=aktivitet%2faktivitetforside2.aspx" id="aspnetForm">
<input name="m$Content$username" id="m_Content_username" type="text">
<input name="m$Content$password" id="m_Content_password" type="password">
</form></body></html>`;
const ERROR_503 = '<!DOCTYPE html><html><head><title>Service Unavailable</title></head><body><h1>Service Unavailable</h1></body></html>';

const SCHOOL = '94';
const L = (p) => `https://www.lectio.dk/lectio/${SCHOOL}/${p}`;
const SKEMA = L('SkemaNy.aspx');
const ACTIVITY = L('aktivitet/aktivitetforside2.aspx?absid=73311001234&prevurl=SkemaNy.aspx');

// ── Mock Lectio ────────────────────────────────────────────────────────
/** How the aktivitetforside2 GET is answered: ok | network | 503 | login. */
let activityMode = 'ok';
let activityGets = 0;
/** Routed requests bypass Playwright's offline emulation, so the mock drops them too. */
let netOffline = false;
const writes = [];
const blocked = [];

async function handle(route) {
  const req = route.request();
  let u;
  try { u = new URL(req.url()); } catch { return route.abort('blockedbyclient'); }
  if (u.protocol === 'chrome-extension:' || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
  if (!/(^|\.)lectio\.dk$/i.test(u.hostname)) { blocked.push(`${req.method()} ${u.hostname}`); return route.abort('blockedbyclient'); }
  if (req.method() !== 'GET' && req.method() !== 'HEAD') { writes.push(`${req.method()} ${u.pathname}`); return route.abort('blockedbyclient'); }
  if (netOffline) return route.abort('internetdisconnected');
  const path = u.pathname.toLowerCase();
  if (path.endsWith('.css')) return route.fulfill({ status: 200, contentType: 'text/css', body: css });
  if (path.endsWith('.js') || path.endsWith('.axd')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  const html = (body, status = 200) => route.fulfill({ status, contentType: 'text/html; charset=utf-8', body });
  const p = path.replace(/^\/lectio\/\d+\//, '');
  if (p === 'aktivitet/aktivitetforside2.aspx') {
    activityGets++;
    if (activityMode === 'network') return route.abort('connectionfailed');
    if (activityMode === '503') return html(ERROR_503, 503);
    if (activityMode === 'login') return html(LOGIN);
    return html(fx.aktivitet);
  }
  if (p === 'skemany.aspx') return html(fx.skema);
  if (p === 'forside.aspx') return html(fx.forside);
  if (path.endsWith('.aspx')) return html('<!doctype html><title>fixture missing</title>', 404);
  return route.fulfill({ status: 404, body: '' });
}

// ── Helpers ────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`);
}
const OVERLAY = '[role="dialog"][aria-labelledby="activity-detail-title"]';
const ERROR_CARD = (kind) => `[data-bl-activity-load-error="${kind}"]`;
const LESSON_HEADER = `${OVERLAY} header #activity-detail-title`;

async function ready(page) {
  await page.waitForFunction(() => document.documentElement.classList.contains('il-ready') || !!document.querySelector('#il-root'), null, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
}

async function openSkema(page) {
  activityMode = 'ok';
  await page.goto(SKEMA, { waitUntil: 'domcontentloaded' });
  await ready(page);
  // Close anything modal left from first run.
  await page.keyboard.press('Escape').catch(() => {});
}

/** Click an injected link to the lesson; the content script turns it into the overlay. */
async function openLesson(page) {
  await page.evaluate((href) => {
    document.querySelector('#bl-e2e-lesson-link')?.remove();
    const a = document.createElement('a');
    a.id = 'bl-e2e-lesson-link';
    a.href = href;
    a.textContent = 'Lektion';
    a.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;background:#fff;padding:4px';
    document.body.appendChild(a);
  }, ACTIVITY);
  await page.click('#bl-e2e-lesson-link');
}

async function setOffline(context, offline) {
  netOffline = offline;
  await context.setOffline(offline);
}

async function shot(page, name) {
  await sleep(600); // let the open animation finish
  await page.screenshot({ path: join(OUT, `${name}.png`) }).catch((e) => console.log(`shot fail ${name}: ${e}`));
}

// ── Scenarios ──────────────────────────────────────────────────────────
const scenarios = {
  async offline(page, context) {
    await openSkema(page);
    const before = page.url();
    await setOffline(context, true);
    await openLesson(page);
    const card = await page.waitForSelector(ERROR_CARD('offline'), { timeout: 15000 }).catch(() => null);
    check('offline: offline card shows', !!card);
    check('offline: URL unchanged', page.url() === before, page.url());
    const text = card ? await card.innerText() : '';
    check('offline: copy', text.includes('Lektionen kunne ikke hentes') && text.includes('Du er offline'), text.replace(/\s+/g, ' '));
    const link = await page.$(`${ERROR_CARD('offline')} a[href*="aktivitetforside2.aspx"]`);
    check('offline: Åbn i Lectio links to the lesson', !!link && (await link.innerText()).includes('Åbn i Lectio'));
    await shot(page, 'lesson-overlay-offline');
    activityGets = 0;
    await setOffline(context, false);
    const lesson = await page.waitForSelector(LESSON_HEADER, { timeout: 15000 }).catch(() => null);
    check('offline: back online renders the lesson', !!lesson);
    check('offline: the online event retried once', activityGets === 1, `gets=${activityGets}`);
    check('offline: URL still unchanged', page.url() === before, page.url());
    await shot(page, 'lesson-overlay-offline-recovered');
  },

  async unavailable(page) {
    await openSkema(page);
    const before = page.url();
    activityMode = '503';
    activityGets = 0;
    await openLesson(page);
    const card = await page.waitForSelector(ERROR_CARD('unavailable'), { timeout: 15000 }).catch(() => null);
    check('503: unavailable card shows', !!card);
    check('503: URL unchanged', page.url() === before, page.url());
    const text = card ? await card.innerText() : '';
    check('503: copy', text.includes('Lectio svarer ikke lige nu'), text.replace(/\s+/g, ' '));
    check('503: one GET, no automatic retry', activityGets === 1, `gets=${activityGets}`);
    await shot(page, 'lesson-overlay-503');
    activityMode = 'ok';
    await page.click(`${ERROR_CARD('unavailable')} button:has-text("Prøv igen")`);
    const lesson = await page.waitForSelector(LESSON_HEADER, { timeout: 15000 }).catch(() => null);
    check('503: Prøv igen renders the lesson', !!lesson);
    check('503: URL still unchanged', page.url() === before, page.url());
    await shot(page, 'lesson-overlay-503-retried');
  },

  async reachable(page) {
    await openSkema(page);
    const before = page.url();
    activityMode = 'network';
    await openLesson(page);
    const card = await page.waitForSelector(ERROR_CARD('unavailable'), { timeout: 20000 }).catch(() => null);
    check('reachable: network error with Lectio up shows the unavailable card', !!card);
    check('reachable: URL unchanged', page.url() === before, page.url());
    await shot(page, 'lesson-overlay-network-reachable');
    activityMode = 'ok';
  },

  async openlink(page) {
    await openSkema(page);
    const before = page.url();
    activityMode = '503';
    await openLesson(page);
    const card = await page.waitForSelector(ERROR_CARD('unavailable'), { timeout: 15000 }).catch(() => null);
    check('openlink: unavailable card shows', !!card);
    const sel = `${ERROR_CARD('unavailable')} a[href*="aktivitetforside2.aspx"]`;
    const link = await page.$(sel);
    check('openlink: link opts out of the activity modal', !!link && (await link.getAttribute('data-no-activity-modal')) === 'true');
    // Lectio is back by the time the user clicks: the real page should load.
    activityMode = 'ok';
    activityGets = 0;
    const navigated = link
      ? await Promise.all([
          page.waitForURL((u) => u.href !== before && /aktivitetforside2\.aspx/i.test(u.pathname) && u.searchParams.get('absid') === '73311001234', { timeout: 15000 }).then(() => true).catch(() => false),
          page.click(sel),
        ]).then(([ok]) => ok)
      : false;
    check('openlink: Åbn i Lectio navigates the page to the lesson', navigated, page.url());
    check('openlink: the lesson document was requested', activityGets >= 1, `gets=${activityGets}`);
    await shot(page, 'lesson-overlay-openlink-navigated');
  },

  async login(page) {
    await openSkema(page);
    activityMode = 'login';
    activityGets = 0;
    await openLesson(page);
    const navigated = await page.waitForURL(/aktivitetforside2\.aspx/i, { timeout: 15000 }).then(() => true).catch(() => false);
    check('login: page navigates to the lesson URL', navigated, page.url());
    await sleep(1000);
    // One overlay GET + the real navigation's document GET; never a retry loop.
    check('login: no retry (≤ 2 GETs)', activityGets <= 2, `gets=${activityGets}`);
    await shot(page, 'lesson-overlay-login-navigated');
    activityMode = 'ok';
  },

  async dark(page, context) {
    const set = (dark) => page.evaluate((d) => {
      try {
        const raw = localStorage.getItem('bl-feature-settings');
        const s = raw ? JSON.parse(raw) : { version: 1 };
        s.visual = { ...(s.visual || {}), darkMode: d };
        localStorage.setItem('bl-feature-settings', JSON.stringify(s));
      } catch { /* ignore */ }
    }, dark);
    await set(true);
    await openSkema(page);
    check('dark: html has .dark', await page.evaluate(() => document.documentElement.classList.contains('dark')));
    await setOffline(context, true);
    await openLesson(page);
    const card = await page.waitForSelector(ERROR_CARD('offline'), { timeout: 15000 }).catch(() => null);
    check('dark: offline card shows', !!card);
    await shot(page, 'lesson-overlay-offline-dark');
    await setOffline(context, false);
    await page.keyboard.press('Escape').catch(() => {});
    await set(false);
  },
};

// ── Run ────────────────────────────────────────────────────────────────
const which = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : Object.keys(scenarios);
const PROFILE = join(tmpdir(), `bl-e2e-lesson-overlay-${process.pid}`);
const context = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium', headless: true, viewport: { width: 1440, height: 900 }, locale: 'da-DK', timezoneId: 'Europe/Copenhagen',
  args: [
    `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
    '--disable-features=Prerender2,PrefetchProxy,SpeculationRulesPrefetchFuture,NoStatePrefetchHoldback',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
});
await context.route('**/*', handle);
try {
  if (!context.serviceWorkers()[0]) await context.waitForEvent('serviceworker', { timeout: 20000 }).catch(() => {});
  const page = await context.newPage();
  for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // First run: dismiss onboarding/tour so they never cover the overlay.
  await page.goto(L('forside.aspx'), { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.evaluate(() => {
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-tour-v1', JSON.stringify({ status: 'done', step: 'finish', completed: [], updatedAt: new Date().toISOString() }));
  });
  for (const name of which) {
    if (!scenarios[name]) { console.log(`unknown scenario ${name}`); continue; }
    console.log(`── ${name}`);
    try { await scenarios[name](page, context); } catch (e) { check(`${name}: ran`, false, String(e).slice(0, 300)); }
    await setOffline(context, false).catch(() => {});
  }
  check('no writes to Lectio', writes.length === 0, writes.join(', '));
  check('no requests outside lectio.dk mock', true, blocked.length ? `${new Set(blocked).size} blocked (aborted locally)` : '');
  if (errors.length) console.log('page errors:', errors.slice(0, 10));
} finally {
  await context.close().catch(() => {});
  rmSync(PROFILE, { recursive: true, force: true });
}
console.log(`shots: ${OUT}`);
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
