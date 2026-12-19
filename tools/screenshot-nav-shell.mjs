// Offline checks + screenshots of the navigation shell (sidebar, icon rail,
// top bar, command palette, feedback sheet) against SYNTHETIC Lectio pages
// (made-up names, no personal data). Loads the built Chrome extension
// (.output/chrome-mv3, run `bun run build` first) and points www.lectio.dk at a
// local server; every other hostname resolves to NOTFOUND, so nothing reaches
// lectio.dk, Supabase, PostHog or Google Fonts. Nothing here submits anything:
// POSTs are counted and must stay 0.
//
//   bun run ./tools/screenshot-nav-shell.mjs [outDir]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const OUT = path.resolve(process.argv[2] ?? '.output/nav-shell-screenshots');
const PORT = 8445;
const STUDENT = '111';
mkdirSync(OUT, { recursive: true });

const TITLES = {
  'forside.aspx': 'Forside',
  'skemany.aspx': 'Skema',
  'default.aspx': 'Hovedmenu',
  'help/mainhelp.aspx': 'Hjælp',
  'digitaltstudiekort.aspx': 'Digitalt studiekort',
};

function page(title, body) {
  return `<!DOCTYPE html><html lang="da"><head><title>Eleven Test Testesen, 2x - ${title} - Lectio - Testskolen</title>
<meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=${STUDENT}">
<meta name="application-name" content="Lectio- Testskolen">
<link href="/lectio/content/lectio-css.bundle.css" rel="stylesheet" type="text/css"></head>
<body class="masterbody">
<form method="post" action="./x.aspx" id="aspnetForm">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="VS-synthetic" />
<div class="ls-master-header"><span class="ls-master-header-institution-name">Testskolen</span></div>
<div class="ls-master-pageheader"><div class="maintitle">Eleven Test Testesen, 2x - ${title}</div></div>
<div id="contenttable">${body}</div>
</form></body></html>`;
}

const nativeBody = (title) => `<div class="lf-island"><h2>${title}</h2>
  <p>Syntetisk side til offline-test. Ingen rigtige data.</p>
  <table class="lf-grid"><tr><th>Dato</th><th>Tekst</th></tr>
  ${Array.from({ length: 12 }, (_, i) => `<tr><td>${i + 1}/12</td><td>Række ${i + 1} med lidt tekst</td></tr>`).join('')}
  </table></div>`;

// ── Server ──────────────────────────────────────────────────────────────
const certDir = mkdtempSync(path.join(tmpdir(), 'bl-shell-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=www.lectio.dk', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')],
  { stdio: 'ignore' });

let posts = 0;
const served = [];
const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  tls: { cert: readFileSync(path.join(certDir, 'cert.pem')), key: readFileSync(path.join(certDir, 'key.pem')) },
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method !== 'GET' && req.method !== 'HEAD') posts++;
    if (url.pathname === '/lectio/content/lectio-css.bundle.css') {
      return new Response('html{font-size:75%}body{margin:0;font-family:sans-serif}', { headers: { 'content-type': 'text/css' } });
    }
    const rest = url.pathname.match(/^\/lectio\/94\/(.+)$/i)?.[1]?.toLowerCase();
    if (!rest || !rest.endsWith('.aspx')) return new Response('', { status: 404 });
    served.push(`${url.pathname}${url.search}`);
    const title = url.search.includes('menu=kontakt') ? 'Kontakt' : (TITLES[rest] ?? 'Side');
    return new Response(page(title, nativeBody(title)), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `LastAuthenticatedPageLoad2=${Date.now()}; Path=/` },
    });
  },
});

// Content scripts run in an isolated world, so a page init script cannot fake
// navigator.platform for them; the DevTools user-agent override applies to
// every world.
const PLATFORMS = {
  windows: {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
    userAgentMetadata: { platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86', model: '', mobile: false },
  },
  mac: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    userAgentMetadata: { platform: 'macOS', platformVersion: '14.0.0', architecture: 'arm', model: '', mobile: false },
  },
};

async function newTab(context, platform) {
  const tab = await context.newPage();
  const cdp = await context.newCDPSession(tab);
  await cdp.send('Emulation.setUserAgentOverride', PLATFORMS[platform]);
  return tab;
}

async function launch() {
  const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'bl-shell-e2e-')), {
    channel: 'chromium',
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    args: [
      '--ignore-certificate-errors',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      `--host-resolver-rules=MAP www.lectio.dk 127.0.0.1:${PORT}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ],
  });
  return context;
}

const base = 'https://www.lectio.dk/lectio/94';
const HIDE = '#bl-mobile-app-drawer, [data-bl-mobile-app-drawer], [data-sonner-toaster] { display: none !important; }';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function setSettings(tab, settings) {
  await tab.evaluate((s) => {
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-onboarding-completed', 'true');
    // "Hvad er nyt" is out of scope here; mark every version as seen.
    localStorage.setItem('bl-whats-new-v1', JSON.stringify({ lastSeenVersion: '99.0.0' }));
    localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, ...s }));
  }, settings);
}

async function open(tab, url) {
  await tab.goto(url);
  await tab.waitForSelector('html.il-ready', { timeout: 20000 });
  await tab.addStyleTag({ content: HIDE });
  await tab.waitForTimeout(700);
}

async function shot(tab, file) {
  await tab.screenshot({ path: path.join(OUT, file) });
  console.log('saved', file);
}

try {
  // ── Windows-like platform: sidebar, palette, rail, feedback ──────────
  let context = await launch();
  let tab = await newTab(context, 'windows');
  tab.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await tab.goto(`${base}/forside.aspx`);
  await setSettings(tab, {});
  await open(tab, `${base}/forside.aspx`);
  await shot(tab, 'sidebar-1440.png');

  const kbd = await tab.locator('[data-bl-palette-button] kbd').first().textContent();
  check('Windows shows "Ctrl K" on the search button', kbd?.trim() === 'Ctrl K', `kbd="${kbd}"`);
  const gearLabel = await tab.locator('[data-tour="open-settings"]').first().innerText();
  check('Sidebar gear has a visible "Indstillinger" label', gearLabel.includes('Indstillinger'), gearLabel);

  // Skip link is the first focusable element.
  await tab.keyboard.press('Tab');
  const firstFocus = await tab.evaluate(() => document.activeElement?.textContent?.trim());
  const focusOrder = await tab.evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
    .filter((el) => el.tabIndex >= 0 && !el.closest('[inert]') && !el.disabled)
    .slice(0, 4).map((el) => `${el.tagName.toLowerCase()}:${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)}`));
  check('First Tab focuses "Spring til indhold"', firstFocus === 'Spring til indhold', `${firstFocus}; DOM order: ${focusOrder.join(' | ')}`);
  await shot(tab, 'skip-link-focused.png');
  await tab.keyboard.press('Enter');
  const afterSkip = await tab.evaluate(() => document.activeElement?.id);
  check('Skip link moves focus to the content', afterSkip === 'il-lectio-content', String(afterSkip));

  // Palette from the button.
  await tab.locator('[data-bl-palette-button]').first().click();
  await tab.waitForSelector('#bl-command-palette-list [role="option"]', { timeout: 5000 });
  await tab.waitForTimeout(300);
  await shot(tab, 'palette-empty.png');
  const groups = await tab.locator('#bl-command-palette-list [role="group"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  check('Empty palette starts with Handlinger', groups[0] === 'Handlinger', groups.join(' | '));
  const actionTitles = await tab.locator('#bl-command-palette-list [role="group"]').first().locator('[role="option"]').allInnerTexts();
  check('Handlinger = Ny besked, Indstillinger, Studiekort', /Ny besked/.test(actionTitles.join()) && /Indstillinger/.test(actionTitles.join()) && /Studiekort/.test(actionTitles.join()), actionTitles.map((s) => s.split('\n')[0]).join(', '));
  const align = await tab.locator('#bl-command-palette-list [role="option"]').first().evaluate((el) => getComputedStyle(el).textAlign);
  check('Palette rows are left-aligned', align === 'left' || align === 'start', align);
  await tab.keyboard.type('hjælp');
  await tab.waitForTimeout(200);
  await shot(tab, 'palette-query-hjaelp.png');
  const hits = await tab.locator('#bl-command-palette-list [role="option"]').allInnerTexts();
  check('Palette finds Hjælp and Hjælp & feedback', hits.some((h) => h.startsWith('Hjælp')) && hits.some((h) => h.includes('feedback')), hits.map((h) => h.split('\n')[0]).join(', '));
  await tab.keyboard.press('Escape');

  // Digit shortcut on (default) navigates; off does nothing.
  await tab.locator('body').click({ position: { x: 900, y: 600 } });
  await Promise.all([tab.waitForURL(/SkemaNy\.aspx/i, { timeout: 8000 }).catch(() => null), tab.keyboard.press('2')]);
  check('Digit 2 opens Skema when Tastaturgenveje is on', /skemany\.aspx/i.test(tab.url()), tab.url());
  await setSettings(tab, { behavior: { keyboardShortcuts: false } });
  await open(tab, `${base}/forside.aspx`);
  await tab.locator('body').click({ position: { x: 900, y: 600 } });
  await tab.keyboard.press('2');
  await tab.waitForTimeout(1200);
  check('Digit 2 does nothing when Tastaturgenveje is off', /forside\.aspx/i.test(tab.url()), tab.url());
  await tab.keyboard.press('Control+k');
  const paletteOpen = await tab.locator('#bl-command-palette-list').isVisible().catch(() => false);
  check('Ctrl+K still opens the palette with Tastaturgenveje off', paletteOpen);
  await tab.keyboard.press('Escape');

  // Redirect: bare default.aspx → forside; query-bearing stays.
  await tab.goto(`${base}/default.aspx`);
  await tab.waitForURL(/forside\.aspx/i, { timeout: 8000 }).catch(() => null);
  check('Bare default.aspx redirects to forside.aspx', /forside\.aspx/i.test(tab.url()), tab.url());
  await tab.goto(`${base}/default.aspx?menu=kontakt`);
  await tab.waitForTimeout(1500);
  check('default.aspx?menu=kontakt stays (Kontakt Lectio reachable)', /default\.aspx\?menu=kontakt/i.test(tab.url()), tab.url());

  // User menu: Studiekort / Hjælp / Kontakt / Hjælp & feedback.
  await setSettings(tab, {});
  await open(tab, `${base}/forside.aspx`);
  await tab.locator('[data-slot="sidebar-footer"] button[aria-expanded]').last().click();
  await tab.waitForTimeout(250);
  await shot(tab, 'sidebar-user-menu.png');
  const menuText = await tab.locator('[data-slot="sidebar-footer"]').innerText();
  for (const label of ['Studiekort', 'Hjælp', 'Kontakt Lectio', 'Hjælp & feedback']) {
    check(`User menu has "${label}"`, menuText.includes(label));
  }
  const studiekortHref = await tab.locator('[data-slot="sidebar-footer"] a', { hasText: 'Studiekort' }).getAttribute('href');
  check('Studiekort links to digitaltStudiekort.aspx', studiekortHref === '/lectio/94/digitaltStudiekort.aspx', String(studiekortHref));

  // Feedback sheet from the menu, with 3 images.
  await tab.locator('[data-slot="sidebar-footer"] button', { hasText: 'Hjælp & feedback' }).click();
  await tab.waitForSelector('#bl-feedback-panel[aria-hidden="false"]', { timeout: 5000 });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const files = [1, 2, 3, 4].map((n) => ({ name: `billede-${n}.png`, mimeType: 'image/png', buffer: png }));
  await tab.locator('#bl-feedback-panel input[type="file"]').setInputFiles(files);
  await tab.waitForTimeout(300);
  await shot(tab, 'feedback-three-images.png');
  const thumbs = await tab.locator('#bl-feedback-panel li img').count();
  check('Feedback keeps at most 3 images', thumbs === 3, `${thumbs} thumbnails`);
  const addDisabled = await tab.locator('#bl-feedback-panel button', { hasText: 'Du har vedhæftet 3 billeder' }).isDisabled().catch(() => false);
  check('"Tilføj billede" is disabled at 3', addDisabled);
  await tab.locator('#bl-feedback-panel li button').first().click();
  await tab.waitForTimeout(200);
  check('× removes an image', (await tab.locator('#bl-feedback-panel li img').count()) === 2);
  const fabVisible = await tab.locator('[data-bl-feedback-root] > button[aria-controls="bl-feedback-panel"]').count();
  check('Floating feedback button shown by default', fabVisible === 1);

  // Hidden button.
  await setSettings(tab, { behavior: { showFeedbackButton: false } });
  await open(tab, `${base}/forside.aspx`);
  const fabHidden = await tab.locator('[data-bl-feedback-root] > button[aria-controls="bl-feedback-panel"]').count();
  check('Floating feedback button hidden when "Vis feedback-knap" is off', fabHidden === 0);
  await shot(tab, 'feedback-button-hidden.png');
  await tab.locator('[data-slot="sidebar-footer"] button[aria-expanded]').last().click();
  await tab.locator('[data-slot="sidebar-footer"] button', { hasText: 'Hjælp & feedback' }).click();
  const sheetStillOpens = await tab.waitForSelector('#bl-feedback-panel[aria-hidden="false"]', { timeout: 5000 }).then(() => true).catch(() => false);
  check('Hidden button: the sheet still opens from the user menu', sheetStillOpens);

  // Narrow window: icon rail.
  await setSettings(tab, {});
  await tab.setViewportSize({ width: 800, height: 800 });
  await open(tab, `${base}/forside.aspx`);
  await shot(tab, 'rail-800.png');
  const railWidth = await tab.locator('[data-slot="sidebar-container"]').evaluate((el) => el.getBoundingClientRect().width);
  check('At 800 px the sidebar is an icon rail', railWidth < 90, `${Math.round(railWidth)} px wide`);
  const navVisible = await tab.locator('[data-slot="sidebar-container"] a[href$="/skemany.aspx" i]').isVisible();
  check('Rail keeps navigation visible', navVisible);
  await tab.locator('[data-slot="sidebar-container"] a[href$="/skemany.aspx" i]').hover();
  await tab.waitForTimeout(300);
  const tip = await tab.locator('[data-slot="tooltip-content"]').first().innerText({ timeout: 2000 }).catch(() => '');
  const tipState = await tab.locator('[data-slot="sidebar-container"] a[href$="/skemany.aspx" i]').evaluate((el) => `trigger ${el.getAttribute('data-state')}, ${document.querySelectorAll('[data-slot="tooltip-content"]').length} tooltip(s)`);
  check('Rail icons have tooltips with page names', tip.includes('Skema'), `${tip || '(none)'}; ${tipState}`);
  await shot(tab, 'rail-800-tooltip.png');
  await tab.locator('button[aria-label="Fold menuen ud"]').click();
  await tab.waitForTimeout(350);
  const expanded = await tab.locator('[data-slot="sidebar-container"]').evaluate((el) => el.getBoundingClientRect().width);
  const gap = await tab.locator('[data-slot="sidebar-gap"]').evaluate((el) => el.getBoundingClientRect().width);
  check('Toggle expands the rail over the page (content does not move)', expanded > 180 && gap < 90, `panel ${Math.round(expanded)} px, gap ${Math.round(gap)} px`);
  await shot(tab, 'rail-800-expanded.png');
  await tab.keyboard.press('Escape');
  await tab.waitForTimeout(300);
  const collapsedAgain = await tab.locator('[data-slot="sidebar-container"]').evaluate((el) => el.getBoundingClientRect().width);
  check('Esc collapses it again', collapsedAgain < 90, `${Math.round(collapsedAgain)} px`);
  await tab.setViewportSize({ width: 390, height: 800 });
  await open(tab, `${base}/forside.aspx`);
  await shot(tab, 'rail-390.png');

  // Horizontal layout.
  await tab.setViewportSize({ width: 1440, height: 900 });
  await setSettings(tab, { interface: { navigationLayout: 'horizontal' } });
  await open(tab, `${base}/forside.aspx`);
  await shot(tab, 'horizontal-1440.png');
  const hKbd = await tab.locator('[data-bl-palette-button] kbd').first().textContent().catch(() => '');
  check('Top bar search button shows "Ctrl K"', hKbd?.trim() === 'Ctrl K', String(hKbd));
  const hSettings = await tab.locator('[data-tour="open-settings"]').first().innerText();
  check('Top bar settings has a visible label', hSettings.includes('Indstillinger'), hSettings);
  await tab.setViewportSize({ width: 1100, height: 800 });
  await open(tab, `${base}/forside.aspx`);
  await shot(tab, 'horizontal-1100.png');
  const hSettingsVisible = await tab.locator('[data-tour="open-settings"]').first().isVisible();
  check('Top bar keeps the settings label at 1100 px', hSettingsVisible);
  await tab.locator('[data-bl-palette-button]').locator('visible=true').first().click();
  const hPalette = await tab.waitForSelector('#bl-command-palette-list', { timeout: 5000 }).then(() => true).catch(() => false);
  check('Top bar search button opens the palette', hPalette);
  await tab.keyboard.press('Escape');
  await tab.locator('.il-horizontal-profile-trigger').click();
  await tab.waitForTimeout(250);
  await shot(tab, 'horizontal-user-menu.png');
  const hMenu = await tab.locator('[role="menu"]').innerText();
  for (const label of ['Studiekort', 'Hjælp', 'Kontakt Lectio', 'Hjælp & feedback']) {
    check(`Top bar user menu has "${label}"`, hMenu.includes(label));
  }
  await context.close();

  // ── Mac-like platform: ⌘K ────────────────────────────────────────────
  context = await launch();
  tab = await newTab(context, 'mac');
  await tab.goto(`${base}/forside.aspx`);
  await setSettings(tab, {});
  await open(tab, `${base}/forside.aspx`);
  const macKbd = await tab.locator('[data-bl-palette-button] kbd').first().textContent();
  check('Mac shows "⌘K"', macKbd?.trim() === '⌘K', String(macKbd));
  await shot(tab, 'sidebar-mac.png');
  await context.close();

  check('No POST/non-GET request reached the synthetic Lectio', posts === 0, `${posts}`);
} finally {
  server.stop(true);
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ results, served }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}
