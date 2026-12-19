// Offline screenshots of the Fravær page against the ANONYMIZED corpus pages
// (test-corpus/fixtures/fravaer-*/24.092-real.html), plus a synthetic
// Modulregnskaber page. Loads the built Chrome extension (.output/chrome-mv3,
// run `bun run build` first) and points www.lectio.dk at a local server;
// every other hostname resolves to NOTFOUND, so nothing reaches lectio.dk,
// Supabase, PostHog or Google Fonts.
//
// The local server is a MOCK of Lectio: it answers the absence-cause form
// (fravaer_aarsag.aspx) from memory and "saves" causes in memory, so the
// one-cause-for-several flow runs end to end without any real write. Set
// FAIL_ID=<registration id> to make that registration's save fail.
//
//   bun run ./tools/screenshot-fravaer.mjs [outDir]
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const OUT = path.resolve(process.argv[2] ?? '.output/fravaer-screenshots');
const PORT = 8445;
const SCHOOL = '999';
mkdirSync(OUT, { recursive: true });

const corpus = (p) => readFileSync(path.resolve('test-corpus/fixtures', p), 'utf8');
const OVERSIGT = corpus('fravaer-overview/24.092-real.html');
const AARSAGER = corpus('fravaer-aarsager/24.092-real.html');
const FAIL_ID = process.env.FAIL_ID ?? '';

// ── Mock absence-cause form (shape of Lectio's "Angiv fraværsårsag") ────
const CAUSES = ['Andet', 'Kom for sent', 'Sygdom'];
const saved = new Map(); // id → { cause, note }
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
function causeForm(id) {
  const cur = saved.get(id) ?? { cause: '', note: '' };
  const opts = ['', ...CAUSES].map((c) => `<option value="${esc(c)}"${c === cur.cause ? ' selected="selected"' : ''}>${esc(c)}</option>`).join('');
  return `<!DOCTYPE html><html><head><title>Fraværsårsag - Lectio</title></head><body class="masterbody">
<form method="post" action="./fravaer_aarsag.aspx?elevid=1&amp;id=${id}" id="aspnetForm">
<input type="hidden" name="__EVENTTARGET" value="" /><input type="hidden" name="__EVENTARGUMENT" value="" />
<input type="hidden" name="__VIEWSTATEX" value="VS-${id}" />
<div class="ls-master-header"></div>
<select name="s$m$Content$Content$StudentReasonDD$dd" id="s_m_Content_Content_StudentReasonDD_dd">${opts}</select>
<textarea name="s$m$Content$Content$cancelStudentNote$tb" id="s_m_Content_Content_cancelStudentNote_tb">${esc(cur.note)}</textarea>
<a href="#" onclick="WebForm_DoPostBackWithOptions(new WebForm_PostBackOptions(&quot;s$m$Content$Content$savecancelapplyBtn$svbtn&quot;, &quot;&quot;, true, &quot;&quot;, &quot;&quot;, false, true)); return false;" id="s_m_Content_Content_savecancelapplyBtn_svbtn">Gem</a>
</form></body></html>`;
}

// ── Mock Oversigt postbacks: echo Lectio's view options ────────────────
function oversigtFor(form) {
  let html = OVERSIGT;
  const target = form.get('__EVENTTARGET') ?? '';
  const box = (suffix) => {
    const name = `s$m$Content$Content$ElevUpdatePanel$FravaerOversigt$${suffix}`;
    const on = form.has(name);
    html = html.replace(new RegExp(`(<input id="[^"]*_${suffix}" type="checkbox" name="[^"]*")( checked="checked")?`), (_m, head) => `${head}${on ? ' checked="checked"' : ''}`);
  };
  box('UdvidCB');
  box('VisKunAktuelleCB');
  // "Vis alle uger" is left unchanged on purpose: the page shows the error state.
  console.log('  oversigt postback', target.split('$').pop());
  return html;
}

// ── Synthetic Modulregnskaber data (made-up holds) ─────────────────────
const HOLDS = [
  { id: '9001', name: '2x Ma', cells: ['40', '50', '2', '0', '92', '90', '2,2%'] },
  { id: '9002', name: '2x Da', cells: ['30', '35', '0', '0', '65', '80', '-18,8%'] },
  { id: '9003', name: '2x Ke', cells: ['20', '24', '0', '0', '44', '0', '100%'] }, // no norm at this school
  { id: '9004', name: '2x Fy', cells: ['0', '0', '0', '0', '0', '56', '-100%'] }, // nothing registered yet
];
function modulPage(hold) {
  const td = (v) => `<td align="center">${v}</td>`;
  return `<!DOCTYPE html><html><body class="masterbody"><form id="aspnetForm" method="post" action="./modulregnskab.aspx">
<div class="ls-master-header"></div><div id="s_m_HeaderContent_MainTitle">Holdet ${hold.name} - Modulregnskab</div>
<table id="s_m_Content_Content_afholdtelektionertbl"><tr><th rowspan="2">Holdelement</th><th colspan="2">Undervisning</th><th colspan="2">Anden aktivitet</th><th rowspan="2">Total</th><th rowspan="2">Holdnorm /<br /> Lærernorm</th><th rowspan="2">Afvigelse</th></tr>
<tr><th>Afholdt</th><th>Planlagt</th><th>Afholdt</th><th>Planlagt</th></tr>
<tr><td>${hold.name}</td>${hold.cells.map(td).join('')}</tr>
<tr><td><div class='IndentedBlock'><i>Uden lærerkreditering</i></div></td>${['0', '0', '0', '0', '0', '', ''].map(td).join('')}</tr>
<tr><td><div class='IndentedBlock'>Lærer Lærersen (LL)</div></td>${hold.cells.slice(0, 5).map(td).join('')}${td(hold.cells[5])}${td('')}</tr>
</table></form></body></html>`;
}
const STUDIEPLAN = `<!DOCTYPE html><html><body class="masterbody"><form id="aspnetForm"><div class="ls-master-header"></div>
${HOLDS.map((h) => `<a href="/lectio/${SCHOOL}/studieplan/hold_undervisningsbeskrivelse.aspx?holdelementid=${h.id}">${h.name}</a>`).join(' ')}
</form></body></html>`;

// ── Server ──────────────────────────────────────────────────────────────
const certDir = mkdtempSync(path.join(tmpdir(), 'bl-fravaer-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=www.lectio.dk', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')],
  { stdio: 'ignore' });

const posts = [];
const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  tls: { cert: readFileSync(path.join(certDir, 'cert.pem')), key: readFileSync(path.join(certDir, 'key.pem')) },
  async fetch(req) {
    const url = new URL(req.url);
    const html = (body, status = 200) => new Response(body, {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `LastAuthenticatedPageLoad2=${Date.now()}; Path=/` },
    });
    const p = url.pathname.toLowerCase();
    const form = req.method === 'POST' ? new URLSearchParams(await req.text()) : null;
    if (form) posts.push(`${p.split('/').pop()} ${form.get('__EVENTTARGET')?.split('$').pop() ?? ''}`);

    if (p.endsWith('/subnav/fravaerelev.aspx')) return html(form ? oversigtFor(form) : OVERSIGT);
    if (p.endsWith('/subnav/fravaerelev_fravaersaarsager.aspx')) return html(AARSAGER);
    if (p.endsWith('/fravaer_aarsag.aspx')) {
      const id = url.searchParams.get('id') ?? '';
      if (form) {
        if (id === FAIL_ID) {
          console.log('  cause save', id, '→ refused (FAIL_ID)');
          return html('<html><body>Der opstod en fejl</body></html>', 500);
        }
        saved.set(id, {
          cause: form.get('s$m$Content$Content$StudentReasonDD$dd') ?? '',
          note: form.get('s$m$Content$Content$cancelStudentNote$tb') ?? '',
        });
        console.log('  cause save', id, '→', JSON.stringify(saved.get(id)));
      }
      return html(causeForm(id));
    }
    if (p.endsWith('/studieplan.aspx')) return html(STUDIEPLAN);
    if (p.endsWith('/subnav/modulregnskab.aspx')) {
      const hold = HOLDS.find((h) => h.id === url.searchParams.get('holdelementid'));
      return hold ? html(modulPage(hold)) : html('', 404);
    }
    if (p.endsWith('/forside.aspx')) return html(corpus('forside/24.092-real.html'));
    if (p.endsWith('.css')) return new Response('html{font-size:75%}body{margin:0;font-family:sans-serif}', { headers: { 'content-type': 'text/css' } });
    return new Response('', { status: 404 });
  },
});

const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'bl-fravaer-e2e-')), {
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

const base = `https://www.lectio.dk/lectio/${SCHOOL}`;
const AARSAGER_URL = `${base}/subnav/fravaerelev_fravaersaarsager.aspx`;
const OVERSIGT_URL = `${base}/subnav/fravaerelev.aspx`;
const MODUL_URL = `${base}/forside.aspx?bl=modulregnskaber`;
const HIDE_CHROME = '#bl-mobile-app-drawer, [data-bl-mobile-app-drawer] { display: none !important; }';

async function setTheme(tab, dark) {
  await tab.evaluate((d) => {
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, visual: { darkMode: d } }));
  }, dark);
}

async function open(tab, url, ready) {
  await tab.goto(url);
  await tab.waitForSelector('html.il-ready', { timeout: 20000 });
  await tab.waitForSelector(ready, { timeout: 15000 });
  await tab.addStyleTag({ content: HIDE_CHROME });
  await tab.waitForTimeout(700);
}

async function snap(tab, file, fullPage = false) {
  await tab.screenshot({ path: path.join(OUT, file), fullPage });
  console.log('saved', file);
}

let failures = 0;
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
}

try {
  const tab = await context.newPage();
  if (process.env.E2E_DEBUG) {
    tab.on('console', (m) => { if (/error|BetterLectio/i.test(m.text())) console.log('[console]', m.text().slice(0, 300)); });
    tab.on('pageerror', (e) => console.log('[pageerror]', e.message));
  }
  await tab.goto(AARSAGER_URL);
  for (const dark of [false, true]) {
    const suffix = dark ? 'dark' : 'light';
    await setTheme(tab, dark);
    saved.clear();

    // 1. Missing-cause list with checkboxes.
    await open(tab, AARSAGER_URL, '#il-fravaer-page h1');
    const rowBoxes = tab.locator('#il-fravaer-page [role="checkbox"]');
    check(await rowBoxes.count() >= 3, `${suffix}: "Vælg alle" + row checkboxes rendered (${await rowBoxes.count()})`);
    await snap(tab, `aarsager-checkboxes-${suffix}.png`);

    // 2. Select all → sticky bar.
    await tab.getByRole('checkbox', { name: 'Vælg alle' }).click();
    await tab.waitForTimeout(250);
    const bar = tab.getByRole('region', { name: 'Valgte fravær' });
    check(await bar.isVisible(), `${suffix}: sticky bar visible`);
    check((await bar.textContent())?.includes('2 valgt') ?? false, `${suffix}: bar says "2 valgt"`);
    await snap(tab, `aarsager-sticky-bar-${suffix}.png`);

    // 3. Cause sheet → confirmation → run.
    await bar.getByRole('button', { name: 'Giv årsag' }).click();
    await tab.waitForSelector('#fravaer-batch-aarsag', { timeout: 10000 });
    await tab.selectOption('#fravaer-batch-aarsag', 'Sygdom');
    await tab.fill('#fravaer-batch-note', 'Influenza');
    await snap(tab, `batch-form-${suffix}.png`);
    await tab.getByRole('button', { name: 'Fortsæt' }).click();
    await tab.waitForTimeout(200);
    check((await tab.getByRole('dialog').textContent())?.includes('Giv årsagen „Sygdom“ til 2 fravær?') ?? false, `${suffix}: confirmation text`);
    await snap(tab, `batch-confirm-${suffix}.png`);
    await tab.getByRole('button', { name: 'Ja, giv årsag' }).click();
    await tab.waitForTimeout(2500);
    await snap(tab, `batch-result-${suffix}.png`);
    check(saved.size === (FAIL_ID ? 1 : 2), `${suffix}: mock saved ${saved.size} cause(s)`);

    // 4. Oversigt: week dots and Lectio's view options.
    await open(tab, OVERSIGT_URL, '#il-fravaer-page h1');
    await snap(tab, `oversigt-${suffix}.png`, true);
    await tab.getByRole('switch', { name: 'Vis detaljer' }).click();
    await tab.waitForTimeout(1500);
    check(await tab.getByRole('switch', { name: 'Vis detaljer' }).getAttribute('aria-checked') === 'true', `${suffix}: "Vis detaljer" switched on`);
    await snap(tab, `oversigt-details-${suffix}.png`, true);
    await tab.getByRole('switch', { name: 'Vis alle uger' }).click();
    await tab.waitForTimeout(1500);
    check(await tab.getByText('Kunne ikke skifte visning').isVisible(), `${suffix}: failed switch shows "Kunne ikke skifte visning"`);
    await snap(tab, `oversigt-switch-error-${suffix}.png`);

    // 5. Modulregnskaber with a hold without norm and one without modules.
    await open(tab, MODUL_URL, 'h1');
    await tab.waitForTimeout(1500);
    await snap(tab, `modulregnskaber-${suffix}.png`, true);
    const text = await tab.locator('body').textContent();
    check(!/[+−-]100 %/.test(text ?? ''), `${suffix}: no "100 %" afvigelse on Modulregnskaber`);
  }
  console.log(`${posts.length} POST(s), all to the local mock:`);
  for (const p of posts) console.log('  ', p);
} finally {
  await context.close();
  server.stop(true);
}
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
