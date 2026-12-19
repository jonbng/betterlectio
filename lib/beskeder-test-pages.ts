// Synthetic Lectio Beskeder pages for unit tests (ids/names shaped like the
// April 2026 captures). Not real data; no private HTML is committed.

export const P = 's_m_Content_Content_MessageThreadCtrl';
export const N = 's$m$Content$Content$MessageThreadCtrl';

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
  const msgs = Array.from({ length: messages }, (_, i) => `<tr><td><div id="GridRowMessage"><div class="message-thread-message-sender"><span data-lectioContextCard="T9">Lærer A</span>, 1${i}-12-2026 10:0${i}</div><div class="message-thread-message-header">Hej</div><div class="message-thread-message-content">m${i}</div><a href="#" id="${P}_MessagesGV_ctl0${i + 2}_ReplyInNewThread" onclick="__doPostBack('${N}$MessagesGV$ctl0${i + 2}$ReplyInNewThread',''); return false;">Svar i ny tråd</a></div></td></tr>`).join('');
  const row = replyRow ? `<tr><td><div id="GridRowMessage" class="noprint">
      <input name="${N}$MessagesGV$ctl09$EditModeHeaderTitleTB$tb" id="${P}_MessagesGV_ctl09_EditModeHeaderTitleTB_tb" type="text" value="Re: Hej" />
      <textarea name="${N}$MessagesGV$ctl09$EditModeContentBBTB$TbxNAME$tb" id="${P}_MessagesGV_ctl09_EditModeContentBBTB_TbxNAME_tb"></textarea>
      <select name="${N}$MessagesGV$ctl09$notify"><option value="0">Ingen</option><option value="1" selected="selected">Alle</option></select>
      <a href="#" onclick="__doPostBack('${N}$MessagesGV$ctl09$SendMessageBtn',''); return false;" id="${P}_MessagesGV_ctl09_SendMessageBtn">Send</a>
    </div></td></tr>` : '';
  return `<html><body><form method="post" action="${action}" id="aspnetForm">
    <input type="hidden" name="__VIEWSTATEX" value="vs2" />
    <div id="${P}_messageThreadHeaderDiv"><div id="${P}_RecipientsReadMode">Til: A</div>
      ${replyButton ? `<a href="#" onclick="__doPostBack('${N}$ReplyThreadBtn',''); return false;" id="${P}_ReplyThreadBtn">Besvar</a>` : ''}
    </div>
    <table id="${P}_MessagesGV">${msgs}${row}</table>
  </form></body></html>`;
}

/** A list page with a folder tree and thread rows. */
export function listHtml(opts: { folder?: string; threads?: Array<{ id: string; subject: string; unread?: boolean }>; action?: string } = {}): string {
  const { folder = '-70', threads = [{ id: '1001', subject: 'Hej' }, { id: '1002', subject: 'Tur' }], action = './beskeder2.aspx' } = opts;
  const node = (id: string, name: string) => `<div lec-role="treeviewnodecontainer" lec-node-id="${id}"><div class="TreeNode-container"><a href="#" class="TreeNode${id === folder ? ' selectedFolder' : ''}"><div class="TreeNode-title">${name}</div></a></div></div>`;
  const rows = threads.map((t, i) => `<tr class="${t.unread ? 'unread' : ''}"><td><input type="checkbox" id="s_m_Content_Content_threadGV_ctl00_ctl0${i + 4}_threadCB" name="s$m$Content$Content$threadGV$ctl00$ctl0${i + 4}$threadCB" /></td><td><a href="#" onclick="__doPostBack('__Page','$LB2$_MC_$_${t.id}'); return false;">${t.subject}</a></td></tr>`).join('');
  return `<html><body><form method="post" action="${action}" id="aspnetForm">
    <input type="hidden" name="__VIEWSTATEX" value="vsl" />
    <div id="s_m_Content_Content_ListGridSelectionTree">${node('-70', 'Nyeste')}${node('-80', 'Sendte')}</div>
    <input name="s$m$Content$Content$SPSearchText$tb" id="s_m_Content_Content_SPSearchText_tb" type="text" value="" />
    <table id="s_m_Content_Content_threadGV_ctl00">${rows}</table>
  </form></body></html>`;
}
