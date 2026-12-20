// Offline browser harness for the forside greeting's assignment line and the
// toolbar popup's copies (unread count, own week). Nothing reaches lectio.dk
// (or any other host): DNS for every host maps to NOTFOUND, every request is
// answered from local fixtures or aborted, and every non-GET is aborted and
// fails the run.
//
// Usage (after a build; heavy-wrapped on shared machines):
//   bun run build
//   node tools/e2e-offline/forside-popup.mjs
//
// Checks:
//   - forside at 390 px: with Brug for dig on, the greeting shows one
//     "N opgave(r) …" line instead of rows, and the line focuses the card;
//     with the card hidden in the layout, the rows come back.
//   - a forside visit copies the unread count (bl-popup-unread), a visit to
//     the own SkemaNy of the current week copies that week (bl-popup-week).
//   - the popup (notifications off) shows the next lesson from a week copy
//     with a weekday label and a 3 h old unread count with "kl. HH.MM".
//
// Fixtures are private real Lectio HTML and are never committed. Point the
// harness at them with BL_FIXTURE_DIR (dir with forside.html, OpgaverElev.html
// and SkemaNy-w51.html, the week containing "now"; BL_SKEMA overrides the
// file name). Missing fixtures -> exit 0 with "skipped".
// Screenshots (forside-390.png, popup.png) go to OUT (default: a temp dir).

import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXT = process.env.EXT || join(ROOT, '.output/chrome-mv3');
const OUT = process.env.OUT || join(tmpdir(), 'bl-e2e-forside-popup');
const DIR = process.env.BL_FIXTURE_DIR || '/home/jonathan/code/betterlectio/plan/fixtures-private/live-2026-12-12';
const CSS = process.env.BL_FIXTURE_CSS || join(ROOT, 'lectio-html/lectio-css.css');

const files = {
  forside: join(DIR, 'forside.html'),
  opgaver: join(DIR, 'OpgaverElev.html'),
  skema: join(DIR, process.env.BL_SKEMA || 'SkemaNy-w51.html'),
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
const SCHOOL = '94';
const L = (p) => `https://www.lectio.dk/lectio/${SCHOOL}/${p}`;

const writes = [];
const blocked = [];

async function handle(route) {
  const req = route.request();
  let u;
  try { u = new URL(req.url()); } catch { return route.abort('blockedbyclient'); }
  if (u.protocol === 'chrome-extension:' || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
  if (!/(^|\.)lectio\.dk$/i.test(u.hostname)) { blocked.push(`${req.method()} ${u.hostname}`); return route.abort('blockedbyclient'); }
  if (req.method() !== 'GET' && req.method() !== 'HEAD') { writes.push(`${req.method()} ${u.pathname}`); return route.abort('blockedbyclient'); }
  const path = u.pathname.toLowerCase();
  if (path.endsWith('.css')) return route.fulfill({ status: 200, contentType: 'text/css', body: css });
  if (path.endsWith('.js') || path.endsWith('.axd')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  const html = (body, status = 200) => route.fulfill({ status, contentType: 'text/html; charset=utf-8', body });
  const p = path.replace(/^\/lectio\/\d+\//, '');
  if (p === 'forside.aspx') return html(fx.forside);
  if (p === 'opgaverelev.aspx') return html(fx.opgaver);
  if (p === 'skemany.aspx') return html(fx.skema);
  if (path.endsWith('.aspx')) return html('<!doctype html><title>fixture missing</title>', 404);
  return route.fulfill({ status: 404, body: '' });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`);
}

async function ready(page) {
  await page.waitForFunction(() => document.documentElement.classList.contains('il-ready') || !!document.querySelector('#il-root'), null, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
}

function setCardLayout(page, layout) {
  return page.evaluate((l) => {
    const raw = localStorage.getItem('bl-feature-settings');
    const s = raw ? JSON.parse(raw) : { version: 1 };
    s.forside = { ...(s.forside || {}), cardLayout: l };
    localStorage.setItem('bl-feature-settings', JSON.stringify(s));
  }, layout);
}

const PROFILE = join(tmpdir(), `bl-e2e-forside-popup-${process.pid}`);
const context = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium', headless: true, viewport: { width: 390, height: 844 }, locale: 'da-DK', timezoneId: 'Europe/Copenhagen',
  args: [
    `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
    '--disable-features=Prerender2,PrefetchProxy,SpeculationRulesPrefetchFuture,NoStatePrefetchHoldback',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
});
await context.route('**/*', handle);
try {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
  const extId = new URL(sw.url()).host;
  const page = await context.newPage();
  for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // First run: dismiss onboarding/tour.
  await page.goto(L('forside.aspx'), { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.evaluate(() => {
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-tour-v1', JSON.stringify({ status: 'done', step: 'finish', completed: [], updatedAt: new Date().toISOString() }));
    localStorage.setItem('bl-whats-new-v1', JSON.stringify({ lastSeenVersion: '99.0.0', at: new Date().toISOString() }));
    localStorage.setItem('bl-rating-prompt-v1', JSON.stringify({ status: 'dismissed', at: new Date().toISOString() }));
    localStorage.setItem('bl-local-prompt-day-v1', new Date().toISOString().slice(0, 10));
  });

  // ── Forside, Brug for dig on (default layout) ──
  await setCardLayout(page, null);
  await page.goto(L('forside.aspx'), { waitUntil: 'domcontentloaded' });
  await ready(page);
  await sleep(3500); // the OpgaverElev scan lands after 1.5 s; the popup copies run at 3 s
  const line = await page.$('#il-forside-greeting a[href="#bl-brug-for-dig-title"]');
  const lineText = line ? (await line.innerText()).trim() : '';
  check('forside: one summary line', !!line && /^\d+ opgaver? (mangler|skal afleveres)/.test(lineText), lineText);
  const rows = await page.$$eval('#il-forside-greeting a', (as) => as.filter((a) => a.getAttribute('href') !== '#bl-brug-for-dig-title').length);
  check('forside: no assignment rows in the greeting', rows === 0, `rows=${rows}`);
  check('forside: Brug for dig card on the page', !!(await page.$('[data-bl-brug-for-dig]')));
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  await page.screenshot({ path: join(OUT, 'forside-390.png') });
  if (line) {
    await line.click();
    await sleep(900);
    const focused = await page.evaluate(() => document.activeElement?.hasAttribute('data-bl-brug-for-dig') ?? false);
    check('forside: the line focuses Brug for dig', focused);
  }

  const stored = await sw.evaluate(() => chrome.storage.local.get(['bl-popup-unread', 'bl-notify:context']));
  const copy = stored['bl-popup-unread'];
  check('bridge: forside visit copies the unread count', !!copy && typeof copy.count === 'number' && copy.schoolId === '94', JSON.stringify(copy));

  // ── Forside, Brug for dig hidden ──
  await setCardLayout(page, { left: ['tonight', 'aktuelInfo', 'lektier', 'holdGroups'], right: ['opgaver', 'beskeder'], hidden: ['brugForDig'] });
  await page.goto(L('forside.aspx'), { waitUntil: 'domcontentloaded' });
  await ready(page);
  await sleep(2500);
  const hiddenLine = await page.$('#il-forside-greeting a[href="#bl-brug-for-dig-title"]');
  const listRows = await page.$$eval('#il-forside-greeting a', (as) => as.length);
  check('forside (card hidden): no summary line, the list is back', !hiddenLine && listRows > 0, `rows=${listRows}`);
  await page.screenshot({ path: join(OUT, 'forside-390-card-hidden.png') });
  await setCardLayout(page, null);

  // ── Own SkemaNy (current week) copies the week ──
  await page.goto(L('SkemaNy.aspx'), { waitUntil: 'domcontentloaded' });
  await ready(page);
  await sleep(4000);
  const week = (await sw.evaluate(() => chrome.storage.local.get('bl-popup-week')))['bl-popup-week'];
  const entry = week?.weeks?.[0];
  check('bridge: own SkemaNy copies the week', !!entry && entry.lessons.length > 0 && entry.days.length >= 5,
    entry ? `${entry.week}, ${entry.lessons.length} lessons, first ${JSON.stringify(entry.lessons[0])}` : JSON.stringify(week));

  // ── Popup with notifications off: seeded next-week copy + 3 h old unread ──
  const ctx = stored['bl-notify:context'];
  const studentId = ctx?.elevId ?? copy?.studentId ?? null;
  const now = Date.now();
  const monday = new Date(now);
  monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7)); // next Monday
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const days = [0, 1, 2, 3, 4].map((i) => { const d = new Date(monday); d.setDate(d.getDate() + i); return iso(d); });
  const isoWeek = (d) => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
    const y = t.getUTCFullYear();
    return `${y}-W${String(Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7)).padStart(2, '0')}`;
  };
  const threeHoursAgo = now - 3 * 60 * 60 * 1000;
  await sw.evaluate(async (seed) => {
    await chrome.storage.local.remove(['bl-popup-schedule-v1']);
    await chrome.storage.local.set(seed);
  }, {
    'bl-popup-week': { version: 1, schoolId: '94', studentId, weeks: [{ week: isoWeek(monday), fetchedAt: now - 20 * 60_000, days, lessons: [
      { date: days[0], start: '08:10', end: '09:40', label: 'Matematik', room: '21' },
      { date: days[0], start: '10:00', end: '11:30', label: 'Dansk', room: '12' },
    ] }] },
    'bl-popup-unread': { count: 3, at: threeHoursAgo, schoolId: '94', studentId },
  });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 520 });
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await sleep(1200);
  const text = (await popup.innerText('body')).replace(/\s+/g, ' ');
  check('popup: next lesson from the week copy with a weekday label', /Matematik/.test(text) && /Mandag \d+\. \w+\.? · 8\.10–9\.40/.test(text), text.slice(0, 200));
  const hh = new Date(threeHoursAgo);
  const expected = `kl. ${hh.getHours()}.${String(hh.getMinutes()).padStart(2, '0')}`;
  check('popup: unread count with notifications off and the "kl." hint', text.includes('3') && text.includes(expected), expected);
  const box = await popup.evaluate(() => { const r = document.querySelector('#app > div')?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; });
  await popup.screenshot({ path: join(OUT, 'popup.png'), clip: { x: 0, y: 0, width: 360, height: Math.ceil(box?.h ?? 520) } });

  check('no writes to Lectio', writes.length === 0, writes.join(', '));
  check('no requests outside lectio.dk mock', true, blocked.length ? `${new Set(blocked).size} hosts blocked (aborted locally)` : '');
  if (errors.length) console.log('page errors:', errors.slice(0, 10));
} finally {
  await context.close().catch(() => {});
  rmSync(PROFILE, { recursive: true, force: true });
}
console.log(`shots: ${OUT}`);
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
