// Offline browser harness for Beskeder. Nothing reaches lectio.dk (or any
// other host): DNS for every host maps to NOTFOUND, and every request is
// answered by a mock Lectio state machine from local fixtures or aborted.
//
// Usage (after a build; heavy-wrapped on shared machines):
//   bun run build
//   node tools/e2e-offline/beskeder.mjs [scenario|all]
//
// Scenarios: new-message, folder, parent-folder, deeplink, layout, send,
// send-reload, send-timeout, reply, mutated, native-flow, states, polish,
// narrow, bulk, thread-switch, dark, open-scroll, offline.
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
/** Lectio's login page: what a folder/compose GET answers once the session is gone. */
fx.login = `<!DOCTYPE html><html><head><title>Lectio – Log ind</title></head><body>
<form method="post" action="./login.aspx?prevurl=beskeder2.aspx" id="aspnetForm">
<input name="m$Content$username" id="m_Content_username" type="text">
<input name="m$Content$password" id="m_Content_password" type="password">
</form></body></html>`;

/** Synthetic recipient directory (DropDown.aspx bc*): Lectio's raw titles, "(k)" markers included. */
const DROPDOWN = {
  bcstudent: [
    ['Anna Bang-Olsen(k) (2y 04)', 'S90001', null, null, null, null, null, '2y 04', 'Anna Bang-Olsen'],
    ['Annika Holm (1x 11)', 'S90002', null, null, null, null, null, '1x 11', 'Annika Holm'],
  ],
  bcteacher: [['Hanne Andersen (HA)', 'T90003', null, null, null, null, null, 'HA', 'Hanne Andersen']],
  bchold: [],
  bcgroup: [],
};

const SCHOOL = '94';
const BASE = `https://www.lectio.dk/lectio/${SCHOOL}/beskeder2.aspx`;
const THREAD_ID = '76896476427';

// ── Mock Lectio ────────────────────────────────────────────────────────

/** The compose fixture with Lectio's AddRecipientBtn removed (a form we do not expect). */
const composeMutated = fx.composeWithRecipient.replace(/<a[^>]*id="[^"]*_AddRecipientBtn"[^>]*>[\s\S]*?<\/a>/, '');

/**
 * The state machine, keyed on the query (GET) and __EVENTTARGET (POST).
 * `mock.hooks` lets a scenario override the answer for a matching request.
 * An answer is { html, status?, delayMs? } or { hang: true } or { abort: true }.
 */
function createMock() {
  const mock = {
    requests: [],
    hooks: [],
    /** mappeid → answer, for folder GETs (states/polish scenarios). */
    folders: {},
    answer(method, url, body) {
      const u = new URL(url);
      if (/\/cache\/DropDown\.aspx$/i.test(u.pathname)) {
        const type = u.searchParams.get('type') || '';
        return { json: JSON.stringify({ key: type, isReducedDataSet: false, items: DROPDOWN[type] || [] }) };
      }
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
        const folder = u.searchParams.get('mappeid');
        if (folder && mock.folders[folder]) return mock.folders[folder];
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
    sendPosts() {
      return mock.requests.filter((r) => r.method === 'POST' && /SendMessageBtn$/.test(r.target || ''));
    },
    documentGets() {
      return mock.requests.filter((r) => r.method === 'GET' && r.lectioPage);
    },
    reset() {
      mock.requests.length = 0;
      mock.hooks.length = 0;
      mock.folders = {};
    },
  };
  return mock;
}

// ── Browser ────────────────────────────────────────────────────────────

// Google Chrome ignores --load-extension, so with BL_CHROME=1 (no Playwright
// Chromium on the machine) the build is loaded over CDP instead.
const SYSTEM_CHROME = process.env.BL_CHROME === '1';

async function launch(width, mock, localStorageItems = {}) {
  const profile = join(OUT, `profile-${width}-${Date.now()}`);
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: SYSTEM_CHROME ? 'chrome' : 'chromium',
    ignoreDefaultArgs: SYSTEM_CHROME ? ['--disable-extensions'] : [],
    headless: true,
    viewport: { width, height: 900 },
    locale: 'da-DK',
    serviceWorkers: 'allow',
    args: [
      ...(SYSTEM_CHROME
        ? ['--enable-unsafe-extension-debugging']
        : [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]),
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      // Belt and braces: even an escaped request cannot resolve any host.
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  if (SYSTEM_CHROME) {
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked', { path: EXT });
    await new Promise((r) => setTimeout(r, 1000));
  }
  await context.addInitScript((items) => {
    try {
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
      localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
      localStorage.setItem('il-welcome-popup-seen-v1', 'true');
      localStorage.setItem('bl-whats-new-v1', JSON.stringify({ lastSeenVersion: '99.0.0', at: new Date().toISOString() }));
      localStorage.setItem('bl-rating-prompt-v1', JSON.stringify({ answered: 'later', at: new Date().toISOString() }));
    } catch { /* ignore */ }
  }, localStorageItems);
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
    if (answer?.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
    if (answer?.abort) return route.abort('connectionreset');
    if (answer?.html) return route.fulfill({ status: answer.status || 200, contentType: 'text/html; charset=utf-8', body: answer.html });
    if (answer?.json) return route.fulfill({ status: 200, contentType: 'application/json', body: answer.json });
    if (answer?.status) return route.fulfill({ status: answer.status, contentType: 'text/plain', body: '' });
    if (/\.css(\?|$)/i.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (/\.js(\?|$)/i.test(url)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '' });
  });
  // The first tab opened before loadUnpacked and can miss content scripts.
  const page = (!SYSTEM_CHROME && context.pages()[0]) || (await context.newPage());
  if (process.env.BL_DEBUG) {
    page.on('console', (m) => console.log('  console:', m.text().slice(0, 200)));
    page.on('pageerror', (e) => console.log('  pageerror:', e.message.slice(0, 200)));
  }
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

async function waitForQuery(page, re, timeout = 8000) {
  await page.waitForFunction((src) => new RegExp(src).test(window.location.search), re.source, { timeout }).catch(() => {});
}

async function withPage(width, fn, localStorageItems) {
  const mock = createMock();
  const { context, page } = await launch(width, mock, localStorageItems);
  try {
    await fn(page, mock);
  } finally {
    await context.close();
  }
}

/** Ny besked → GET ?type=nybesked, zero POSTs, compose rendered. */
async function newMessageFrom(label, startUrl, clickLocator, width = 1440) {
  await withPage(width, async (page, mock) => {
    await page.goto(startUrl);
    await settle(page);
    mock.reset();
    await clickLocator(page).first().click({ timeout: 5000 });
    await waitForQuery(page, /type=nybesked/);
    await page.locator('[data-bl-compose-pane]').first().waitFor({ timeout: 8000 }).catch(() => {});
    await settle(page, 1200);
    const posts = mock.posts();
    const composeGet = mock.documentGets().some((r) => /type=nybesked/.test(r.url));
    const composeShown = await page.locator('[data-bl-compose-pane] #bl-compose-subject').count();
    check(`Ny besked from ${label}: GET ?type=nybesked`, composeGet, describeRequests(mock.documentGets()));
    check(`Ny besked from ${label}: zero POSTs`, posts.length === 0, describeRequests(posts));
    check(`Ny besked from ${label}: compose shown`, composeShown > 0);
  });
}

/** The one visible "Ny besked" (the rail's at ≥ 1100 px shell, else the list header's). */
const visibleNewMessage = (page) => page.locator('[data-bl-new-message]:visible');

scenarios['new-message'] = async () => {
  // 1280 px window: no rail, so the list header carries "Ny besked".
  await newMessageFrom('list header', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'), 1280);
  await newMessageFrom('folder rail', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-chat-rail] button', { hasText: /Ny besked/ }));
  await newMessageFrom('thread page', `${BASE}?type=visbesked&id=${THREAD_ID}`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'), 1280);
  await newMessageFrom('compose page', `${BASE}?type=nybesked`, (p) => p.locator('[data-bl-chat-rail] button', { hasText: /Ny besked/ }));
  await newMessageFrom('thread page, single pane', `${BASE}?type=visbesked&id=${THREAD_ID}`, (p) => p.locator('[data-bl-back-to-list] [data-bl-new-message]'), 1000);
};

/** Folder click on thread/compose pages is a GET of ?mappeid= (and never a postback). */
async function folderFrom(label, startUrl) {
  await withPage(1440, async (page, mock) => {
    await page.goto(startUrl);
    await settle(page);
    mock.reset();
    await page.locator('[data-bl-chat-rail] [data-bl-folder="-80"]').first().click({ timeout: 5000 });
    await waitForQuery(page, /mappeid=-80/);
    await settle(page, 1500);
    const get = mock.documentGets().some((r) => /mappeid=-80/.test(r.url));
    check(`folder switch from ${label}: GET ?mappeid=-80`, get, describeRequests(mock.documentGets()));
    check(`folder switch from ${label}: zero POSTs`, mock.posts().length === 0, describeRequests(mock.posts()));
  });
}

scenarios.folder = async () => {
  await folderFrom('list page', `${BASE}?mappeid=-70`);
  await folderFrom('thread page', `${BASE}?type=visbesked&id=${THREAD_ID}`);
  await folderFrom('compose page', `${BASE}?type=nybesked`);
};

/** Parent folders (Hold, Indbyggede grupper, Egne grupper): the label selects. */
scenarios['parent-folder'] = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const parent = page.locator('[data-bl-chat-rail] li:has(> div > button[aria-expanded]) > div > button[data-bl-folder]').first();
    const count = await parent.count();
    if (!count) { check('parent folder present in fixture', false); return; }
    const id = await parent.getAttribute('data-bl-folder');
    mock.reset();
    await parent.click();
    await waitForQuery(page, new RegExp(`mappeid=${id}`));
    await settle(page, 1200);
    check(`parent folder ${id}: GET ?mappeid=${id}`, mock.documentGets().some((r) => r.url.includes(`mappeid=${id}`)), describeRequests(mock.documentGets()));
    check(`parent folder ${id}: zero POSTs`, mock.posts().length === 0, describeRequests(mock.posts()));
  });
};

/** A deep link to a thread shows a live list next to it (background GET of the folder). */
scenarios.deeplink = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
    await settle(page, 3500);
    const rows = await page.locator('[data-bl-thread-list] li a[href*="visbesked"]').count();
    check('deep link: list GET ?mappeid=', mock.documentGets().some((r) => /mappeid=/.test(r.url)), describeRequests(mock.documentGets()));
    check('deep link: live list rows shown next to the thread', rows > 0, `rows=${rows}`);
    check('deep link: zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
    await page.screenshot({ path: join(OUT, 'deeplink-1440.png') });
  });
};

/** Layout: 1000 px window → single pane with "← Beskeder"; 1280 px → list + conversation. */
scenarios.layout = async () => {
  for (const width of [1000, 1280]) {
    await withPage(width, async (page) => {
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
    });
  }
};

/** Fill subject and body of the open compose pane. */
async function fillCompose(page, subject, body) {
  const subjectBox = page.locator('#bl-compose-subject');
  await subjectBox.waitFor({ timeout: 8000 });
  await subjectBox.fill(subject);
  const editor = page.locator('[data-bl-compose-editor] [contenteditable="true"]');
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type(body);
  await page.waitForTimeout(300);
}

const COMPOSE_WITH_RECIPIENT = `${BASE}?type=nybesked&sendids=T123`;

/** Exactly one Send POST under double-click and Ctrl+Enter spam. */
scenarios.send = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(COMPOSE_WITH_RECIPIENT);
    await settle(page);
    await fillCompose(page, 'Offline prøve', 'Hej, dette er en test');
    await page.evaluate(() => document.getElementById('il-original-content')?.style.setProperty('display', 'none'));
    await page.screenshot({ path: join(OUT, 'compose-1440.png') });
    mock.reset();
    mock.hooks.push(({ method, target }) => (method === 'POST' && /SendMessageBtn$/.test(target) ? { html: fx.thread, delayMs: 1500 } : null));
    await page.locator('[data-bl-send]').dblclick();
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Control+Enter'); await page.waitForTimeout(80); }
    await settle(page, 3500);
    const sends = mock.sendPosts();
    check('send: exactly one Send POST under double-click + Ctrl+Enter spam', sends.length === 1, describeRequests(mock.posts()));
    const body = sends[0]?.body ? new URLSearchParams(sends[0].body) : null;
    const viewstate = !!body && (body.has('__VIEWSTATEX') || body.has('__VIEWSTATE'));
    check('send: full form posted (ViewState present)', viewstate);
    check('send: lands on Sendte (GET ?mappeid=-80)', mock.documentGets().some((r) => /mappeid=-80/.test(r.url)), describeRequests(mock.documentGets()));
    check('send: no other POSTs', mock.posts().length === 1, describeRequests(mock.posts()));
  });
};

/** A reload while the Send POST hangs: the next Send reads Sendte first and posts nothing. */
scenarios['send-reload'] = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(COMPOSE_WITH_RECIPIENT);
    await settle(page);
    await fillCompose(page, 'Reload prøve', 'Samme besked to gange');
    mock.reset();
    mock.hooks.push(({ method, target }) => (method === 'POST' && /SendMessageBtn$/.test(target) ? { hang: true } : null));
    await page.locator('[data-bl-send]').click();
    await page.waitForTimeout(800);
    await page.reload();
    await settle(page);
    await fillCompose(page, 'Reload prøve', 'Samme besked to gange');
    const before = mock.requests.length;
    await page.locator('[data-bl-send]').click();
    await settle(page, 3000);
    const after = mock.requests.slice(before);
    const firstPost = after.findIndex((r) => r.method === 'POST');
    const sentGet = after.findIndex((r) => r.method === 'GET' && /mappeid=-80/.test(r.url));
    check('send-reload: exactly one Send POST in total', mock.sendPosts().length === 1, describeRequests(mock.posts()));
    check('send-reload: next Send GETs Sendte before any POST', sentGet >= 0 && (firstPost < 0 || sentGet < firstPost), describeRequests(after));
    const unsure = await page.locator('[data-bl-notice="warning"]').count();
    check('send-reload: "ikke sikre" shown with Tjek igen / Send alligevel', unsure > 0);
  });
};

/** Send fails without an answer → outbox unknown → verification GET before any further POST. */
scenarios['send-timeout'] = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(COMPOSE_WITH_RECIPIENT);
    await settle(page);
    await fillCompose(page, 'Timeout prøve', 'Kom den frem?');
    mock.reset();
    mock.hooks.push(({ method, target }) => (method === 'POST' && /SendMessageBtn$/.test(target) ? { abort: true } : null));
    await page.locator('[data-bl-send]').click();
    await settle(page, 4000);
    const first = mock.requests.slice();
    check('send-timeout: one Send POST, then a GET of Sendte', mock.sendPosts().length === 1 && first.some((r) => r.method === 'GET' && /mappeid=-80/.test(r.url)), describeRequests(first));
    const outbox = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bl-beskeder-outbox')).map((k) => localStorage.getItem(k)).join(''));
    check('send-timeout: outbox entry is "unknown"', /"state":"unknown"/.test(outbox));
    const before = mock.requests.length;
    await page.locator('[data-bl-send]').click();
    await settle(page, 2500);
    const next = mock.requests.slice(before);
    const firstPost = next.findIndex((r) => r.method === 'POST');
    const sentGet = next.findIndex((r) => r.method === 'GET' && /mappeid=-80/.test(r.url));
    check('send-timeout: next Send GETs Sendte before any POST', sentGet >= 0 && firstPost < 0, describeRequests(next));
    // [Send alligevel] needs a second click, then posts exactly once.
    mock.hooks.length = 0;
    const anyway = page.locator('[data-bl-notice] button', { hasText: /Send alligevel|Klik igen/ });
    await anyway.click();
    await page.waitForTimeout(300);
    check('send-timeout: first "Send alligevel" click posts nothing', mock.sendPosts().length === 1);
    await page.locator('[data-bl-notice] button', { hasText: /Klik igen/ }).click();
    await settle(page, 2500);
    check('send-timeout: second click posts exactly once', mock.sendPosts().length === 2, describeRequests(mock.posts()));
  });
};

/** Reply in a thread: exactly one Send POST under Ctrl+Enter spam. */
scenarios.reply = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
    await settle(page);
    const editor = page.locator('[data-bl-reply-composer] [contenteditable="true"]');
    if (!(await editor.count())) { check('reply: composer shown', false); return; }
    await editor.click();
    await page.keyboard.type('Tak for beskeden');
    mock.reset();
    mock.hooks.push(({ method, target }) => (method === 'POST' && /SendMessageBtn$/.test(target) ? { html: fx.thread, delayMs: 1200 } : null));
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Control+Enter'); await page.waitForTimeout(60); }
    await settle(page, 4000);
    check('reply: exactly one Send POST under Ctrl+Enter spam', mock.sendPosts().length === 1, describeRequests(mock.posts()));
  });
};

/** A compose form without AddRecipientBtn: nothing is posted, the fallback is shown. */
scenarios.mutated = async () => {
  // Opened in the app: our pane refuses to post and offers Lectio.
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    mock.reset();
    mock.hooks.push(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'nybesked' ? { html: composeMutated } : null));
    await visibleNewMessage(page).first().click();
    await page.locator('[data-bl-compose-pane] #bl-compose-subject').waitFor({ timeout: 8000 }).catch(() => {});
    await settle(page, 1000);
    const fallback = await page.locator('[data-bl-notice]', { hasText: /ser anderledes ud end forventet/ }).count();
    const writeInLectio = await page.locator('[data-bl-compose-pane] button', { hasText: /Skriv i Lectio/ }).count();
    await page.locator('#bl-compose-subject').fill('Burde ikke sendes').catch(() => {});
    await page.locator('[data-bl-send]').click({ force: true }).catch(() => {});
    await page.keyboard.press('Control+Enter');
    await settle(page, 1500);
    check('mutated compose (in app): fallback notice shown', fallback > 0);
    check('mutated compose (in app): "Skriv i Lectio" offered', writeInLectio > 0);
    check('mutated compose (in app): zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
    await page.screenshot({ path: join(OUT, 'mutated-compose.png') });
  });
  // Landed on directly: the redesign steps aside and Lectio's own page shows.
  await withPage(1440, async (page, mock) => {
    mock.hooks.push(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'nybesked' ? { html: composeMutated } : null));
    await page.goto(COMPOSE_WITH_RECIPIENT);
    await settle(page);
    const ours = await page.locator('[data-bl-compose-pane]').count();
    check('mutated compose (page load): our compose is not shown (native Lectio instead)', ours === 0);
    check('mutated compose (page load): zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
  });
};

/** Native Lectio's postback, as Lectio's own __doPostBack would submit it. */
async function nativePostback(page, target) {
  await Promise.all([
    page.waitForNavigation({ timeout: 10000 }).catch(() => {}),
    page.evaluate((t) => {
      const form = document.getElementById('aspnetForm');
      const field = (name) => {
        let el = form.querySelector(`input[name="${name}"]`);
        if (!el) { el = document.createElement('input'); el.type = 'hidden'; el.name = name; form.appendChild(el); }
        return el;
      };
      field('__EVENTTARGET').value = t;
      field('__EVENTARGUMENT').value = '';
      HTMLFormElement.prototype.submit.call(form);
    }, target),
  ]);
}

/**
 * "Skriv i Lectio" / "Åbn i Lectio" stay native for the whole flow: the
 * answer to a native postback (add recipient, Besvar) never mounts the app.
 */
scenarios['native-flow'] = async () => {
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    mock.hooks.push(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'nybesked' ? { html: composeMutated } : null));
    await visibleNewMessage(page).first().click();
    await page.locator('[data-bl-compose-pane] button', { hasText: /Skriv i Lectio/ }).first().waitFor({ timeout: 8000 }).catch(() => {});
    await Promise.all([
      page.waitForNavigation({ timeout: 10000 }).catch(() => {}),
      page.locator('[data-bl-compose-pane] button', { hasText: /Skriv i Lectio/ }).first().click(),
    ]);
    await settle(page);
    check('native flow: "Skriv i Lectio" shows Lectio\'s compose', (await page.locator('[data-bl-compose-pane]').count()) === 0);
    mock.reset();
    // The postback answer is a compose form we could handle: still native.
    await nativePostback(page, 's$m$Content$Content$MessageThreadCtrl$AddRecipientBtn');
    await settle(page);
    check('native flow: add-recipient postback was sent natively', mock.posts().some((r) => /AddRecipientBtn$/.test(r.target || '')), describeRequests(mock.posts()));
    check('native flow: compose stays native after the postback', (await page.locator('[data-bl-compose-pane]').count()) === 0);
    check('native flow: no fresh compose GET (recipients kept)', !mock.documentGets().some((r) => /type=nybesked/.test(r.url)), describeRequests(mock.documentGets()));
  });
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
    await settle(page);
    await page.locator('[data-bl-chat-main] button[aria-label="Flere handlinger"]').first().click().catch(() => {});
    await Promise.all([
      page.waitForNavigation({ timeout: 10000 }).catch(() => {}),
      page.locator('[role="menu"] >> text=Åbn i Lectio').first().click().catch(() => {}),
    ]);
    await settle(page);
    check('native flow: "Åbn i Lectio" shows Lectio\'s thread', (await page.locator('[data-bl-reply-composer]').count()) === 0);
    mock.reset();
    mock.hooks.push(({ method, target }) => (method === 'POST' && /ReplyThreadBtn$/.test(target) ? { html: fx.thread } : null));
    await nativePostback(page, 's$m$Content$Content$MessageThreadCtrl$ReplyThreadBtn');
    await settle(page);
    check('native flow: Besvar postback answer stays native', (await page.locator('[data-bl-chat-main]').count()) === 0, describeRequests(mock.requests));
    // Leaving the flow with a GET brings the redesign back.
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    check('native flow: a folder GET ends the flow', (await page.locator('[data-bl-thread-list]').count()) > 0);
  });
};

// ── Polish checks (screenshot review, Dec 2026) ────────────────────────

/** Every Send POST in these scenarios is aborted and counted; there must be none. */
function abortSends(mock) {
  mock.hooks.push(({ method, target }) => (method === 'POST' && /SendMessageBtn$/.test(target) ? { abort: true } : null));
}

/** A list doc for another folder, built in the browser from the list fixture. */
async function folderDoc(page, folderId, { empty = false, sent = false } = {}) {
  return page.evaluate(({ html, folderId, empty, sent }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('.TreeNode.selectedFolder').forEach((a) => a.classList.remove('selectedFolder'));
    const node = doc.querySelector(`[lec-node-id="${folderId}"]`);
    const title = node?.querySelector(':scope > .TreeNode-container .TreeNode-title')?.textContent?.trim() || '';
    node?.querySelector(':scope > .TreeNode-container .TreeNode')?.classList.add('selectedFolder');
    const label = doc.querySelector('[id$="_MessageFolderLabel"]');
    if (label && title) label.textContent = title;
    const table = doc.querySelector('[id$="_threadGV_ctl00"]') || doc.querySelector('[id$="threadGV"]');
    if (table) {
      const rows = Array.from(table.querySelectorAll(':scope > tbody > tr, :scope > tr')).slice(1);
      if (empty) rows.forEach((r) => r.remove());
      if (sent) {
        const me = 'Testa Testesen(k) (2v 18)';
        rows.forEach((r, i) => {
          if (i % 3 !== 0) { r.remove(); return; }
          r.classList.remove('unread');
          const tds = r.querySelectorAll(':scope > td');
          [4, 5].forEach((n) => { const sp = tds[n]?.querySelector('span'); if (sp) { sp.title = me; sp.textContent = me; } });
          const mob = r.querySelector('.message-list-thread-from span');
          if (mob) { mob.title = me; mob.textContent = me; }
        });
      }
    }
    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }, { html: fx.list, folderId, empty, sent });
}

/** Header facts of the list pane: count line text, filter chips present. */
async function listHeader(page) {
  return page.evaluate(() => ({
    count: document.querySelector('[data-bl-count-line]')?.textContent?.trim() || '',
    chips: !!document.querySelector('[data-bl-filter-chips]'),
    state: document.querySelector('[data-bl-thread-list] [data-bl-pane-state]')?.getAttribute('data-bl-pane-state') || '',
    text: document.querySelector('[data-bl-thread-list]')?.textContent || '',
    titleTop: Math.round(document.querySelector('[data-bl-thread-list] h1')?.getBoundingClientRect().top ?? -1),
    headerHeight: Math.round(document.querySelector('[data-bl-list-header]')?.getBoundingClientRect().height ?? -1),
    search: !!document.querySelector('[data-bl-thread-list] input[type="search"]'),
    emptyPane: document.querySelector('[data-bl-empty-pane]')?.getAttribute('data-bl-empty-pane') || '',
    paneText: document.querySelector('[data-bl-chat-main]')?.textContent || '',
  }));
}

/** WCAG contrast of an element's text on its own background, colours resolved through a canvas (handles oklch). */
async function textContrast(page, selector) {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const ctx = document.createElement('canvas').getContext('2d');
    const rgb = (color) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3); };
    const lum = ([r, g, b]) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const cs = getComputedStyle(el);
    const a = lum(rgb(cs.color));
    const b = lum(rgb(cs.backgroundColor));
    return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
  }, selector);
}

/** Folder answered by a login page, by HTTP 500, or empty: each says what happened, without "0 tråde" or chips. */
scenarios.states = async () => {
  const cases = [
    ['session lost', () => ({ html: fx.login }), 'session'],
    ['HTTP 500', () => ({ status: 500 }), 'error'],
    ['empty folder', null, 'empty'],
  ];
  for (const [label, answer, state] of cases) {
    await withPage(1440, async (page, mock) => {
      abortSends(mock);
      await page.goto(`${BASE}?mappeid=-70`);
      await settle(page);
      const before = await listHeader(page);
      mock.folders['-80'] = answer ? answer() : { html: await folderDoc(page, '-80', { empty: true }) };
      await page.locator('[data-bl-chat-rail] [data-bl-folder="-80"]').first().click({ timeout: 5000 });
      await settle(page, 3500);
      const h = await listHeader(page);
      check(`${label}: list state "${state}"`, h.state === state, `state=${h.state}`);
      check(`${label}: no "0 tråde" header`, !/\b0 tråde\b/.test(h.count), h.count);
      check(`${label}: no filter chips`, !h.chips);
      check(`${label}: folder title at the same height as in a full folder`, h.titleTop === before.titleTop, `${h.titleTop} vs ${before.titleTop}`);
      check(`${label}: no search box`, state === 'empty' ? !h.search : true);
      check(`${label}: empty pane says "${state}", not "Vælg en tråd"`, h.emptyPane === state && !/Vælg en tråd/.test(h.paneText), `${h.emptyPane}: ${h.paneText.trim().slice(0, 120)}`);
      await page.screenshot({ path: join(OUT, `state-${state}.png`) });
      if (state === 'session') {
        check('session lost: says "Du er blevet logget ud af Lectio"', /Du er blevet logget ud af Lectio/.test(h.text));
        const logIn = page.locator('[data-bl-log-in]');
        check('session lost: "Log ind igen" button', (await logIn.count()) === 1);
        check('session lost: no "Prøv igen" (that cannot help)', !/Prøv igen/.test(h.text));
        mock.requests.length = 0;
        await Promise.all([page.waitForNavigation({ timeout: 10000 }).catch(() => {}), logIn.click()]);
        await settle(page, 1500);
        const top = mock.requests.filter((r) => r.type === 'document' && r.frame === 'top');
        check('session lost: "Log ind igen" is one plain GET of the folder', top.length >= 1 && top[0].method === 'GET' && /mappeid=-80/.test(top[0].url), describeRequests(top));
      }
      if (state === 'error') check('HTTP 500: not called a logout', !/logget ud/.test(h.text));
      check(`${label}: zero POSTs`, mock.posts().length === 0, describeRequests(mock.posts()));
    });
  }
  // Alle slettede, empty: trash icon, heading without a period, no search box.
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    mock.folders['-60'] = { html: await folderDoc(page, '-60', { empty: true }) };
    await page.locator('[data-bl-chat-rail] [data-bl-folder="-60"]').first().click({ timeout: 5000 });
    await settle(page, 3000);
    const facts = await page.evaluate(() => {
      const block = document.querySelector('[data-bl-thread-list] [data-bl-pane-state="empty"]');
      return {
        icon: block?.querySelector('svg')?.getAttribute('class') || '',
        heading: block?.querySelector('p')?.textContent?.trim() || '',
        search: !!document.querySelector('[data-bl-thread-list] input[type="search"]'),
      };
    });
    check('Alle slettede empty: trash icon', /lucide-trash/.test(facts.icon), facts.icon);
    check('Alle slettede empty: heading without a period', !!facts.heading && !/\.$/.test(facts.heading), facts.heading);
    check('Alle slettede empty: no search box', !facts.search);
    await page.screenshot({ path: join(OUT, 'state-deleted-empty.png') });
  });
  // Compose answered by the login page: truthful copy (nothing was typed) and a blue primary button.
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    mock.hooks.push(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'nybesked' ? { html: fx.login } : null));
    await visibleNewMessage(page).first().click({ timeout: 5000 });
    await settle(page, 3500);
    const notice = await page.locator('[data-bl-chat-main] [data-bl-pane-state="session"]').first().textContent().catch(() => '');
    check('compose session lost: the same logged-out block as the list', /Du er blevet logget ud af Lectio/.test(notice || '') && (await page.locator('[data-bl-chat-main] [data-bl-log-in]').count()) === 1, notice || '');
    check('compose session lost: does not claim text was saved', !/gemt/.test(notice || ''), notice || '');
    check('compose session lost: no red banner', (await page.locator('[data-bl-chat-main] [data-bl-notice="error"]').count()) === 0);
    const colours = await page.evaluate(() => ({
      primary: getComputedStyle(document.querySelector('[data-bl-chat-main] [data-bl-state-action="primary"]') || document.body).backgroundColor,
      brand: getComputedStyle(document.querySelector('[data-bl-chat-rail] [data-bl-new-message]') || document.body).backgroundColor,
    }));
    check('compose session lost: primary button is the app\'s blue', colours.primary === colours.brand, JSON.stringify(colours));
    check('compose session lost: zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
  });
};

/** One date format; Sendte leads with recipients; rows, bubbles, avatars, compose and recipients look right. */
scenarios.polish = async () => {
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page, 3500);
    const facts = await page.evaluate(() => {
      const list = document.querySelector('[data-bl-chat-list]');
      const h1 = document.querySelector('[data-bl-thread-list] h1');
      const count = document.querySelector('[data-bl-count-line]');
      const tops = Array.from(count?.children || []).map((el) => el.getBoundingClientRect().top);
      const folders = Array.from(document.querySelectorAll('[data-bl-chat-rail] [data-bl-folder-name]'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.textContent} (+${el.scrollWidth - el.clientWidth}px)`);
      return {
        listWidth: list?.getBoundingClientRect().width || 0,
        titleClipped: !!h1 && h1.scrollWidth > h1.clientWidth + 1,
        countOneLine: tops.length > 0 && tops.every((t) => Math.abs(t - tops[0]) < 2),
        countText: count?.textContent || '',
        clippedFolders: folders,
        dates: Array.from(document.querySelectorAll('[data-bl-row-date]')).map((el) => el.textContent.trim()),
      };
    });
    check('1440: list column ≥ 420 px', facts.listWidth >= 420, `width=${facts.listWidth}`);
    check('1440: folder title not truncated', !facts.titleClipped);
    check('1440: count line on one line', facts.countOneLine, facts.countText);
    check('1440: "1 ulæst", never "1 ulæste"', !/\b1 ulæste\b/.test(facts.countText), facts.countText);
    check('1440: folder rail names fit on one line', facts.clippedFolders.length === 0, facts.clippedFolders.join(', '));
    const dateRe = /^(\d{2}:\d{2}|I går|Mandag|Tirsdag|Onsdag|Torsdag|Fredag|Lørdag|Søndag|\d{1,2}\. [a-zæøå]{3}( \d{4})?)$/;
    const odd = facts.dates.filter((d) => !dateRe.test(d));
    check('list dates: one format for every row', facts.dates.length > 0 && odd.length === 0, odd.slice(0, 5).join(' | '));
    check('1440 list: exactly one visible "Ny besked"', (await visibleNewMessage(page).count()) === 1, `${await visibleNewMessage(page).count()}`);

    // Click a row: its hover toolbar and checkbox must not sit over the opened thread.
    const row = page.locator('[data-bl-thread-list] li a[href*="visbesked"]').first();
    await row.click();
    await settle(page, 2500);
    const reveal = await page.evaluate(() => {
      const li = document.querySelector('[data-bl-thread-list] li a[aria-current], [data-bl-thread-list] li[data-bl-row-suppressed]')?.closest('li');
      if (!li) return null;
      const op = (sel) => Number(getComputedStyle(li.querySelector(sel) || li).opacity);
      return { actions: op('[data-bl-row-actions]'), select: op('[data-bl-row-select]'), avatar: op('[data-bl-row-avatar]') };
    });
    check('row click: hover toolbar hidden over the open thread', !!reveal && reveal.actions === 0, JSON.stringify(reveal));
    check('row click: avatar stays an avatar (no checkbox)', !!reveal && reveal.select === 0 && reveal.avatar === 1, JSON.stringify(reveal));
    check('thread open: exactly one visible "Ny besked"', (await visibleNewMessage(page).count()) === 1);

    // The first visible message shows its sender/time line and a date band above it.
    const top = await page.evaluate(() => {
      const log = document.querySelector('[data-bl-thread-log]');
      if (!log) return null;
      const box = log.getBoundingClientRect();
      const group = Array.from(log.querySelectorAll('[data-bl-msg-group]')).find((g) => g.getBoundingClientRect().bottom > box.top + 1);
      const head = group?.querySelector('[data-bl-msg-head]')?.getBoundingClientRect();
      const day = Array.from(log.querySelectorAll('[data-bl-day]')).map((d) => d.getBoundingClientRect()).find((r) => r.top >= box.top - 1 && r.bottom <= (head?.top ?? box.top) + 1);
      return { head: !!head && head.top >= box.top - 1 && head.bottom <= box.bottom, day: !!day };
    });
    check('thread open: first visible message shows sender/time', !!top?.head, JSON.stringify(top));
    check('thread open: a date separator is visible above it', !!top?.day, JSON.stringify(top));

    // Composer: one border (toolbar is a flush strip), labelled icon buttons, distinct templates icon.
    const composer = await page.evaluate(() => {
      const bar = document.querySelector('[data-bl-reply-composer] [data-bl-editor-toolbar]');
      const cs = bar ? getComputedStyle(bar) : null;
      const btns = Array.from(document.querySelectorAll('[data-bl-reply-composer] [data-bl-templates-button], [data-bl-reply-composer] [data-bl-attach-button]'));
      return {
        toolbarBox: cs ? `${cs.borderTopWidth}/${cs.borderLeftWidth}/${cs.borderTopLeftRadius}` : null,
        labels: btns.map((b) => b.getAttribute('aria-label') || ''),
        tips: btns.map((b) => b.parentElement?.querySelector('[data-bl-icon-tip]')?.textContent || ''),
        templatesIcon: document.querySelector('[data-bl-reply-composer] [data-bl-templates-button] svg')?.getAttribute('class') || '',
      };
    });
    check('reply composer: toolbar has no box of its own', composer.toolbarBox === '0px/0px/0px', String(composer.toolbarBox));
    check('reply composer: icon buttons have aria-labels and visible tips', composer.labels.length === 2 && composer.labels.every(Boolean) && composer.tips.every(Boolean), JSON.stringify(composer));
    check('reply composer: Skabeloner icon is not FileText', !/lucide-file-text/.test(composer.templatesIcon), composer.templatesIcon);

    // Signature-only messages (the fixture's bodies are only "Sendt fra …") are never empty gaps.
    const quiet = await page.locator('[data-bl-quiet-bubble]').allTextContents();
    check('signature-only messages show quiet text, not empty bubbles', quiet.length > 0 && quiet.every((q) => /Sen(d)?t (fra|med|via)|tom besked/.test(q)), quiet.slice(0, 3).join(' | '));

    // Header avatar stack: initials readable (≤ 8 px overlap).
    const overlaps = await page.evaluate(() => {
      const kids = Array.from(document.querySelector('[data-bl-avatar-stack]')?.children || []).map((el) => el.getBoundingClientRect());
      return kids.slice(1).map((r, i) => kids[i].right - r.left);
    });
    check('thread header: avatar stack overlap ≤ 8 px', overlaps.every((o) => o <= 8), JSON.stringify(overlaps));
    await page.screenshot({ path: join(OUT, 'polish-thread-1440.png') });

    // Sendte: rows lead with the recipients.
    mock.folders['-80'] = { html: await folderDoc(page, '-80', { sent: true }) };
    await page.locator('[data-bl-chat-rail] [data-bl-folder="-80"]').first().click({ timeout: 5000 });
    await settle(page, 3000);
    const leads = await page.locator('[data-bl-row-lead]').allTextContents();
    check('Sendte: rows lead with "Til …"', leads.length > 0 && leads.every((l) => /^Til:? /.test(l)), leads.slice(0, 3).join(' | '));
    check('Sendte: own name is not the lead', !leads.some((l) => /Testa Testesen/.test(l)));
    await page.screenshot({ path: join(OUT, 'polish-sendte-1440.png') });

    // Kladder: same single entry point.
    await page.locator('[data-bl-chat-rail] [data-bl-folder="kladder"]').first().click();
    await settle(page, 1200);
    check('Kladder: exactly one visible "Ny besked"', (await visibleNewMessage(page).count()) === 1);
    const kladderText = await page.locator('[data-bl-kladder-list]').first().textContent();
    check('Kladder: Danish quotes, no straight quotes', /„Gem kladde“/.test(kladderText || '') && !/"/.test(kladderText || ''), (kladderText || '').slice(0, 160));
    const kladderPane = await page.locator('[data-bl-empty-pane]').first().getAttribute('data-bl-empty-pane').catch(() => '');
    check('Kladder empty: the pane does not say "Vælg en samtale"', kladderPane === 'empty', String(kladderPane));
  });

  // Compose: flat form, clean recipient names with class/initials as secondary text.
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?type=nybesked`);
    await settle(page, 3000);
    const border = await page.evaluate(() => getComputedStyle(document.querySelector('[data-bl-compose-form]') || document.body).borderTopWidth);
    check('compose: no card inside the pane (form has no border)', border === '0px', border);
    const footer = await page.evaluate(() => {
      const tpl = document.querySelector('[data-bl-compose-pane] [data-bl-templates-button] svg')?.getAttribute('class') || '';
      const draft = Array.from(document.querySelectorAll('[data-bl-compose-pane] button')).find((b) => /Gem kladde/.test(b.textContent || ''));
      const bar = document.querySelector('[data-bl-compose-editor] [data-bl-editor-toolbar]');
      return {
        tpl,
        draft: draft?.querySelector('svg')?.getAttribute('class') || '',
        label: document.querySelector('[data-bl-compose-pane] [data-bl-templates-button]')?.getAttribute('aria-label') || '',
        toolbar: bar ? getComputedStyle(bar).borderTopWidth : null,
      };
    });
    check('compose: Skabeloner and Gem kladde have different icons', !!footer.tpl && !!footer.draft && footer.tpl !== footer.draft, JSON.stringify(footer));
    check('compose: Skabeloner has an aria-label', footer.label === 'Skabeloner', footer.label);
    check('compose: editor toolbar has no box of its own', footer.toolbar === '0px', String(footer.toolbar));
    check('compose 1440: no single-pane back bar', (await page.locator('[data-bl-compose-pane] [data-bl-back-to-list]:visible').count()) === 0);
    const input = page.locator('[data-bl-recipient-field] input[role="combobox"]').first();
    await input.click();
    await input.type('ann', { delay: 40 });
    await settle(page, 1500);
    const names = await page.locator('[data-bl-recipient-name]').allTextContents();
    const details = await page.locator('[data-bl-recipient-detail]').allTextContents();
    check('recipient search: results shown', names.length > 0, names.join(' | '));
    check('recipient search: no "(k)" or parentheses in names', names.every((n) => !/[()]/.test(n)), names.join(' | '));
    check('recipient search: class as secondary text', details.some((d) => /2y 04/.test(d)), details.join(' | '));
    await page.screenshot({ path: join(OUT, 'polish-recipients-1440.png') });
    check('compose: zero Send POSTs', mock.sendPosts().length === 0, describeRequests(mock.posts()));
  });
};

/** 700 px window: the app sidebar steps aside so messages get the room; the menu button brings it back. */
scenarios.narrow = async () => {
  await withPage(700, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page, 3500);
    const geo = () => page.evaluate(() => {
      const side = document.querySelector('[data-slot="sidebar-container"]');
      const r = side?.getBoundingClientRect();
      return {
        sidebarShown: !!side && getComputedStyle(side).visibility !== 'hidden' && (r?.right || 0) > 0,
        list: document.querySelector('[data-bl-chat-list]')?.getBoundingClientRect().width || 0,
      };
    });
    const before = await geo();
    check('700: app sidebar collapsed', !before.sidebarShown);
    check('700: messages get ≥ 600 px', before.list >= 600, `list=${before.list}`);
    check('700 list: exactly one visible "Ny besked"', (await visibleNewMessage(page).count()) === 1);
    await page.screenshot({ path: join(OUT, 'narrow-list-700.png') });
    const toggle = page.locator('[data-bl-thread-list] [data-bl-sidebar-toggle]');
    check('700: menu button visible', await toggle.isVisible().catch(() => false));
    await toggle.click();
    await page.waitForTimeout(400);
    check('700: menu button opens the sidebar', (await geo()).sidebarShown);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    check('700: Escape closes it again', !(await geo()).sidebarShown);
    await page.locator('[data-bl-thread-list] li a[href*="visbesked"]').first().click();
    await settle(page, 2500);
    check('700 thread: exactly one visible "Ny besked"', (await visibleNewMessage(page).count()) === 1);
    await page.screenshot({ path: join(OUT, 'narrow-thread-700.png') });
    check('700: zero POSTs besides the thread open', mock.posts().every((r) => r.target === '__Page'), describeRequests(mock.posts()));
  });
  // Wide windows keep the sidebar.
  await withPage(1440, async (page) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const shown = await page.evaluate(() => {
      const side = document.querySelector('[data-slot="sidebar-container"]');
      return !!side && getComputedStyle(side).visibility !== 'hidden' && side.getBoundingClientRect().right > 0;
    });
    check('1440: app sidebar stays', shown);
    check('1440: no menu button', !(await page.locator('[data-bl-sidebar-toggle]:visible').count()));
  });
};

/**
 * The list fixture's rows in order ({ id, name } of each row checkbox) and,
 * with `dropFirst`, the same folder after its first row left it (opened
 * thread read in Ulæste): Lectio renumbers the positional checkbox names.
 */
async function listRows(page, { dropFirst = false } = {}) {
  return page.evaluate(({ html, dropFirst }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const table = doc.querySelector('[id$="_threadGV_ctl00"]') || doc.querySelector('[id$="threadGV"]');
    const idOf = (row) => (row.innerHTML.replace(/&#39;/g, "'").match(/(?:VIEWTHREAD_|\$LB2\$_MC_\$_|(?:UN)?FLAGMESSAGE_|(?:UN)?READMESSAGE_|(?:UN)?HIDEMESSAGE_)(\d+)/) || [])[1];
    const dataRows = () => Array.from(table?.querySelectorAll('tr') || []).filter((r) => r.querySelector('input[type="checkbox"][id$="_threadCB"]') && idOf(r));
    if (dropFirst && table) {
      const rows = dataRows();
      rows[0]?.remove();
      for (const r of rows.slice(1)) {
        r.innerHTML = r.innerHTML.replace(/threadGV([$_])ctl(\d+)([$_])/g, (_, a, n, b) => `threadGV${a}ctl${String(Number(n) - 1).padStart(2, '0')}${b}`);
      }
    }
    return {
      rows: dataRows().map((r) => ({ id: idOf(r), name: r.querySelector('input[id$="_threadCB"]').getAttribute('name') })),
      html: '<!DOCTYPE html>\n' + doc.documentElement.outerHTML,
    };
  }, { html: fx.list, dropFirst });
}

const rowLink = (page, id) => page.locator(`[data-bl-thread-list] li a[href*="id=${id}"]`).first();
const rowSelect = (page, id) => page.locator(`[data-bl-thread-list] li:has(a[href*="id=${id}"]) [data-bl-row-select]`).first();

/** Opens the bulk menu and picks its first action for the ticked threads. */
async function runFirstBulkAction(page) {
  await page.locator('[data-bl-thread-list] button[aria-label="Flere handlinger"]').first().click({ timeout: 5000 });
  const item = page.locator('xpath=//*[@data-bl-thread-list]//div[not(*) and contains(normalize-space(.), " valgt")]/following-sibling::button[1]').first();
  await item.click({ timeout: 5000 });
}

/**
 * Bulk action after opening a thread from the list (the list doc is used up):
 * the ticked threads are mapped to checkbox names on the fresh doc that is
 * posted, and a ticked thread that left the folder means nothing is posted.
 */
scenarios.bulk = async () => {
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const before = await listRows(page);
    const after = await listRows(page, { dropFirst: true });
    if (before.rows.length < 4) { check('bulk: list fixture has ≥ 4 rows', false, String(before.rows.length)); return; }
    const [first, second, third] = before.rows;
    await rowLink(page, first.id).click({ timeout: 5000 });
    await page.locator('[data-bl-thread-pane], [data-bl-chat-main]').first().waitFor({ timeout: 8000 }).catch(() => {});
    await settle(page, 1500);
    check('bulk: thread opened with the read-only open postback', mock.posts().some((r) => r.target === '__Page' && /\$LB2\$_MC_\$_/.test(r.arg || '')), describeRequests(mock.posts()));
    // From now on Lectio's folder no longer holds the opened thread.
    mock.folders['-70'] = { html: after.html };
    mock.requests.length = 0;
    await rowSelect(page, second.id).click({ force: true, timeout: 5000 });
    await rowSelect(page, third.id).click({ force: true, timeout: 5000 });
    await runFirstBulkAction(page);
    await settle(page, 2500);
    const gets = mock.documentGets().filter((r) => /mappeid=-70/.test(r.url));
    const bulkPosts = mock.posts().filter((r) => /MarkChkDD$/.test(r.target || ''));
    check('bulk: the used-up list is fetched again first', gets.length >= 1, describeRequests(mock.requests.filter((r) => r.lectioPage)));
    check('bulk: exactly one bulk POST', bulkPosts.length === 1, describeRequests(mock.posts()));
    const body = new URLSearchParams(bulkPosts[0]?.body || '');
    const want = after.rows.filter((r) => r.id === second.id || r.id === third.id).map((r) => r.name);
    const ticked = Array.from(body.keys()).filter((k) => /threadCB$/.test(k));
    check('bulk: posts the fresh doc\'s boxes for the ticked threads', want.length === 2 && want.every((n) => body.get(n) === 'on') && ticked.length === 2, `posted=${ticked.join(',')} want=${want.join(',')}`);
    check('bulk: the stale on-screen names are not what was posted', ticked.join(',') !== [second.name, third.name].join(','), ticked.join(','));
  });

  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const before = await listRows(page);
    const after = await listRows(page, { dropFirst: true });
    const [first, second] = before.rows;
    await rowLink(page, first.id).click({ timeout: 5000 });
    await settle(page, 2500);
    mock.folders['-70'] = { html: after.html };
    mock.requests.length = 0;
    // The opened thread is still on screen (used-up doc) and gets ticked too.
    await rowSelect(page, first.id).click({ force: true, timeout: 5000 });
    await rowSelect(page, second.id).click({ force: true, timeout: 5000 });
    await runFirstBulkAction(page);
    await settle(page, 2500);
    const text = await page.locator('[data-bl-thread-list]').first().textContent();
    check('bulk, thread left the folder: zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
    check('bulk, thread left the folder: says the list changed', /Listen har ændret sig/.test(text || ''));
    const stillTicked = await page.locator('[data-bl-thread-list] [data-bl-row-select] input:checked').count();
    check('bulk, thread left the folder: the ticked thread still there stays ticked', stillTicked === 1, String(stillTicked));
  });
};

/** The thread fixture as thread `id`: a visible marker in the subject and a hidden one in the form. */
function threadVariant(id) {
  return fx.thread
    .replace(/(class="message-thread-message-header"[^>]*>)/, `$1M${id} `)
    .replace(/(<form method="post"[^>]*id="aspnetForm"[^>]*>)/, `$1<input type="hidden" name="blThreadMarker" value="M${id}">`);
}

/** Every thread GET/open/postback answers with that thread's own variant; Send is held, then aborted. */
function perThreadMock(mock, { sendDelayMs = 2500 } = {}) {
  mock.hooks.push(({ method, url, target, arg, params }) => {
    if (method === 'GET' && url.searchParams.get('type') === 'visbesked') return { html: threadVariant(url.searchParams.get('id')) };
    if (method !== 'POST') return null;
    if (/SendMessageBtn$/.test(target)) return { abort: true, delayMs: sendDelayMs };
    const open = target === '__Page' && /\$LB2\$_MC_\$_(\d+)/.exec(arg);
    if (open) return { html: threadVariant(open[1]) };
    const marker = /^M(\d+)$/.exec(params.get('blThreadMarker') || '');
    if (marker) return { html: threadVariant(marker[1]) };
    return null;
  });
}

const paneSubject = async (page) => (await page.locator('[data-bl-thread-pane] header h2').first().textContent({ timeout: 3000 }).catch(() => '')) || '';

/**
 * A reply (or refresh) in thread A that settles after the student opened
 * thread B must not land in B's pane or cache, and B's next Send must post
 * B's form. Every Send POST is aborted.
 */
scenarios['thread-switch'] = async () => {
  await withPage(1440, async (page, mock) => {
    perThreadMock(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const { rows } = await listRows(page);
    if (rows.length < 2) { check('thread-switch: list fixture has ≥ 2 rows', false, String(rows.length)); return; }
    const [A, B] = rows.map((r) => r.id);
    await rowLink(page, A).click({ timeout: 5000 });
    await page.locator('[data-bl-reply-composer] [contenteditable="true"]').first().waitFor({ timeout: 8000 }).catch(() => {});
    await settle(page, 1200);
    check('thread-switch: thread A shown', (await paneSubject(page)).includes(`M${A}`), await paneSubject(page));

    // (1) Send in A, switch to B while the Send is still waiting for Lectio.
    const editor = page.locator('[data-bl-reply-composer] [contenteditable="true"]').first();
    await editor.click();
    await page.keyboard.type('Svar i tråd A');
    await page.waitForTimeout(800); // the editor syncs its text on a short debounce
    mock.requests.length = 0;
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(400);
    await rowLink(page, B).click({ timeout: 5000 });
    await settle(page, 6000); // A's Send aborts after 2.5 s, then its check-read settles
    const firstSend = mock.sendPosts()[0];
    check('thread-switch: A\'s Send posted A\'s form', new URLSearchParams(firstSend?.body || '').get('blThreadMarker') === `M${A}`, describeRequests(mock.posts()));
    const url = await page.evaluate(() => window.location.search);
    check('thread-switch: URL is thread B', url.includes(`id=${B}`), url);
    const subjectAfter = await paneSubject(page);
    check('thread-switch: B\'s pane still shows B after A\'s write settled', subjectAfter.includes(`M${B}`) && !subjectAfter.includes(`M${A}`), subjectAfter);
    await page.screenshot({ path: join(OUT, 'thread-switch-after-settle.png') });

    // (2) The next Send from B's pane posts B's form.
    const editorB = page.locator('[data-bl-reply-composer] [contenteditable="true"]').first();
    await editorB.click();
    await page.keyboard.type('Svar i tråd B');
    await page.waitForTimeout(800);
    mock.requests.length = 0;
    await page.keyboard.press('Control+Enter');
    await settle(page, 4000);
    const sends = mock.sendPosts();
    const posted = new URLSearchParams(sends[0]?.body || '').get('blThreadMarker');
    check('thread-switch: B\'s Send posts thread B\'s form', sends.length === 1 && posted === `M${B}`, `marker=${posted} ${describeRequests(mock.posts())}`);

    // (3) Reopening B from the cache (via A) still shows B.
    await rowLink(page, A).click({ timeout: 5000 });
    await settle(page, 1500);
    await rowLink(page, B).click({ timeout: 5000 });
    await settle(page, 300);
    const cached = await paneSubject(page);
    check('thread-switch: B reopened from cache shows B', cached.includes(`M${B}`) && !cached.includes(`M${A}`), cached);
  });

  // A manual refresh of A still in flight when B is opened.
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    const { rows } = await listRows(page);
    const [A, B] = rows.map((r) => r.id);
    perThreadMock(mock);
    // B first, so it is cached and opens instantly later (Lectio requests are serialized otherwise).
    await rowLink(page, B).click({ timeout: 5000 });
    await settle(page, 2000);
    await rowLink(page, A).click({ timeout: 5000 });
    await settle(page, 2000);
    mock.hooks.unshift(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'visbesked' && url.searchParams.get('id') === A
      ? { html: threadVariant(A), delayMs: 2500 } : null));
    mock.requests.length = 0;
    const clicked = await page.locator('button[aria-label="Opdatér tråden"]:visible').first().click({ timeout: 3000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(300);
    check('thread-switch (refresh): manual refresh of A started', clicked && mock.requests.some((r) => r.method === 'GET' && r.url.includes(`id=${A}`)), describeRequests(mock.requests.filter((r) => r.lectioPage)));
    await rowLink(page, B).click({ timeout: 5000 });
    await settle(page, 4500);
    const subject = await paneSubject(page);
    check('thread-switch (refresh): B\'s pane still shows B after A\'s refresh landed', subject.includes(`M${B}`) && !subject.includes(`M${A}`), subject);
    await rowLink(page, A).click({ timeout: 5000 });
    await settle(page, 1500);
    await rowLink(page, B).click({ timeout: 5000 });
    await settle(page, 300);
    const cached = await paneSubject(page);
    check('thread-switch (refresh): B from cache is still B', cached.includes(`M${B}`) && !cached.includes(`M${A}`), cached);
  });
};

/** Dark mode: white text on the own bubble and on primary buttons meets AA (4.5:1). */
scenarios.dark = async () => {
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.addInitScript(() => { try { localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, visual: { darkMode: true } })); } catch { /* ignore */ } });
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page, 3500);
    check('dark: html has .dark', await page.evaluate(() => document.documentElement.classList.contains('dark')));
    const rail = await textContrast(page, '[data-bl-chat-rail] [data-bl-new-message]');
    check('dark: "Ny besked" ≥ 4.5:1', (rail ?? 0) >= 4.5, String(rail));
    await page.locator('[data-bl-thread-list] li a[href*="visbesked"]').first().click();
    await settle(page, 3000);
    const own = await page.evaluate(() => !!document.querySelector('[data-bl-own-bubble]'));
    if (own) {
      const ratio = await textContrast(page, '[data-bl-own-bubble]');
      check('dark: own bubble ≥ 4.5:1', (ratio ?? 0) >= 4.5, String(ratio));
    } else {
      // The fixture thread may have no own message: check the token the bubble uses.
      const ratio = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.className = 'bg-primary-solid text-primary-foreground';
        probe.setAttribute('data-bl-probe', '');
        document.querySelector('[data-bl-chat-main]')?.appendChild(probe);
        return true;
      }).then(() => textContrast(page, '[data-bl-probe]'));
      check('dark: own-bubble colours ≥ 4.5:1', (ratio ?? 0) >= 4.5, String(ratio));
    }
    await page.screenshot({ path: join(OUT, 'dark-thread-1440.png') });
    check('dark: zero Send POSTs', mock.sendPosts().length === 0);
  });
};

/**
 * A thread built from the thread fixture with these messages instead of its
 * own (same markup, sender/time/title/body swapped in, row ids renumbered).
 */
function threadWith(messages) {
  const html = fx.thread;
  const first = html.indexOf('id="GridRowMessage"');
  const start = html.lastIndexOf('<tr', first);
  let last = first;
  for (let i = html.indexOf('id="GridRowMessage"', first + 1); i > 0; i = html.indexOf('id="GridRowMessage"', i + 1)) {
    // Only message rows (a sender line), not the reply/writing row.
    if (html.slice(i, i + 400).includes('message-thread-message-sender')) last = i;
  }
  const end = html.indexOf('</tr>', last) + 5;
  const template = html.slice(start, html.indexOf('</tr>', first) + 5);
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rows = messages.map((m, i) => template
    .replace(/MessagesGV([$_])ctl02/g, (_, sep) => `MessagesGV${sep}ctl${String(2 + i).padStart(2, '0')}`)
    .replace(/(<span data-lectioContextCard=')[^']*('>)[^<]*(<\/span>), [\d\- :]+/, `$1${m.card}$2${esc(m.sender)}$3, ${m.at}`)
    .replace(/(class="message-thread-message-header">)[\s\S]*?(<\/div>)/, `$1${esc(m.title)}$2`)
    .replace(/(class="message-thread-message-content">)[\s\S]*?(<\/div>)/, `$1${m.body.split('\n').map(esc).join('<br />')}$2`)).join('');
  return html.slice(0, start) + rows + html.slice(end);
}

const TEACHER = { card: 'T90010', sender: 'Karen Testesen (KT)' };
const STUDENT = { card: 'S90001', sender: 'Anna Bang-Olsen (2y 04)' };
const LONG_ANNOUNCEMENT = [
  'Kære alle elever på 2. og 3. år',
  '',
  'Her kommer praktisk information om terminsprøverne i januar. Læs det hele igennem, også selvom du har været til prøver før, for der er et par ting, der er ændret siden sidst.',
  '',
  'Prøverne foregår i idrætshallen. Mød op senest 15 minutter før start, og husk studiekort. Telefoner afleveres ved indgangen og ligger i en mærket kasse, til du går igen.',
  '',
  'Til de skriftlige prøver må du have din egen computer med. Den skal være opdateret og opladet, og du skal kunne logge på skolens netværk. Tjek det gerne dagen før, så vi undgår kø om morgenen.',
  '',
  'Har du brug for ekstra tid eller andre særlige vilkår, så skal du skrive til din studievejleder senest fredag. Det gælder også, hvis du havde det sidste år.',
  '',
  'Sygdom på prøvedagen meldes til kontoret inden kl. 8. Du får så en ny dato for sygeprøven, som typisk ligger i ugen efter.',
  '',
  'Der er frugt og vand i pauserne, men tag gerne din egen madpakke med til de lange prøver.',
  '',
  'Spørgsmål kan stilles til mig eller til jeres kontaktlærer. Held og lykke med forberedelsen!',
  '',
  'Venlig hilsen',
  'Karen',
].join('\n');
const PARAGRAPHS = (n, who) => Array.from({ length: n }, (_, i) => `${who} skriver afsnit ${i + 1}: lidt tekst, så beskeden fylder noget i tråden og ikke bare er en enkelt linje.`).join('\n\n');

/** Where message `index`'s sender line and day line sit (px from the log's top edge). */
async function logPosition(page, index) {
  return page.evaluate((i) => {
    const log = document.querySelector('[data-bl-thread-log]');
    if (!log) return null;
    const box = log.getBoundingClientRect();
    const group = log.querySelector(`[data-bl-msg="${i}"]`)?.closest('[data-bl-msg-group]');
    const head = group?.querySelector('[data-bl-msg-head]');
    const prev = group?.previousElementSibling;
    const rel = (el) => (el ? Math.round(el.getBoundingClientRect().top - box.top) : null);
    return {
      scrollTop: Math.round(log.scrollTop),
      atMax: log.scrollHeight - log.clientHeight - log.scrollTop <= 1,
      overflows: log.scrollHeight > log.clientHeight + 1,
      head: rel(head),
      day: prev?.hasAttribute('data-bl-day') ? rel(prev) : null,
      jump: !!document.querySelector('[data-bl-thread-pane] [data-bl-jump-newest]'),
    };
  }, index);
}

/**
 * Opening a thread lands on its first unread message / the top of its last
 * message, and a long single announcement at its top (sender + time visible),
 * not on "Venlig hilsen" at the bottom.
 */
scenarios['open-scroll'] = async () => {
  const single = threadWith([{ ...TEACHER, at: '12-12-2026 09:14:00', title: 'Terminsprøver i januar', body: LONG_ANNOUNCEMENT }]);
  const multi = threadWith([
    { ...TEACHER, at: '10-12-2026 08:00:00', title: 'Ekskursion', body: PARAGRAPHS(4, 'Karen') },
    { ...STUDENT, at: '10-12-2026 09:30:00', title: 'Re: Ekskursion', body: PARAGRAPHS(3, 'Anna') },
    { ...TEACHER, at: '11-12-2026 10:00:00', title: 'Re: Ekskursion', body: PARAGRAPHS(5, 'Karen') },
    { ...STUDENT, at: '11-12-2026 10:20:00', title: 'Re: Ekskursion', body: PARAGRAPHS(9, 'Anna') },
  ]);
  const serve = (mock, html) => mock.hooks.push(({ method, url, target, arg }) => {
    if (method === 'GET' && url.searchParams.get('type') === 'visbesked') return { html };
    if (method === 'POST' && target === '__Page' && /\$LB2\$_MC_\$_/.test(arg)) return { html };
    return null;
  });

  for (const width of [1440, 1000]) {
    await withPage(width, async (page, mock) => {
      serve(mock, single);
      await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
      await settle(page, 3000);
      const pos = await logPosition(page, 0);
      check(`open-scroll ${width}: single long message overflows the log`, !!pos?.overflows, JSON.stringify(pos));
      check(`open-scroll ${width}: single long message opens at the top`, pos?.scrollTop === 0, JSON.stringify(pos));
      check(`open-scroll ${width}: date and sender/time in view`, pos && pos.day !== null && pos.day >= 0 && pos.head !== null && pos.head > pos.day && pos.head < 120, JSON.stringify(pos));
      check(`open-scroll ${width}: no "Nyeste" inside a single message`, pos && !pos.jump, JSON.stringify(pos));
      check(`open-scroll ${width}: zero POSTs`, mock.posts().length === 0, describeRequests(mock.posts()));
      await page.screenshot({ path: join(OUT, `open-scroll-single-${width}.png`) });
    });
  }

  await withPage(1440, async (page, mock) => {
    serve(mock, multi);
    // Read (no marker, row flag unknown): the top of the last message.
    await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
    await settle(page, 3000);
    const read = await logPosition(page, 3);
    // Same day as the message before: its sender line sits right under the stuck date band.
    check('open-scroll: read thread opens at the top of the last message', read && !read.atMax && read.scrollTop > 0 && read.head !== null && read.head >= 0 && read.head < 80, JSON.stringify(read));
    await page.screenshot({ path: join(OUT, 'open-scroll-multi-read.png') });

    // Seen up to message 2 earlier: the first unread (message 3, a new day) opens with its day line on top.
    const seeded = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('bl-beskeder-seen-v1:'));
      if (!key) return null;
      const store = JSON.parse(localStorage.getItem(key));
      for (const id of Object.keys(store.threads)) store.threads[id] = { at: '2026-12-10T09:30:00', n: 1, t: 1 };
      localStorage.setItem(key, JSON.stringify(store));
      return key;
    });
    check('open-scroll: seen marker stored for the student', !!seeded, String(seeded));
    if (!seeded) return;
    await page.goto(`${BASE}?type=visbesked&id=${THREAD_ID}`);
    await settle(page, 3000);
    const unread = await logPosition(page, 2);
    check('open-scroll: first unread opens with its day line at the top', unread && unread.day !== null && unread.day >= 0 && unread.day <= 12 && unread.head > unread.day, JSON.stringify(unread));
    check('open-scroll: "Nyeste" shown while the newest message is out of view', !!unread?.jump, JSON.stringify(unread));
    await page.screenshot({ path: join(OUT, 'open-scroll-multi-unread.png') });

    // Reading on: the student scrolls, and later layout changes never pull the log back.
    await page.mouse.move(1100, 400);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(900);
    const after = await logPosition(page, 2);
    check('open-scroll: a wheel scroll is not undone', after && unread && after.scrollTop > unread.scrollTop + 100, `${unread?.scrollTop} → ${after?.scrollTop}`);

    // A new message while reading further up: no jump, the pill counts it.
    const extra = (n) => Array.from({ length: n }, (_, i) => ({ ...TEACHER, at: `11-12-2026 11:0${i}:00`, title: 'Re: Ekskursion', body: `Ny besked ${i + 1}` }));
    const base = [
      { ...TEACHER, at: '10-12-2026 08:00:00', title: 'Ekskursion', body: PARAGRAPHS(4, 'Karen') },
      { ...STUDENT, at: '10-12-2026 09:30:00', title: 'Re: Ekskursion', body: PARAGRAPHS(3, 'Anna') },
      { ...TEACHER, at: '11-12-2026 10:00:00', title: 'Re: Ekskursion', body: PARAGRAPHS(5, 'Karen') },
      { ...STUDENT, at: '11-12-2026 10:20:00', title: 'Re: Ekskursion', body: PARAGRAPHS(9, 'Anna') },
    ];
    mock.hooks.unshift(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'visbesked' ? { html: threadWith([...base, ...extra(1)]) } : null));
    const refresh = () => page.locator('[data-bl-thread-pane] button[aria-label="Opdatér tråden"]:visible').first().click({ timeout: 3000 }).then(() => true).catch(() => false);
    const refreshed = await refresh();
    await page.waitForTimeout(1500);
    const reading = await logPosition(page, 4);
    const pillText = await page.locator('[data-bl-jump-newest]').first().textContent({ timeout: 1000 }).catch(() => '');
    check('open-scroll: refresh with a new message ran', refreshed && mock.documentGets().some((r) => /visbesked/.test(r.url)), describeRequests(mock.documentGets()));
    check('open-scroll: reading further up is not interrupted by a new message', reading && after && Math.abs(reading.scrollTop - after.scrollTop) <= 2, `${after?.scrollTop} → ${reading?.scrollTop}`);
    check('open-scroll: the pill counts the new message', /1 ny besked/.test(pillText || ''), String(pillText));

    // Jump to newest, then the next message keeps the log at the bottom.
    await page.locator('[data-bl-jump-newest]').first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(1200);
    mock.hooks.unshift(({ method, url }) => (method === 'GET' && url.searchParams.get('type') === 'visbesked' ? { html: threadWith([...base, ...extra(2)]) } : null));
    await refresh();
    await page.waitForTimeout(1500);
    const bottom = await logPosition(page, 5);
    check('open-scroll: at the bottom, a new message sticks to the bottom', !!bottom?.atMax && !bottom.jump, JSON.stringify(bottom));
    check('open-scroll: zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
  });
};

/**
 * The browser goes offline: the list and compose say "Du er offline" (not
 * "Lectio svarer ikke", not a logout), and each retries once on `online`.
 */
scenarios.offline = async () => {
  await withPage(1440, async (page, mock) => {
    abortSends(mock);
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    mock.folders['-80'] = { html: await folderDoc(page, '-80') };
    const context = page.context();
    // Playwright still hands routed requests to the mock while the context is
    // offline, so the mock drops them too (a browser network error).
    let offline = false;
    mock.hooks.unshift(() => (offline ? { abort: true } : null));
    const goOffline = async (value) => { offline = value; await context.setOffline(value); };

    // List: a folder switch while offline.
    await goOffline(true);
    await page.locator('[data-bl-chat-rail] [data-bl-folder="-80"]').first().click({ timeout: 5000 });
    await settle(page, 3000);
    const h = await listHeader(page);
    check('offline list: state "offline"', h.state === 'offline', `state=${h.state}`);
    check('offline list: "Du er offline" + "Beskederne kommer igen, så snart du har forbindelse."', /Du er offline/.test(h.text) && /Beskederne kommer igen, så snart du har forbindelse\./.test(h.text), h.text.trim().slice(0, 200));
    check('offline list: not "Lectio svarer ikke" and not a logout', !/Lectio svarer ikke/.test(h.text) && !/logget ud/.test(h.text));
    check('offline list: no "Åbn i Lectio" (it cannot load either)', !/Åbn i Lectio/.test(h.text));
    await page.screenshot({ path: join(OUT, 'beskeder-offline.png') });

    mock.requests.length = 0;
    await goOffline(false);
    await settle(page, 3000);
    const folderGets = mock.requests.filter((r) => r.method === 'GET' && r.lectioPage && /mappeid=-80/.test(r.url));
    check('offline list → online: retried exactly once', folderGets.length === 1, describeRequests(folderGets));
    const back = await listHeader(page);
    check('offline list → online: the folder shows', back.state === '' && !/Du er offline/.test(back.text), `state=${back.state}`);

    // Compose: Ny besked while offline.
    await goOffline(true);
    await visibleNewMessage(page).first().click({ timeout: 5000 });
    await settle(page, 3000);
    const compose = await page.locator('[data-bl-chat-main] [data-bl-pane-state]').first().textContent({ timeout: 2000 }).catch(() => '');
    const composeState = await page.locator('[data-bl-chat-main] [data-bl-pane-state]').first().getAttribute('data-bl-pane-state', { timeout: 2000 }).catch(() => '');
    check('offline compose: "Du er offline"', composeState === 'offline' && /Du er offline/.test(compose || ''), `${composeState}: ${compose}`);
    await page.screenshot({ path: join(OUT, 'beskeder-offline-compose.png') });
    mock.requests.length = 0;
    await goOffline(false);
    await settle(page, 3000);
    const composeGets = mock.requests.filter((r) => r.method === 'GET' && r.lectioPage && /type=nybesked/.test(r.url));
    check('offline compose → online: retried exactly once', composeGets.length === 1, describeRequests(composeGets));
    check('offline compose → online: compose shows', (await page.locator('[data-bl-chat-main] [data-bl-pane-state]').count()) === 0);
    check('offline: zero POSTs', mock.posts().length === 0, describeRequests(mock.posts()));
    check('offline: zero Send POSTs', mock.sendPosts().length === 0, describeRequests(mock.sendPosts()));
  });
};

/**
 * The first 0.0.51 release: every write in Beskeder is switched off remotely.
 * Students read here and write on Lectio's own page, without typing twice.
 */
scenarios['writes-off'] = async () => {
  const now = Date.now();
  const rules = ['beskeder-send', 'beskeder-reply', 'beskeder-attach', 'beskeder-edit', 'beskeder-reactions']
    .map((key, i) => ({ id: String(i + 1), key, mode: 'native', minVersion: null, maxVersion: null, browsers: [], schoolIds: [], message: null, expiresAt: null }));
  const items = { 'bl-remote-config-v1': JSON.stringify({ config: { rules }, fetchedAt: now, checkedAt: now }) };
  await withPage(1440, async (page, mock) => {
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    check('writes off: the list still renders', (await page.locator('[data-bl-thread-list]').count()) > 0);
    mock.reset();
    await visibleNewMessage(page).first().click();
    await waitForQuery(page, /type=nybesked/);
    await settle(page);
    check('writes off: Ny besked loads Lectio\'s page', mock.documentGets().some((r) => /type=nybesked/.test(r.url) && r.type === 'document'), describeRequests(mock.documentGets()));
    check('writes off: our compose never shows', (await page.locator('[data-bl-compose-pane]').count()) === 0);
    check('writes off: Lectio\'s own compose form is visible', await page.locator('[name*="EditModeHeaderTitleTB"]').first().isVisible().catch(() => false));
    await page.screenshot({ path: join(OUT, 'beskeder-writes-off-compose.png') });
    // From the list, as a student would: a thread loaded with Lectio's reply box open stays native.
    await page.goto(`${BASE}?mappeid=-70`);
    await settle(page);
    await page.locator('[data-bl-thread-list] li a[href*="visbesked"]').first().click({ timeout: 5000 });
    await settle(page);
    check('writes off: threads are still readable here', (await page.locator('[data-bl-chat-main]').count()) > 0);
    check('writes off: no reply box to type in', (await page.locator('[data-bl-reply-composer] [contenteditable="true"], [data-bl-reply-composer] textarea').count()) === 0);
    check('writes off: "Svar i Lectio" is offered', (await page.locator('button, a', { hasText: /Svar i Lectio/ }).count()) > 0);
    await page.screenshot({ path: join(OUT, 'beskeder-writes-off-thread.png') });
    await page.locator('button, a', { hasText: /Svar i Lectio/ }).first().click({ timeout: 5000 }).catch(() => {});
    await settle(page);
    check('writes off: "Svar i Lectio" opens Lectio\'s own thread page', (await page.locator('[data-bl-chat-main]').count()) === 0 && /type=visbesked/.test(page.url()), page.url());
    check('writes off: zero Send POSTs', mock.sendPosts().length === 0, describeRequests(mock.sendPosts()));
  }, items);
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
