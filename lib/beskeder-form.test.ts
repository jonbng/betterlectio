import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  attachmentAdded,
  attachmentNames,
  buildPostFields,
  checkComposeForm,
  checkReplyForm,
  classifySendAnswer,
  docKind,
  entriesToRecord,
  postbackOf,
  readNoReplyCheckbox,
  readWritingRow,
  recipientAdded,
  recipientRemoved,
  replyRowOpened,
  resolveFormAction,
  selectedFolderId,
  serializeForm,
} from './beskeder-form';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html') as unknown as Document;
}

const URL_COMPOSE = 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked';
const P = 's_m_Content_Content_MessageThreadCtrl';
const N = 's$m$Content$Content$MessageThreadCtrl';

/** A compose page shaped like Lectio's (ids/names as in the April 2026 capture). */
export function composeHtml(opts: {
  recipients?: string[];
  attachments?: string[];
  withAddButton?: boolean;
  writingRows?: number;
  validation?: string;
  action?: string;
  viewstate?: boolean;
} = {}): string {
  const { recipients = [], attachments = [], withAddButton = true, writingRows = 1, validation, action = './beskeder2.aspx', viewstate = true } = opts;
  const rows = recipients.length
    ? recipients.map((name, i) => `<tr><td>${name}</td><td><a href="#" onclick="javascript:__doPostBack('${N}$ThreadRecipientsGV','DEL$${i}'); return false;">x</a></td></tr>`).join('')
    : '<tr><td class="noRecord">Ingen modtagere</td></tr>';
  const files = attachments.map((name, i) => `<tr><td><a href="/lectio/94/LectioFileHandler.ashx?x=${i}">${name}</a></td><td><a href="#" onclick="javascript:__doPostBack('${N}$MessagesGV$ctl02$AttachmentsGV','DEL$${i}'); return false;">x</a></td></tr>`).join('');
  const writing = (ctl: string) => `
    <tr id="GridRowMessage">
      <td>
        <input name="${N}$MessagesGV$${ctl}$EditModeHeaderTitleTB$tb" id="${P}_MessagesGV_${ctl}_EditModeHeaderTitleTB_tb" type="text" maxlength="100" value="" />
        <textarea name="${N}$MessagesGV$${ctl}$EditModeContentBBTB$TbxNAME$tb" id="${P}_MessagesGV_${ctl}_EditModeContentBBTB_TbxNAME_tb"></textarea>
        <input type="hidden" name="${N}$MessagesGV$${ctl}$AttachmentDocChooser$selectedDocumentId" id="${P}_MessagesGV_${ctl}_AttachmentDocChooser_selectedDocumentId" value="" />
        <input type="file" name="${N}$MessagesGV$${ctl}$file" />
        <table id="${P}_MessagesGV_${ctl}_AttachmentsGV">${files}</table>
        <a href="#" onclick="__doPostBack('${N}$MessagesGV$${ctl}$SendMessageBtn',''); return false;" id="${P}_MessagesGV_${ctl}_SendMessageBtn">Send</a>
      </td>
    </tr>`;
  return `<html><body>
  <div class="aspNetHidden">${viewstate ? '<input type="hidden" name="__VIEWSTATEX" id="__VIEWSTATEX" value="vs1" />' : ''}</div>
  <form method="post" action="${action}" id="aspnetForm">
    <input type="hidden" name="__EVENTTARGET" value="" />
    <input type="hidden" name="__EVENTARGUMENT" value="" />
    <div id="${P}_messageThreadHeaderDiv">
      <div id="${P}_RecipientsEditMode">
        <input name="${N}$addRecipientDD$inp" id="${P}_addRecipientDD_inp" type="text" value="" />
        <input type="hidden" name="${N}$addRecipientDD$inpid" id="${P}_addRecipientDD_inpid" value="" />
        ${withAddButton ? `<a href="#" id="${P}_AddRecipientBtn" onclick="__doPostBack('${N}$AddRecipientBtn',''); return false;">Tilføj</a>` : ''}
      </div>
      <table id="${P}_ThreadRecipientsGV">${rows}</table>
      <input id="${P}_RepliesNotAllowedChkBox" type="checkbox" name="${N}$RepliesNotAllowedChkBox" />
      <label for="${P}_RepliesNotAllowedChkBox">Skal ikke kunne besvares</label>
      ${validation ? `<span class="field-validation-error">${validation}</span>` : ''}
      <span id="${P}_x_lv" style="display:none">Teksten må maksimalt være 100 tegn</span>
    </div>
    <table id="${P}_MessagesGV">${Array.from({ length: writingRows }, (_, i) => writing(`ctl0${2 + i}`)).join('')}</table>
  </form></body></html>`;
}

export function threadHtml(opts: { messages?: number; replyRow?: boolean; replyButton?: boolean; action?: string } = {}): string {
  const { messages = 2, replyRow = true, replyButton = true, action = './beskeder2.aspx?type=visbesked&amp;id=1' } = opts;
  const msgs = Array.from({ length: messages }, (_, i) => `<tr id="GridRowMessage"><td><div class="message-thread-message-sender">A</div><div class="message-thread-message-content">m${i}</div></td></tr>`).join('');
  const row = replyRow ? `<tr id="GridRowMessage"><td>
      <input name="${N}$MessagesGV$ctl09$EditModeHeaderTitleTB$tb" id="${P}_MessagesGV_ctl09_EditModeHeaderTitleTB_tb" type="text" value="Re: Hej" />
      <textarea name="${N}$MessagesGV$ctl09$EditModeContentBBTB$TbxNAME$tb" id="${P}_MessagesGV_ctl09_EditModeContentBBTB_TbxNAME_tb"></textarea>
      <select name="${N}$MessagesGV$ctl09$notify"><option value="0">Ingen</option><option value="1" selected="selected">Alle</option></select>
      <a href="#" onclick="__doPostBack('${N}$MessagesGV$ctl09$SendMessageBtn',''); return false;" id="${P}_MessagesGV_ctl09_SendMessageBtn">Send</a>
    </td></tr>` : '';
  return `<html><body><form method="post" action="${action}" id="aspnetForm">
    <input type="hidden" name="__VIEWSTATEX" value="vs2" />
    <div id="${P}_messageThreadHeaderDiv"><div id="${P}_RecipientsReadMode">Til: A</div>
      ${replyButton ? `<a href="#" onclick="__doPostBack('${N}$ReplyThreadBtn',''); return false;" id="${P}_ReplyThreadBtn">Besvar</a>` : ''}
    </div>
    <table id="${P}_MessagesGV">${msgs}${row}</table>
  </form></body></html>`;
}

describe('serializeForm', () => {
  test('hidden, visible, checked checkboxes, selected options, textareas; never files or buttons', () => {
    const doc = parse(`<html><body>
      <div class="aspNetHidden"><input type="hidden" name="__VIEWSTATEX" value="v" /></div>
      <form id="aspnetForm" action="./x.aspx">
        <input type="text" name="t" value="hej" />
        <input type="checkbox" name="on1" checked />
        <input type="checkbox" name="off1" />
        <input type="checkbox" name="withValue" value="yes" checked />
        <input type="radio" name="r" value="a" /><input type="radio" name="r" value="b" checked />
        <select name="s"><option value="1">a</option><option value="2" selected>b</option></select>
        <select name="first"><option value="x">x</option><option value="y">y</option></select>
        <textarea name="ta">linje 1
linje 2</textarea>
        <input type="file" name="f" />
        <input type="submit" name="go" value="Go" />
        <input type="text" name="dis" value="z" disabled />
        <input type="hidden" name="dup" value="1" /><input type="hidden" name="dup" value="2" />
      </form></body></html>`);
    const entries = serializeForm(doc);
    const names = entries.map(([n]) => n);
    assert.deepEqual(entries.find(([n]) => n === '__VIEWSTATEX'), ['__VIEWSTATEX', 'v']);
    assert.deepEqual(entries.find(([n]) => n === 't'), ['t', 'hej']);
    assert.deepEqual(entries.find(([n]) => n === 'on1'), ['on1', 'on']);
    assert.equal(names.includes('off1'), false);
    assert.deepEqual(entries.find(([n]) => n === 'withValue'), ['withValue', 'yes']);
    assert.deepEqual(entries.filter(([n]) => n === 'r'), [['r', 'b']]);
    assert.deepEqual(entries.find(([n]) => n === 's'), ['s', '2']);
    assert.deepEqual(entries.find(([n]) => n === 'first'), ['first', 'x']);
    assert.match(entries.find(([n]) => n === 'ta')![1], /linje 1\s+linje 2/);
    assert.equal(names.includes('f'), false);
    assert.equal(names.includes('go'), false);
    assert.equal(names.includes('dis'), false);
    assert.deepEqual(entries.filter(([n]) => n === 'dup'), [['dup', '1'], ['dup', '2']]);
  });

  test('overrides replace every entry of a name; null removes it', () => {
    const doc = parse(composeHtml());
    const fields = entriesToRecord(buildPostFields(doc, {
      __EVENTTARGET: 'x',
      [`${N}$RepliesNotAllowedChkBox`]: null,
      [`${N}$MessagesGV$ctl02$EditModeHeaderTitleTB$tb`]: 'Emne',
    }));
    assert.equal(fields.__EVENTTARGET, 'x');
    assert.equal(fields[`${N}$MessagesGV$ctl02$EditModeHeaderTitleTB$tb`], 'Emne');
    assert.equal(`${N}$RepliesNotAllowedChkBox` in fields, false);
    assert.equal(fields.__VIEWSTATEX, 'vs1');
  });
});

describe('postbackOf', () => {
  test('reads __doPostBack from onclick (entities too) and href, and WebForm_PostBackOptions', () => {
    const doc = parse(`<a id="a" href="#" onclick="javascript:__doPostBack(&#39;t$1&#39;,&#39;DEL$0&#39;); return false;">x</a>
      <a id="b" href="javascript:__doPostBack('t$2','')">y</a>
      <a id="c" href="javascript:WebForm_DoPostBackWithOptions(new WebForm_PostBackOptions(&quot;t$3&quot;, &quot;&quot;, true, &quot;&quot;, &quot;&quot;, false, true))">z</a>
      <a id="d" href="https://example.invalid/">plain</a>`);
    assert.deepEqual(postbackOf(doc.getElementById('a')), { target: 't$1', arg: 'DEL$0' });
    assert.deepEqual(postbackOf(doc.getElementById('b')), { target: 't$2', arg: '' });
    assert.deepEqual(postbackOf(doc.getElementById('c')), { target: 't$3', arg: '' });
    assert.equal(postbackOf(doc.getElementById('d')), null);
  });
});

describe('form sanity check (7.3)', () => {
  test('passes on a good compose form', () => {
    assert.deepEqual(checkComposeForm(parse(composeHtml()), URL_COMPOSE, '94'), { ok: true, missing: [] });
  });

  test('fails for each element we strip', () => {
    assert.deepEqual(checkComposeForm(parse(composeHtml({ withAddButton: false })), URL_COMPOSE, '94').missing, ['AddRecipientBtn']);
    assert.deepEqual(checkComposeForm(parse(composeHtml({ writingRows: 0 })), URL_COMPOSE, '94').missing, ['writing_row']);
    assert.deepEqual(checkComposeForm(parse(composeHtml({ writingRows: 2 })), URL_COMPOSE, '94').missing, ['writing_row_count']);
    assert.deepEqual(checkComposeForm(parse(composeHtml({ viewstate: false })), URL_COMPOSE, '94').missing, ['viewstate']);
    assert.deepEqual(checkComposeForm(parse(composeHtml({ action: 'https://www.lectio.dk/lectio/95/beskeder2.aspx' })), URL_COMPOSE, '94').missing, ['form_action']);
    assert.deepEqual(checkComposeForm(parse(composeHtml({ action: '/lectio/94/login.aspx' })), URL_COMPOSE, '94').missing, ['form_action', 'login_page']);
  });

  test('reply: one writing row, or ReplyThreadBtn when the row may be closed', () => {
    const url = 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=1';
    assert.equal(checkReplyForm(parse(threadHtml()), url, '94').ok, true);
    assert.deepEqual(checkReplyForm(parse(threadHtml({ replyRow: false })), url, '94').missing, ['writing_row']);
    assert.equal(checkReplyForm(parse(threadHtml({ replyRow: false })), url, '94', { allowClosedRow: true }).ok, true);
    assert.deepEqual(checkReplyForm(parse(threadHtml({ replyRow: false, replyButton: false })), url, '94', { allowClosedRow: true }).missing, ['writing_row']);
  });

  test('form action resolves against the document URL', () => {
    assert.equal(resolveFormAction(parse(composeHtml()), URL_COMPOSE), 'https://www.lectio.dk/lectio/94/beskeder2.aspx');
  });
});

describe('writing row', () => {
  test('field names by suffix, maxlength, attach target', () => {
    const row = readWritingRow(parse(composeHtml()))!;
    assert.equal(row.send.target, `${N}$MessagesGV$ctl02$SendMessageBtn`);
    assert.equal(row.titleName, `${N}$MessagesGV$ctl02$EditModeHeaderTitleTB$tb`);
    assert.equal(row.bodyName, `${N}$MessagesGV$ctl02$EditModeContentBBTB$TbxNAME$tb`);
    assert.equal(row.titleMaxLength, 100);
    assert.equal(row.attachTarget, `${N}$MessagesGV$ctl02$AttachmentDocChooser`);
    const reply = readWritingRow(parse(threadHtml()))!;
    assert.equal(reply.titleValue, 'Re: Hej');
    assert.equal(reply.notifyName, `${N}$MessagesGV$ctl09$notify`);
  });

  test('no-reply checkbox only with Lectio\'s label', () => {
    assert.deepEqual(readNoReplyCheckbox(parse(composeHtml())), { name: `${N}$RepliesNotAllowedChkBox`, label: 'Skal ikke kunne besvares', checked: false });
    assert.equal(readNoReplyCheckbox(parse(threadHtml())), null);
  });
});

describe('answer predicates', () => {
  test('6.2/6.3 recipients grew or shrank, ignoring "no records"', () => {
    const empty = parse(composeHtml());
    const one = parse(composeHtml({ recipients: ['Anna'] }));
    const two = parse(composeHtml({ recipients: ['Anna', 'Bo'] }));
    assert.equal(recipientAdded(empty, one), true);
    assert.equal(recipientAdded(one, one), false);
    assert.equal(recipientAdded(one, parse(threadHtml())), false);
    assert.equal(recipientRemoved(two, one), true);
    assert.equal(recipientRemoved(one, one), false);
  });

  test('6.4 attachments grew and contain the file', () => {
    const before = parse(composeHtml());
    const after = parse(composeHtml({ attachments: ['skema.pdf'] }));
    assert.deepEqual(attachmentNames(after), ['skema.pdf']);
    assert.equal(attachmentAdded(before, after, 'skema.pdf'), true);
    assert.equal(attachmentAdded(before, after, 'andet.docx'), false);
    assert.equal(attachmentAdded(after, after, 'skema.pdf'), false);
  });

  test('6.6a reply row opened', () => {
    assert.equal(replyRowOpened(parse(threadHtml())), true);
    assert.equal(replyRowOpened(parse(threadHtml({ replyRow: false }))), false);
  });

  test('6.7 send answers: sent / validation / unknown / logged out', () => {
    assert.deepEqual(classifySendAnswer(parse(threadHtml())), { kind: 'sent' });
    assert.deepEqual(classifySendAnswer(parse(composeHtml({ validation: 'Du skal angive et emne' }))), { kind: 'validation', messages: ['Du skal angive et emne'] });
    assert.deepEqual(classifySendAnswer(parse(composeHtml())), { kind: 'unknown' });
    assert.deepEqual(classifySendAnswer(parse('<html><body><p>Fejl</p></body></html>')), { kind: 'unknown' });
    assert.deepEqual(classifySendAnswer(parse('<html><body><form id="aspnetForm" action="login.aspx"></form></body></html>')), { kind: 'session_expired' });
  });

  test('document kinds and selected folder', () => {
    assert.equal(docKind(parse(composeHtml())), 'compose');
    assert.equal(docKind(parse(threadHtml())), 'thread');
    const list = parse(`<div id="s_m_Content_Content_ListGridSelectionTree"><div lec-node-id="-80"><div class="TreeNode-container"><a class="TreeNode selectedFolder">Sendte</a></div></div></div><table id="s_m_Content_Content_threadGV_ctl00"></table>`);
    assert.equal(docKind(list), 'list');
    assert.equal(selectedFolderId(list), '-80');
  });
});

// Real April 2026 captures, when present locally (never committed).
const FIXTURE_DIR = new URL('../../extension/lectio-html/lectio/94/', import.meta.url).pathname;
const composeFixture = `${FIXTURE_DIR}beskeder2-compose.html`;
const threadFixture = `${FIXTURE_DIR}beskeder2-threadview.html`;
describe('real Lectio captures (skipped when absent)', () => {
  test('compose capture passes the sanity check and serializes its writing row', { skip: !existsSync(composeFixture) }, () => {
    const doc = parse(readFileSync(composeFixture, 'utf8'));
    assert.deepEqual(checkComposeForm(doc, URL_COMPOSE, '94'), { ok: true, missing: [] });
    assert.equal(docKind(doc), 'compose');
    const row = readWritingRow(doc)!;
    assert.match(row.send.target, /\$SendMessageBtn$/);
    assert.ok(readNoReplyCheckbox(doc)?.label.startsWith('Skal ikke kunne besvares'));
    const names = serializeForm(doc).map(([n]) => n);
    assert.ok(names.includes('__VIEWSTATEX') || names.includes('__VIEWSTATE'));
    assert.ok(names.includes(row.bodyName));
  });

  test('thread capture passes the reply check', { skip: !existsSync(threadFixture) }, () => {
    const doc = parse(readFileSync(threadFixture, 'utf8'));
    assert.equal(docKind(doc), 'thread');
    assert.equal(checkReplyForm(doc, 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=1', '94').ok, true);
  });
});
