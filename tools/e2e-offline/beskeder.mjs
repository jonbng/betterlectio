// Offline browser harness for Beskeder. Nothing reaches lectio.dk (or any
// other host): DNS for every host maps to NOTFOUND, and every request is
// answered by a mock Lectio state machine from local fixtures or aborted.
//
// Usage (after a build; heavy-wrapped on shared machines):
//   bun run build
//   node tools/e2e-offline/beskeder.mjs [scenario|all]
//
// Fixtures are private real Lectio HTML and are never committed. Point the
// harness at them with env vars (defaults are the owner's local paths):
//   BL_FIXTURE_LIST     Dec 2026 list page (beskeder2.html)
//   BL_FIXTURE_DIR      dir with beskeder2-compose.html, beskeder2-threadview.html,
//                       beskeder2-compose-with-recipient.html
// Missing fixtures → the harness exits 0 with "skipped".
//
// The mock records every request. Scenarios assert exact request sequences,
// above all the number of POSTs.

import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXT = process.env.EXT || join(ROOT, '.output/chrome-mv3');
const OUT = process.env.OUT || join(tmpdir(), 'bl-e2e-beskeder');
const LIST = process.env.BL_FIXTURE_LIST || '/home/jonathan/code/betterlectio/plan/fixtures-private/live-2026-12-12/beskeder2.html';
const DIR = process.env.BL_FIXTURE_DIR || '/home/jonathan/code/betterlectio/extension/lectio-html/lectio/94';

const files = {
  list: LIST,
  compose: join(DIR, 'beskeder2-compose.html'),
  composeWithRecipient: join(DIR, 'beskeder2-compose-with-recipient.html'),
  thread: join(DIR, 'beskeder2-threadview.html'),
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

const fx = Object.fromEntries(Object.entries(files).map(([k, p]) => [k, readFileSync(p, 'utf8')]));
const SCHOOL = '94';
const BASE = `https://www.lectio.dk/lectio/${SCHOOL}/beskeder2.aspx`;
const THREAD_ID = '76896476427';

// ── Mock Lectio ────────────────────────────────────────────────────────

/**
 * The state machine. `mock.hooks` lets a scenario override the answer for a
 * matching POST (e.g. a hanging Send). Returns { html } or { hang: true } or null.
 */
function createMock() {
  const mock = {
    requests: [],
    hooks: [],
    answer(method, url, body) {
      const u = new URL(url);
      if (!u.pathname.toLowerCase().endsWith('/beskeder2.aspx')) return null;
      const params = new URLSearchParams(body || '');
      const target = params.get('__EVENTTARGET') || '';
      const arg = params.get('__EVENTARGUMENT') || '';
      for (const hook of mock.hooks) {
        const out = hook({ method, url: u, target, arg, params });
        if (out) return out;
      }
      if (method === 'GET') {
        const type = u.searchParams.get('type');
        if (type === 'visbesked') return { html: fx.thread };
        if (type === 'nybesked') return { html: u.searchParams.get('sendids') ? fx.composeWithRecipient : fx.compose };
        return { html: fx.list };
      }
      if (/NewMessageLnk$/.test(target)) return { html: fx.compose };
      if (/AddRecipientBtn$/.test(target)) return { html: fx.composeWithRecipient };
      if (target === '__Page' && /\$LB2\$_MC_\$_/.test(arg)) return { html: fx.thread };
      if (/SendMessageBtn$/.test(target)) return { html: fx.thread };
      if (/ListGridSelectionTree$/.test(target)) return { html: fx.list };
      return { html: fx.list };
    },
    posts() {
      return mock.requests.filter((r) => r.method === 'POST');
    },
    documentGets() {
      return mock.requests.filter((r) => r.method === 'GET' && r.lectioPage);
    },
    reset() {
      mock.requests.length = 0;
      mock.hooks.length = 0;
    },
  };
  return mock;
}

// ── Browser ────────────────────────────────────────────────────────────

async function launch(width, mock) {
  const profile = join(OUT, `profile-${width}-${Date.now()}`);
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width, height: 900 },
    locale: 'da-DK',
    serviceWorkers: 'allow',
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      // Belt and braces: even an escaped request cannot resolve any host.
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
      localStorage.setItem('il-welcome-popup-seen-v1', 'true');
      localStorage.setItem('bl-whats-new-v1', JSON.stringify({ lastSeenVersion: '99.0.0', at: new Date().toISOString() }));
      localStorage.setItem('bl-rating-prompt-v1', JSON.stringify({ answered: 'later', at: new Date().toISOString() }));
    } catch { /* ignore */ }
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('chrome-extension://') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    let host = '';
    try { host = new URL(url).hostname; } catch { /* ignore */ }
    if (!(host === 'lectio.dk' || host.endsWith('.lectio.dk'))) return route.abort();
    const body = req.postData() || '';
    const params = new URLSearchParams(body);
    const isPage = /\/beskeder2\.aspx/i.test(url);
    mock.requests.push({
      method: req.method(),
      url: url.replace(/^https:\/\/www\.lectio\.dk/, ''),
      target: req.method() === 'POST' ? params.get('__EVENTTARGET') : null,
      arg: req.method() === 'POST' ? params.get('__EVENTARGUMENT') : null,
      frame: req.frame()?.parentFrame() ? 'iframe' : 'top',
      type: req.resourceType(),
      lectioPage: isPage,
      body: req.method() === 'POST' ? body : null,
      at: Date.now(),
    });
    const answer = mock.answer(req.method(), url, body);
    if (answer?.hang) return; // never answered: the client's own timeout decides
    if (answer?.html) return route.fulfill({ status: answer.status || 200, contentType: 'text/html; charset=utf-8', body: answer.html });
    if (/\.css(\?|$)/i.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (/\.js(\?|$)/i.test(url)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '' });
  });
  const page = context.pages()[0] || (await context.newPage());
  return { context, page };
}

async function settle(page, ms = 2500) {
  await page.waitForTimeout(ms);
}

// ── Assertions ─────────────────────────────────────────────────────────

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function describeRequests(list) {
  return list.map((r) => `${r.method} ${r.url}${r.target ? ` [${r.target.split('$').pop()}${r.arg ? `:${r.arg}` : ''}]` : ''} (${r.frame})`).join(' | ');
}

// ── Scenarios ──────────────────────────────────────────────────────────

const scenarios = {};

/** Ny besked → GET ?type=nybesked, zero POSTs, compose rendered. */
async function newMessageFrom(label, startUrl, clickLocator, width = 1440) {
  const mock = createMock();
  const { context, page } = await launch(width, mock);
  try {
    await page.goto(startUrl);
    await settle(page);
    mock.reset();
    const button = clickLocator(page);
    await button.first().click({ timeout: 5000 });
    await page.waitForURL(/type=nybesked/, { timeout: 8000 }).catch(() => {});
    await settle(page, 2000);
    const posts = mock.posts();
    const composeGet = mock.documentGets().some((r) => /type=nybesked/.test(r.url));
    const composeShown = await page.locator('#il-beskeder-compose, [data-bl-compose]').count();
    check(`Ny besked from ${label}: GET ?type=nybesked`, composeGet, describeRequests(mock.documentGets()));
    check(`Ny besked from ${label}: zero POSTs`, posts.length === 0, describeRequests(posts));
    check(`Ny besked from ${label}: compose shown`, composeShown > 0);
  } finally {
    await context.close();
  }
}

scenarios['new-message'] = async () => {
  await newMessageFrom('list header', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'));
  await newMessageFrom('folder rail', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-chat-rail] button', { hasText: /Ny besked/ }));
  await newMessageFrom('thread page', `${BASE}?type=visbesked&id=${THREAD_ID}`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'));
  await newMessageFrom('compose page', `${BASE}?type=nybesked`, (p) => p.locator('[data-bl-chat-rail] button', { hasText: /Ny besked/ }));
  await newMessageFrom('thread page, single pane', `${BASE}?type=visbesked&id=${THREAD_ID}`, (p) => p.locator('[data-bl-back-to-list] [data-bl-new-message]'), 1000);
};

/** Folder click on thread/compose pages is a GET of ?mappeid=. */
async function folderFrom(label, startUrl) {
  const mock = createMock();
  const { context, page } = await launch(1440, mock);
  try {
    await page.goto(startUrl);
    await settle(page);
    mock.reset();
    await page.locator('[data-bl-chat-rail] button', { hasText: /Sendte/ }).first().click({ timeout: 5000 });
    await page.waitForURL(/mappeid=-80/, { timeout: 8000 }).catch(() => {});
    await settle(page, 1500);
    const get = mock.documentGets().some((r) => /mappeid=-80/.test(r.url));
    check(`folder switch from ${label}: GET ?mappeid=-80`, get, describeRequests(mock.documentGets()));
    check(`folder switch from ${label}: zero POSTs`, mock.posts().length === 0, describeRequests(mock.posts()));
  } finally {
    await context.close();
  }
}

scenarios.folder = async () => {
  await folderFrom('thread page', `${BASE}?type=visbesked&id=${THREAD_ID}`);
  await folderFrom('compose page', `${BASE}?type=nybesked`);
};

/** Layout: 1000 px window → single pane with "← Beskeder"; 1280 px → list + conversation. */
scenarios.layout = async () => {
  for (const width of [1000, 1280]) {
    const mock = createMock();
    const { context, page } = await launch(width, mock);
    try {
      await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
      await settle(page);
      const back = await page.locator('[data-bl-back-to-list]').isVisible().catch(() => false);
      const list = await page.locator('[data-bl-chat-list]').isVisible().catch(() => false);
      const main = await page.locator('[data-bl-chat-main]').isVisible().catch(() => false);
      const newMessage = await page.locator('[data-bl-new-message]:visible').count();
      await page.screenshot({ path: join(OUT, `thread-${width}.png`) });
      if (width === 1000) {
        check('1000 px thread: "← Beskeder" visible', back);
        check('1000 px thread: a visible "Ny besked"', newMessage > 0);
      } else {
        check('1280 px thread: list and conversation both visible', list && main, `list=${list} main=${main}`);
        check('1280 px thread: a visible "Ny besked"', newMessage > 0);
      }
    } finally {
      await context.close();
    }
  }
};

// ── Run ────────────────────────────────────────────────────────────────

const wanted = process.argv[2] || 'all';
const names = wanted === 'all' ? Object.keys(scenarios) : wanted.split(',');
for (const name of names) {
  if (!scenarios[name]) {
    console.error(`unknown scenario ${name}; known: ${Object.keys(scenarios).join(', ')}`);
    process.exit(2);
  }
  console.log(`\n── ${name}`);
  try {
    await scenarios[name]();
  } catch (err) {
    check(`${name} ran`, false, String(err?.message || err).slice(0, 3000));
  }
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots and results: ${OUT}`);
process.exit(failed.length ? 1 : 0);
