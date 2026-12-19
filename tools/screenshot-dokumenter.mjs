// Offline check of the Dokumenter page against a SYNTHETIC DokumentOversigt
// page (the anonymized corpus forside page with a made-up folder view in its
// content area). Loads the built Chrome extension (.output/chrome-mv3, run
// `bun run build` first) and points www.lectio.dk at a local MOCK server;
// every other hostname resolves to NOTFOUND, so nothing reaches lectio.dk,
// Supabase, PostHog or Google Fonts.
//
// The mock answers the search postback (echoing Lectio's search box and the
// "Søg kun i denne mappe" checkbox) and answers every file upload with
// HTTP 413, so the size errors can be checked without any real write.
//
//   plan/tools/heavy bun run ./tools/screenshot-dokumenter.mjs [outDir]
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DOMParser } from 'linkedom';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const OUT = path.resolve(process.argv[2] ?? '.output/dokumenter-screenshots');
const PORT = 8446;
const SCHOOL = '999';
mkdirSync(OUT, { recursive: true });

const FORSIDE = readFileSync(path.resolve('test-corpus/fixtures/forside/24.092-real.html'), 'utf8');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// ── Synthetic folder view (shape of Lectio's DokumentOversigt) ──────────
const ROOT = 'S1000__';
const NYESTE = 'S1000__5';

function treeNode(id, name, icon, selected) {
  return `<div lec-role='treeviewnodecontainer' lec-node-id='${id}'><div class='TreeNode-container'>
<img class='TreeNode-icon' src='/lectio/img/${icon}' /><a href='#' lec-command='ltv-selectnode' class='TreeNode${selected ? ' selectedFolder' : ''}'><span class='TreeNode-title'>${name}</span></a></div></div>`;
}

function createButton(id, label, enabled) {
  const cmd = enabled
    ? `onclick="__doPostBack('s$m$Content$Content$${id}',''); return false;"`
    : `disabled='disabled' onclick='return false;'`;
  return `<div class='buttontext'><a href="#" data-role="button" tabindex='0' ${cmd} id="s_m_Content_Content_${id}">${label}</a></div>`;
}

function folderContent({ folderId, search }) {
  const nyeste = folderId === NYESTE;
  const label = nyeste ? 'Nyeste dokumenter' : 'Egne dokumenter';
  const checked = search ? search.justThisFolder : true; // Lectio renders it ticked on a fresh page
  return `
<div class="ls-lectiofilepicker-container">
  <div id="s_m_Content_Content_FolderTreeViewContainer" class="lectiofilepicker-foldertree-col">
    <div id='s_m_Content_Content_FolderTreeView'>
      ${treeNode(NYESTE, 'Nyeste dokumenter', 'newdocsfolder.gif', nyeste)}
      ${treeNode(ROOT, 'Egne dokumenter', 'mydocfolder.gif', !nyeste)}
    </div>
    <input type="hidden" name="s$m$Content$Content$FolderTreeView$folders" id="s_m_Content_Content_FolderTreeView_folders" value="${folderId}" />
  </div>
  <div class="lectiofilepicker-foldercontent-col">
    <div id="s_m_Content_Content_searchInputDiv" class="noWrap">
      <input id="s_m_Content_Content_searchJustThisFolderCb" type="checkbox" name="s$m$Content$Content$searchJustThisFolderCb"${checked ? ' checked="checked"' : ''} /><label for="s_m_Content_Content_searchJustThisFolderCb">Søg kun i aktuel mappe</label>
      <input name="s$m$Content$Content$SearchTb$tb" type="text" id="s_m_Content_Content_SearchTb_tb"${search ? ` value="${esc(search.query)}"` : ''} />
      <div class='buttonoutlined'><a href="#" onclick="__doPostBack('s$m$Content$Content$SearchBtn',''); return false;" id="s_m_Content_Content_SearchBtn">Søg</a></div>
    </div>
    <div class="ls-std-rowblock ls-std-toolbar-filled"><div class="noWrap">
      ${createButton('CreateNewDocumentBtn', 'Ny fil', !nyeste)}
      ${createButton('CreateNewFolderBtn', 'Ny mappe', !nyeste)}
    </div></div>
    <h1><img id="s_m_Content_Content_SelectedFolderIcon" src="/lectio/img/mydocfolder.gif" /><span><span id="s_m_Content_Content_FolderLabel" class="documentFolderContentTitle">${label}</span></span></h1>
    <div class="infoText"></div>
    <div id="printfoldercontent"><div class="ls-table-wrapper">
      <table class="ls-table-layout5 lf-grid" id="s_m_Content_Content_DocumentGridView">
        <tr><td colspan="9"><div class="noRecord">Ingen tilgængelige dokumenter i mappen.</div></td></tr>
      </table>
    </div></div>
  </div>
</div>`;
}

function dokumentPage({ folderId = ROOT, search = null } = {}) {
  const doc = new DOMParser().parseFromString(FORSIDE, 'text/html');
  doc.getElementById('contenttable').innerHTML = folderContent({ folderId, search });
  doc.getElementById('aspnetForm').setAttribute('action', `./DokumentOversigt.aspx?folderid=${folderId}`);
  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

// ── Server ──────────────────────────────────────────────────────────────
const certDir = mkdtempSync(path.join(tmpdir(), 'bl-dokumenter-cert-'));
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

    if (p.endsWith('/dokumentupload.aspx') && req.method === 'POST') {
      const size = (await req.arrayBuffer()).byteLength;
      posts.push({ page: 'dokumentupload', size });
      console.log(`  upload POST (${Math.round(size / 1024)} KB) → 413`);
      return new Response('<html><body>413 Request Entity Too Large</body></html>', { status: 413, headers: { 'content-type': 'text/html' } });
    }
    if (p.endsWith('/dokumentrediger.aspx')) {
      posts.push({ page: 'dokumentrediger', method: req.method });
      return html('<html><body>not mocked</body></html>', 500);
    }
    if (p.endsWith('/dokumentoversigt.aspx')) {
      const folderId = url.searchParams.get('folderid') ?? ROOT;
      if (req.method === 'POST') {
        const form = new URLSearchParams(await req.text());
        const entry = {
          page: 'dokumentoversigt',
          target: form.get('__EVENTTARGET') ?? '',
          query: form.get('s$m$Content$Content$SearchTb$tb') ?? '',
          justThisFolder: form.get('s$m$Content$Content$searchJustThisFolderCb'),
        };
        posts.push(entry);
        console.log('  search POST', JSON.stringify(entry));
        return html(dokumentPage({ folderId, search: { query: entry.query, justThisFolder: entry.justThisFolder === 'on' } }));
      }
      return html(dokumentPage({ folderId }));
    }
    if (p.endsWith('.css')) return new Response('html{font-size:75%}body{margin:0;font-family:sans-serif}', { headers: { 'content-type': 'text/css' } });
    return new Response('', { status: 404 });
  },
});

const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'bl-dokumenter-e2e-')), {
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
const ROOT_URL = `${base}/DokumentOversigt.aspx?folderid=${ROOT}`;
const NYESTE_URL = `${base}/DokumentOversigt.aspx?folderid=${NYESTE}`;
const HIDE_CHROME = '#bl-mobile-app-drawer, [data-bl-mobile-app-drawer] { display: none !important; }';
const PAGE = '#il-dokumenter-page';

const VERSION = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version;

// Keep BetterLectio's own first-run prompts (onboarding, "Hvad er nyt", tour) out of the way.
async function setTheme(tab, dark) {
  await tab.evaluate(([d, version]) => {
    const now = new Date().toISOString();
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-whats-new-v1', JSON.stringify({ lastSeenVersion: version, at: now }));
    localStorage.setItem('bl-tour-v1', JSON.stringify({ status: 'skipped', step: 'finish', completed: [], celebrate: null, updatedAt: now }));
    localStorage.setItem('betterlectio_version_info', JSON.stringify({ version, firstInstalledAt: now, lastUpdatedAt: now }));
    localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, visual: { darkMode: d } }));
  }, [dark, VERSION]);
}

async function open(tab, url) {
  await tab.goto(url);
  await tab.waitForSelector('html.il-ready', { timeout: 20000 });
  await tab.waitForSelector(`${PAGE} main`, { timeout: 15000 });
  await tab.addStyleTag({ content: HIDE_CHROME });
  await tab.waitForTimeout(600);
}

async function snap(tab, file) {
  await tab.screenshot({ path: path.join(OUT, file) });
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
  await tab.goto(ROOT_URL);
  for (const dark of [false, true]) {
    const suffix = dark ? 'dark' : 'light';
    await setTheme(tab, dark);
    posts.length = 0;

    // 1. Empty "Egne dokumenter": toolbar + empty state offer Upload and Ny mappe.
    await open(tab, ROOT_URL);
    const page = tab.locator(PAGE);
    const empty = page.locator('[data-bl-dokumenter-empty="editable"]');
    check(await empty.isVisible(), `${suffix}: editable empty state shown`);
    check((await empty.textContent())?.includes('Mappen er tom. Upload din første fil eller lav en ny mappe.') ?? false, `${suffix}: empty-state copy`);
    check(await empty.getByRole('button', { name: 'Upload' }).isVisible(), `${suffix}: empty state has Upload`);
    check(await empty.getByRole('button', { name: 'Ny mappe' }).isVisible(), `${suffix}: empty state has Ny mappe`);
    check(await page.getByTitle('Opret ny mappe').isVisible(), `${suffix}: toolbar has Ny mappe`);
    check(await page.locator('button', { hasText: /^Upload$/ }).count() === 2, `${suffix}: toolbar + empty state Upload buttons`);
    const scope = page.getByRole('checkbox', { name: 'Søg kun i denne mappe' });
    check(await scope.isVisible() && !(await scope.isChecked()), `${suffix}: "Søg kun i denne mappe" shown, unticked`);
    await snap(tab, `empty-folder-${suffix}.png`);

    // 2. Empty state "Ny mappe" opens the create-folder popover.
    await empty.getByRole('button', { name: 'Ny mappe' }).click();
    await tab.waitForTimeout(200);
    check(await page.getByPlaceholder('Mappenavn...').isVisible(), `${suffix}: Ny mappe opens the folder form`);
    await snap(tab, `empty-folder-new-folder-${suffix}.png`);
    await page.getByRole('button', { name: 'Annuller' }).click();

    // 3. A 21 MB file: warning first, then Lectio's 413 → clear error.
    const big = { name: 'video-optagelse.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(21 * 1024 * 1024, 1) };
    await page.locator('input[type="file"]').setInputFiles(big);
    await tab.waitForTimeout(250);
    const warn = tab.getByRole('alertdialog');
    check(await warn.isVisible(), `${suffix}: large-file warning shown`);
    check((await warn.textContent())?.includes('Lectio afviser ofte filer over 20 MB – prøv at gøre filen mindre.') ?? false, `${suffix}: warning copy`);
    check(posts.length === 0, `${suffix}: nothing uploaded before confirming`);
    await snap(tab, `large-file-warning-${suffix}.png`);
    await warn.getByRole('button', { name: 'Annuller' }).click();
    check(posts.length === 0 && !(await warn.isVisible()), `${suffix}: Annuller uploads nothing`);

    await page.locator('input[type="file"]').setInputFiles(big);
    await tab.getByRole('alertdialog').getByRole('button', { name: 'Upload alligevel' }).click();
    await tab.getByText('Filen er for stor til Lectio.').waitFor({ timeout: 15000 });
    check(true, `${suffix}: 413 shown as "Filen er for stor til Lectio."`);
    check(posts.some((p) => p.page === 'dokumentupload') && !posts.some((p) => p.page === 'dokumentrediger'), `${suffix}: no save attempted after 413`);
    await tab.waitForTimeout(600); // let the toast slide in
    await snap(tab, `upload-413-${suffix}.png`);

    // 4. A small file goes straight to Lectio (no warning).
    posts.length = 0;
    await tab.waitForTimeout(500);
    await page.locator('input[type="file"]').setInputFiles({ name: 'noter.txt', mimeType: 'text/plain', buffer: Buffer.from('hej') });
    await tab.waitForTimeout(1500);
    check(posts.some((p) => p.page === 'dokumentupload'), `${suffix}: small file uploads without a warning`);

    // 5. Search scope: ticked → field sent as "on", kept on the result page.
    posts.length = 0;
    await open(tab, ROOT_URL);
    await tab.locator(PAGE).getByRole('checkbox', { name: 'Søg kun i denne mappe' }).check();
    await tab.locator(`${PAGE} input[data-bl-cmdk-local]`).fill('noter');
    await tab.waitForURL(/DokumentOversigt/, { timeout: 5000 });
    await tab.waitForTimeout(1500);
    await tab.waitForSelector(`${PAGE} main`, { timeout: 15000 });
    const scoped = posts.find((p) => p.page === 'dokumentoversigt');
    check(scoped?.target === 's$m$Content$Content$SearchBtn' && scoped?.justThisFolder === 'on', `${suffix}: scoped search posts searchJustThisFolderCb=on`);
    check(await tab.locator(PAGE).getByRole('checkbox', { name: 'Søg kun i denne mappe' }).isChecked(), `${suffix}: scope kept on the result page`);
    await tab.addStyleTag({ content: HIDE_CHROME });
    await snap(tab, `search-scoped-${suffix}.png`);

    // 6. Unticked (default) → field absent = all folders.
    posts.length = 0;
    await open(tab, ROOT_URL);
    await tab.locator(`${PAGE} input[data-bl-cmdk-local]`).fill('noter');
    await tab.waitForTimeout(2500);
    const all = posts.find((p) => p.page === 'dokumentoversigt');
    check(all !== undefined && all.justThisFolder === null, `${suffix}: default search omits the scope field`);

    // 7. Read-only "Nyeste dokumenter": no Upload / Ny mappe anywhere.
    await open(tab, NYESTE_URL);
    check(await tab.locator(`${PAGE} [data-bl-dokumenter-empty="readonly"]`).isVisible(), `${suffix}: read-only empty state`);
    check(await tab.locator(PAGE).locator('button', { hasText: /^Upload$/ }).count() === 0, `${suffix}: no Upload in a read-only folder`);
    check(await tab.locator(PAGE).getByTitle('Opret ny mappe').count() === 0, `${suffix}: no Ny mappe in a read-only folder`);
    await snap(tab, `readonly-folder-${suffix}.png`);
  }
} finally {
  await context.close();
  server.stop(true);
}
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
