// Offline screenshots of the chat-style Beskeder view against SYNTHETIC Lectio
// pages (made-up names, no personal data). Loads the built Chrome extension
// (.output/chrome-mv3, run `bun run build` first) and points www.lectio.dk at a
// local server; every other hostname resolves to NOTFOUND, so nothing reaches
// lectio.dk, Supabase, PostHog or Google Fonts. No click in this script sends
// anything: POSTs are answered with the list page and counted (must stay 0).
//
//   bun run ./tools/screenshot-messages-chat.mjs [outDir]
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildReactionCarrierUrl } from '../lib/message-reactions.ts';

const EXT = path.resolve('.output/chrome-mv3');
const OUT = path.resolve(process.argv[2] ?? '.output/messages-chat-screenshots');
const PORT = 8444;
const STUDENT = '111';
mkdirSync(OUT, { recursive: true });

// ── Synthetic data ──────────────────────────────────────────────────────
const now = new Date();
const daysAgo = (d, h, m) => { const x = new Date(now); x.setDate(x.getDate() - d); x.setHours(h, m, 0, 0); return x; };
const lectioStamp = (d) => `${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
const listDate = (d) => {
  const same = d.toDateString() === now.toDateString();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (same) return hm;
  if ((now - d) / 86_400_000 < 6) return `${['sø', 'ma', 'ti', 'on', 'to', 'fr', 'lø'][d.getDay()]} ${hm}`;
  return `${d.getDate()}/${d.getMonth() + 1}-${d.getFullYear()}`;
};

const ME = { id: `S${STUDENT}`, name: 'Test Testesen (2x 17)' };
const LENE = { id: 'T9001', name: 'Lene Lærkesen' };
const ANNA = { id: 'S9002', name: 'Anna Andersen (2x 3)' };
const MIKKEL = { id: 'S9003', name: 'Mikkel Holmgaard (2x 12)' };

const threadMessages = [
  { from: LENE, at: daysAgo(2, 14, 2), title: 'Ekskursion fredag', html: 'Hej alle<br><br>På fredag tager vi på ekskursion til planetariet. Vi mødes ved hovedindgangen <b>kl. 8.30</b>.<br>Husk madpakke og buskort.' },
  { from: LENE, at: daysAgo(2, 14, 4), title: 'Re: Ekskursion fredag', html: 'Programmet ligger her:', attachment: { name: 'Program.pdf', size: '84 KB' } },
  { from: LENE, at: daysAgo(2, 14, 5), title: 'Re: Ekskursion fredag', html: 'Giv lige besked, hvis I ikke kan deltage.' },
  { from: ANNA, at: daysAgo(1, 16, 40), title: 'Re: Ekskursion fredag', html: 'Skal vi have computer med?' },
  { from: ME, at: daysAgo(1, 16, 52), title: 'Re: Ekskursion fredag', html: 'Det tror jeg ikke 😅' },
  { from: ME, at: daysAgo(1, 16, 53), title: 'Re: Ekskursion fredag', html: 'Men vi skal vel aflevere noter bagefter?', editable: true },
  { from: LENE, at: daysAgo(0, 8, 5), title: 'Re: Ekskursion fredag', html: 'Ingen computer. Tag gerne en notesbog med – noterne bruger vi i timen mandag. Se <a href="https://example.org/kort">kortet over stedet</a>.' },
  { from: MIKKEL, at: daysAgo(0, 8, 20), title: 'Fravær fredag', html: 'Jeg er desværre syg på fredag og kan ikke komme med.' },
];
// Anna reacts 👍 to Lene's last message (a real blr1 carrier, hidden by the view).
const target = threadMessages[6];
const carrierUrl = buildReactionCarrierUrl({
  v: 1, op: 'set', emoji: '👍',
  target: { senderKey: `id:${target.from.id}`, sentAt: lectioStamp(target.at).replace(/^(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+)$/, (_, d, m, y, h, mi, s) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${s}`), occurrence: 0 },
});
threadMessages.push({ from: ANNA, at: daysAgo(0, 8, 31), title: 'Re: Ekskursion fredag', html: `Reagerede med “👍”<br><br><a href="${carrierUrl}">Sendt med BetterLectio</a>` });

const threads = [
  { id: '1001', subject: 'Ekskursion fredag', from: MIKKEL, first: LENE, to: '2x', unread: false, at: daysAgo(0, 8, 31), attach: true },
  { id: '1002', subject: 'Opgavevejledning i matematik', from: { id: 'T9004', name: 'Thomas Nygaard' }, first: ME, to: 'Thomas Nygaard', unread: true, at: daysAgo(0, 7, 12) },
  { id: '1003', subject: 'Introfest – information', from: { id: 'S9005', name: 'Elevrådet' }, first: { id: 'S9005', name: 'Elevrådet' }, to: 'Alle elever', unread: true, at: daysAgo(1, 19, 3), flag: true },
  { id: '1004', subject: 'Studietur til Berlin', from: { id: 'T9006', name: 'Karen Vestergaard' }, first: { id: 'T9006', name: 'Karen Vestergaard' }, to: '2x', unread: false, at: daysAgo(3, 10, 0), attach: true },
  { id: '1005', subject: 'Gruppearbejde dansk', from: ANNA, first: ME, to: 'Anna Andersen, Mikkel Holmgaard', unread: false, at: daysAgo(5, 21, 14) },
  { id: '1006', subject: 'Ændring i skemaet', from: { id: 'T9007', name: 'Studiekontoret' }, first: { id: 'T9007', name: 'Studiekontoret' }, to: '2x', unread: false, at: daysAgo(9, 9, 30) },
  { id: '1007', subject: 'Lektiecafé torsdag', from: LENE, first: LENE, to: '2x', unread: false, at: daysAgo(12, 12, 0) },
];

const kind = (p) => (p.id.startsWith('T') ? 'teacher' : 'student');
const folderTree = (selectedId) => {
  const node = (id, name, children = []) => `
    <div lec-role="treeviewnodecontainer" lec-node-id="${id}">
      <div class="TreeNode-container"><a class="TreeNode${id === selectedId ? ' selectedFolder' : ''}"><span class="TreeNode-title">${name}</span></a></div>
      ${children.length ? `<div lec-role="ltv-sublist">${children.join('')}</div>` : ''}
    </div>`;
  return `<div id="s_m_Content_Content_ListGridSelectionTree">
    ${node('-70', 'Nyeste')}${node('-40', 'Alle ulæste')}${node('-50', 'Alle med flag')}${node('-10', 'Egne beskeder')}
    ${node('-80', 'Sendte beskeder')}${node('-60', 'Slettede beskeder')}
    ${node('-20', 'Hold', [node('h1', '2x Dansk'), node('h2', '2x Matematik')])}
  </div>`;
};

function listBody() {
  const rows = threads.map((t, i) => {
    const ctl = `ctl${String(i + 2).padStart(2, '0')}`;
    const person = (p) => `<span class="prepend-fonticon-${kind(p)}" title="${p.name}" data-lectioContextCard="${p.id}">${p.name}</span>`;
    return `<tr class="${t.unread ? 'unread' : ''}">
      <td><input type="checkbox" id="s_m_Content_Content_threadGV_${ctl}_threadCB"></td>
      <td><img src="/lectio/img/${t.flag ? 'flagon' : 'flagoff'}.auto" onclick="__doPostBack('s$m$Content$Content$threadGV','FLAGMESSAGE${t.id}')"></td>
      <td><img src="/lectio/img/${t.unread ? 'munread' : 'mread'}.auto" onclick="__doPostBack('s$m$Content$Content$threadGV','READMESSAGE${t.id}')"></td>
      <td><a onclick="__doPostBack('__Page','$LB2$_MC_$_${t.id}')">${t.subject}</a>${t.attach ? '<span class="prepend-fonticon-dokumenter"></span>' : ''}</td>
      <td>${person(t.from)}</td><td>${person(t.first)}</td>
      <td><span class="prepend-fonticon-hold" title="${t.to}">${t.to}</span></td>
      <td>${listDate(t.at)}</td>
      <td><img src="/lectio/img/delete.auto" onclick="__doPostBack('s$m$Content$Content$threadGV','HIDEMESSAGE${t.id}')"></td>
    </tr>`;
  }).join('');
  return `${folderTree('-70')}
    <a id="s_m_Content_Content_NewMessageLnk" href="javascript:__doPostBack('s$m$Content$Content$NewMessageLnk','')">Ny besked</a>
    <span id="s_m_Content_Content_MessageFolderLabel">Nyeste</span>
    <input type="text" id="s_m_Content_Content_SPSearchText_tb" name="s$m$Content$Content$SPSearchText$tb" value="">
    <select id="s_m_Content_Content_MarkChkDD"><option value="-1">Vælg</option><option value="1">Markér som læst</option><option value="2">Markér som ulæst</option><option value="3">Slet</option></select>
    <table id="s_m_Content_Content_threadGV_ctl00"><tr><th></th><th></th><th></th><th>Emne</th><th>Seneste besked</th><th>Første besked</th><th>Modtagere</th><th>Ændret</th><th></th></tr>${rows}</table>`;
}

function threadBody() {
  const rows = threadMessages.map((m, i) => {
    const ctl = `ctl${String(i + 2).padStart(2, '0')}`;
    const attach = m.attachment
      ? `<div class="message-attachements"><a href="/lectio/94/dokumenthent.aspx?documentid=${500 + i}&doctype=messagedoc">${m.attachment.name}</a> (${m.attachment.size})</div>`
      : '';
    const edit = m.editable
      ? `<a id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_${ctl}_EditModeToggleBtn" onclick="__doPostBack('s$m$Content$Content$MessageThreadCtrl$MessagesGV$${ctl}$EditModeToggleBtn','')">Rediger</a>`
      : '';
    return `<tr><td><div id="GridRowMessage">
      <div class="message-thread-message-sender"><span data-lectioContextCard="${m.from.id}">${m.from.name}</span>, ${lectioStamp(m.at)}</div>
      <div class="message-thread-message-header">${m.title}</div>
      <div class="message-thread-message-content">${m.html}${attach}</div>${edit}
    </div></td></tr>`;
  }).join('');
  const reply = `<tr><td><div id="GridRowMessage" class="noprint">
    <input type="text" id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_EditModeHeaderTitleTB_tb" name="s$m$Content$Content$MessageThreadCtrl$MessagesGV$ctl20$EditModeHeaderTitleTB$tb" value="Re: Ekskursion fredag">
    <textarea id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_EditModeContentBBTB_TbxNAME_tb" name="s$m$Content$Content$MessageThreadCtrl$MessagesGV$ctl20$EditModeContentBBTB$TbxNAME$tb"></textarea>
    <input type="hidden" id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_AttachmentDocChooser_selectedDocumentId" name="s$m$Content$Content$MessageThreadCtrl$MessagesGV$ctl20$AttachmentDocChooser$selectedDocumentId" value="">
    <a id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_AttachmentDocChooser_choosedocBtn">Vedhæft</a>
    <select id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_NotifyOptionsDD" name="s$m$Content$Content$MessageThreadCtrl$MessagesGV$ctl20$NotifyOptionsDD"><option value="0">Notificér alle</option><option value="1">Notificér kun afsender</option></select>
    <a id="s_m_Content_Content_MessageThreadCtrl_MessagesGV_ctl20_SendMessageBtn" onclick="__doPostBack('s$m$Content$Content$MessageThreadCtrl$MessagesGV$ctl20$SendMessageBtn','')">Send</a>
  </div></td></tr>`;
  const recipients = [LENE, ME, ANNA, MIKKEL, { id: 'S9008', name: 'Sofie Kragh (2x 20)' }, { id: 'S9009', name: 'Jonas Bæk (2x 8)' }]
    .map((p) => `<span data-lectioContextCard="${p.id}">${p.name}</span>`).join(', ');
  return `${folderTree('-70')}
    <div id="s_m_Content_Content_MessageThreadCtrl_messageThreadHeaderDiv">
      <div id="s_m_Content_Content_MessageThreadCtrl_RecipientsReadMode">${recipients}</div>
    </div>
    <table id="s_m_Content_Content_MessageThreadCtrl_MessagesGV">${rows}${reply}</table>`;
}

function composeBody() {
  const p = 's$m$Content$Content$MessageThreadCtrl';
  const id = 's_m_Content_Content_MessageThreadCtrl';
  return `${folderTree('-70')}
    <div id="${id}_messageThreadHeaderDiv">
      <div id="${id}_RecipientsEditMode"><div class="ls-searchbox-container-outlined">
        <input type="text" id="${id}_addRecipientDD_inp"><input type="hidden" id="${id}_addRecipientDD_inpid">
        <a id="${id}_AddRecipientBtn" onclick="__doPostBack('${p}$AddRecipientBtn','')"></a>
      </div></div>
      <table id="${id}_ThreadRecipientsGV">
        <tr><td><span data-lectioContextCard="${LENE.id}">${LENE.name}</span></td><td><a href="#" onclick="javascript:__doPostBack('${p}$ThreadRecipientsGV','DEL$0'); return false;">Fjern</a></td></tr>
      </table>
    </div>
    <input type="text" id="${id}_EditModeHeaderTitleTB_tb" name="${p}$EditModeHeaderTitleTB$tb" value="">
    <textarea id="${id}_EditModeContentBBTB_TbxNAME_tb" name="${p}$EditModeContentBBTB$TbxNAME$tb"></textarea>
    <a id="${id}_SendMessageBtn" onclick="__doPostBack('${p}$SendMessageBtn','')">Send</a>
    <a id="${id}_BackMessageBtn" onclick="__doPostBack('${p}$BackMessageBtn','')">Annuller</a>`;
}

function page(title, body, action) {
  return `<!DOCTYPE html><html lang="da"><head><title>Eleven Test Testesen, 2x - ${title} - Lectio - Testskolen</title>
<meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=${STUDENT}">
<meta name="application-name" content="Lectio- Testskolen">
<link href="/lectio/content/lectio-css.bundle.css" rel="stylesheet" type="text/css"></head>
<body class="masterbody">
<form method="post" action="${action}" id="aspnetForm">
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
<input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="" />
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="VS-synthetic" />
<script>var theForm = document.forms['aspnetForm']; function __doPostBack(t, a) { theForm.__EVENTTARGET.value = t; theForm.__EVENTARGUMENT.value = a; theForm.submit(); }</script>
<div class="ls-master-header"><span class="ls-master-header-institution-name">Testskolen</span></div>
<div id="mobilMereSheetMenuList" style="display:none"><a href="/lectio/94/logout.aspx">Log ud</a></div>
<div class="ls-master-pageheader"><div class="maintitle">Eleven Test Testesen, 2x - ${title}</div></div>
<div id="contenttable">${body}</div>
</form></body></html>`;
}

// ── Server ──────────────────────────────────────────────────────────────
const certDir = mkdtempSync(path.join(tmpdir(), 'bl-chat-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=www.lectio.dk', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')],
  { stdio: 'ignore' });

let posts = 0;
const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  tls: { cert: readFileSync(path.join(certDir, 'cert.pem')), key: readFileSync(path.join(certDir, 'key.pem')) },
  async fetch(req) {
    const url = new URL(req.url);
    const html = (body) => new Response(body, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `LastAuthenticatedPageLoad2=${Date.now()}; Path=/` },
    });
    if (url.pathname === '/lectio/content/lectio-css.bundle.css') {
      return new Response('html{font-size:75%}body{margin:0;font-family:sans-serif}', { headers: { 'content-type': 'text/css' } });
    }
    if (!/\/lectio\/94\/beskeder2\.aspx$/i.test(url.pathname)) return new Response('', { status: 404 });
    if (req.method === 'POST') {
      posts++;
      const form = new URLSearchParams(await req.text());
      console.log('POST', url.search, form.get('__EVENTTARGET') || '(no target)');
    }
    if (url.searchParams.get('type') === 'nybesked') {
      return html(page('Beskeder', composeBody(), './beskeder2.aspx?type=nybesked'));
    }
    if (url.searchParams.get('type') === 'visbesked') {
      return html(page('Beskeder', threadBody(), `./beskeder2.aspx?type=visbesked&id=${url.searchParams.get('id')}`));
    }
    return html(page('Beskeder', listBody(), './beskeder2.aspx?mappeid=-70'));
  },
});

const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'bl-chat-e2e-')), {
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

const base = 'https://www.lectio.dk/lectio/94';
const LIST = `${base}/beskeder2.aspx?mappeid=-70`;
const THREAD = `${base}/beskeder2.aspx?type=visbesked&id=1001`;
const COMPOSE = `${base}/beskeder2.aspx?type=nybesked`;

// Hide unrelated global widgets (app promo, feedback button) that would cover the view.
const HIDE_CHROME = '#bl-mobile-app-drawer, [data-bl-mobile-app-drawer], [data-sonner-toaster] { display: none !important; }';

async function setTheme(tab, dark) {
  await tab.evaluate((d) => {
    localStorage.setItem('bl-welcome-popup-seen-v1', 'true');
    localStorage.setItem('bl-feature-settings', JSON.stringify({ version: 1, visual: { darkMode: d } }));
  }, dark);
}

async function shoot(tab, url, file, prepare) {
  await tab.goto(url);
  await tab.waitForSelector('html.il-ready', { timeout: 20000 });
  await tab.waitForSelector('[data-bl-chat-mode]', { timeout: 10000 });
  await tab.addStyleTag({ content: HIDE_CHROME });
  await tab.waitForTimeout(900);
  if (prepare) await prepare(tab);
  await tab.screenshot({ path: path.join(OUT, file) });
  console.log('saved', file);
}

try {
  const tab = await context.newPage();
  if (process.env.E2E_DEBUG) {
    tab.on('console', (m) => { if (/error|BetterLectio/i.test(m.text())) console.log('[console]', m.text().slice(0, 300)); });
    tab.on('pageerror', (e) => console.log('[pageerror]', e.message));
  }
  await tab.goto(LIST);
  for (const dark of [false, true]) {
    const suffix = dark ? 'dark' : 'light';
    await setTheme(tab, dark);
    await tab.setViewportSize({ width: 1440, height: 900 });
    await shoot(tab, LIST, `list-${suffix}.png`);
    await shoot(tab, THREAD, `thread-${suffix}.png`);
    await shoot(tab, THREAD, `thread-reactions-${suffix}.png`, async (t) => {
      const bubble = t.locator('[role="log"] .group\\/msg').nth(6);
      await bubble.hover();
      await bubble.locator('button[aria-expanded]').first().click();
      await t.waitForTimeout(250);
    });
    await shoot(tab, COMPOSE, `compose-${suffix}.png`);
    await tab.setViewportSize({ width: 1180, height: 820 });
    await shoot(tab, THREAD, `thread-medium-${suffix}.png`);
    await tab.setViewportSize({ width: 760, height: 900 });
    await shoot(tab, THREAD, `thread-narrow-${suffix}.png`);
    await shoot(tab, LIST, `list-narrow-${suffix}.png`);
  }
  console.log(posts ? `${posts} POST(s) to the synthetic server (see above)` : 'no POST requests were made');
} finally {
  await context.close();
  server.stop(true);
}
