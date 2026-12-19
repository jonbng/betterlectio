// Offline browser harness for Beskeder. Nothing reaches lectio.dk (or any
// other host): DNS for every host maps to NOTFOUND, and every request is
// answered by a mock Lectio state machine from local fixtures or aborted.
//
// Usage (after a build; heavy-wrapped on shared machines):
//   bun run build
//   node tools/e2e-offline/beskeder.mjs [scenario|all]
//
// Scenarios: new-message, folder, parent-folder, deeplink, layout, send,
// send-reload, send-timeout, reply, mutated, native-flow.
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
    sendPosts() {
      return mock.requests.filter((r) => r.method === 'POST' && /SendMessageBtn$/.test(r.target || ''));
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
    if (answer?.abort) return route.abort('connectionreset');
    if (answer?.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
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

async function waitForQuery(page, re, timeout = 8000) {
  await page.waitForFunction((src) => new RegExp(src).test(window.location.search), re.source, { timeout }).catch(() => {});
}

async function withPage(width, fn) {
  const mock = createMock();
  const { context, page } = await launch(width, mock);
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

scenarios['new-message'] = async () => {
  await newMessageFrom('list header', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'));
  await newMessageFrom('folder rail', `${BASE}?mappeid=-70`, (p) => p.locator('[data-bl-chat-rail] button', { hasText: /Ny besked/ }));
  await newMessageFrom('thread page', `${BASE}?type=visbesked&id=${THREAD_ID}`, (p) => p.locator('[data-bl-thread-list] [data-bl-new-message]'));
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
    await page.locator('[data-bl-thread-list] [data-bl-new-message]').first().click();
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
    await page.locator('[data-bl-thread-list] [data-bl-new-message]').first().click();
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
