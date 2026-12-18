// ── Lectio Beskeder forms: serialization, sanity checks, answer predicates ──
//
// Pure DOM helpers (work on the live page, DOMParser documents and linkedom).
// Every write starts from the document Lectio returned for that flow; this
// module serializes that document's whole form the way a browser would and
// decides, before and after the POST, whether the form and the answer look
// the way we expect. Field and control names are matched by suffix, never by
// ASP.NET's shifting `ctlNN` indices.

export type FormEntries = Array<[string, string]>;

const SKIPPED_INPUT_TYPES = new Set(['submit', 'button', 'image', 'reset', 'file']);

function formRoot(doc: Document): ParentNode {
  return doc.getElementById('aspnetForm') ?? doc;
}

function isDisabled(el: Element): boolean {
  return el.hasAttribute('disabled');
}

function inputValue(el: HTMLInputElement): string {
  const prop = (el as { value?: unknown }).value;
  if (typeof prop === 'string') return prop;
  return el.getAttribute('value') ?? '';
}

function isChecked(el: HTMLInputElement): boolean {
  const prop = (el as { checked?: unknown }).checked;
  if (typeof prop === 'boolean') return prop;
  return el.hasAttribute('checked');
}

function textareaValue(el: HTMLTextAreaElement): string {
  const prop = (el as { value?: unknown }).value;
  if (typeof prop === 'string') return prop;
  return el.textContent ?? '';
}

/**
 * Serialize the ASP.NET form the way a browser submits it: hidden fields,
 * visible text-like inputs, checked checkboxes/radios, the selected options of
 * every select and textareas. Never file inputs, buttons or disabled controls.
 * Hidden fields that ASP.NET renders outside `<form>` (in `aspNetHidden`
 * blocks) are included too. Duplicate names are kept in document order.
 */
export function serializeForm(doc: Document): FormEntries {
  const entries: FormEntries = [];
  const seenHidden = new Set<Element>();
  const root = formRoot(doc);
  const elements = Array.from(root.querySelectorAll('input[name], select[name], textarea[name]'));
  // __VIEWSTATE & co. may sit outside the form element in a sibling block.
  if (root !== doc) {
    for (const el of Array.from(doc.querySelectorAll('input[type="hidden"][name]'))) {
      if (!root.contains(el)) elements.unshift(el);
    }
  }
  for (const el of elements) {
    const name = el.getAttribute('name')?.trim();
    if (!name || isDisabled(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const input = el as HTMLInputElement;
      const type = (input.getAttribute('type') || 'text').toLowerCase();
      if (SKIPPED_INPUT_TYPES.has(type)) continue;
      if (type === 'checkbox' || type === 'radio') {
        if (isChecked(input)) entries.push([name, input.getAttribute('value') ?? 'on']);
        continue;
      }
      if (type === 'hidden') {
        if (seenHidden.has(el)) continue;
        seenHidden.add(el);
      }
      entries.push([name, inputValue(input)]);
    } else if (tag === 'select') {
      const select = el as HTMLSelectElement;
      const options = Array.from(select.querySelectorAll('option'));
      const multiple = select.hasAttribute('multiple');
      let selected = options.filter((o) => (o as HTMLOptionElement).selected === true || o.hasAttribute('selected'));
      if (!multiple && selected.length === 0 && options.length > 0) selected = [options[0]];
      if (!multiple) selected = selected.slice(-1);
      for (const option of selected) entries.push([name, option.getAttribute('value') ?? option.textContent ?? '']);
    } else if (tag === 'textarea') {
      entries.push([name, textareaValue(el as HTMLTextAreaElement)]);
    }
  }
  return entries;
}

/**
 * Serialized form with overrides applied. An override replaces every entry of
 * that name; `null` removes it (an unticked checkbox).
 */
export function buildPostFields(doc: Document, overrides: Record<string, string | null>): FormEntries {
  const names = new Set(Object.keys(overrides));
  const out: FormEntries = serializeForm(doc).filter(([name]) => !names.has(name));
  for (const [name, value] of Object.entries(overrides)) {
    if (value !== null) out.push([name, value]);
  }
  return out;
}

/** Entries → record (last value wins). Only for callers that need one value per name. */
export function entriesToRecord(entries: FormEntries): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of entries) out[name] = value;
  return out;
}

// ── Names, controls and postback targets by suffix ─────────────────────

/** First field whose `name` ends with `suffix` (e.g. `$EditModeHeaderTitleTB$tb`). */
export function fieldBySuffix<T extends Element = HTMLInputElement>(scope: ParentNode, suffix: string): T | null {
  return (scope.querySelector(`[name$="${cssEscape(suffix)}"]`) as T | null);
}

export function fieldNameBySuffix(scope: ParentNode, suffix: string): string {
  return fieldBySuffix(scope, suffix)?.getAttribute('name') ?? '';
}

/** First element whose `id` ends with `suffix` (e.g. `_AddRecipientBtn`). */
export function byIdSuffix<T extends Element = HTMLElement>(scope: ParentNode, suffix: string): T | null {
  return scope.querySelector(`[id$="${cssEscape(suffix)}"]`) as T | null;
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

function decodeEntities(value: string): string {
  return value.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

export interface Postback {
  target: string;
  arg: string;
}

/**
 * Lectio's postback for a control: `__doPostBack('t','a')` in onclick/href,
 * or `WebForm_PostBackOptions("t", "a", …)`. Null for plain links.
 */
export function postbackOf(el: Element | null | undefined): Postback | null {
  if (!el) return null;
  for (const attr of ['onclick', 'href', 'onchange']) {
    const raw = el.getAttribute(attr);
    if (!raw) continue;
    const text = decodeEntities(raw);
    const direct = text.match(/__doPostBack\(\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/)
      || text.match(/__doPostBack\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/);
    if (direct) return { target: direct[1], arg: direct[2] };
    const options = text.match(/WebForm_PostBackOptions\(\s*"([^"]*)"\s*,\s*"([^"]*)"/);
    if (options) return { target: options[1], arg: options[2] };
  }
  return null;
}

/** Postback of the first control whose id ends with `suffix`. */
export function postbackBySuffix(scope: ParentNode, suffix: string): Postback | null {
  return postbackOf(byIdSuffix(scope, suffix));
}

/** The form's action resolved against the document's URL. */
export function resolveFormAction(doc: Document, docUrl: string): string {
  const form = doc.getElementById('aspnetForm');
  const raw = form?.getAttribute('action') || '';
  try {
    return new URL(raw || docUrl, docUrl).href;
  } catch {
    return docUrl;
  }
}

/** True when `url` is this school's beskeder2.aspx (any query). */
export function isSchoolBeskederUrl(url: string, schoolId: string): boolean {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)lectio\.dk$/i.test(parsed.hostname)) return false;
    return parsed.pathname.toLowerCase() === `/lectio/${schoolId}/beskeder2.aspx`;
  } catch {
    return false;
  }
}

// ── Document kinds ─────────────────────────────────────────────────────

export type BeskederDocKind = 'list' | 'thread' | 'compose' | 'login' | 'unknown';

export function isLoginDoc(doc: Document): boolean {
  const action = doc.getElementById('aspnetForm')?.getAttribute('action') || '';
  if (/login\.aspx/i.test(action)) return true;
  if (doc.querySelector('#m_Content_schoolkode, #s_m_Content_schoolkode')) return true;
  return !!doc.querySelector('input[type="password"]');
}

export function isComposeDoc(doc: Document): boolean {
  return !!byIdSuffix(doc, 'MessageThreadCtrl_RecipientsEditMode') || !!byIdSuffix(doc, '_addRecipientDD_inp');
}

export function isThreadDoc(doc: Document): boolean {
  return !isComposeDoc(doc)
    && !!byIdSuffix(doc, 'MessageThreadCtrl_messageThreadHeaderDiv')
    && !!byIdSuffix(doc, 'MessageThreadCtrl_MessagesGV');
}

export function isListDoc(doc: Document): boolean {
  return !isComposeDoc(doc) && !isThreadDoc(doc)
    && (!!doc.querySelector('[id$="_threadGV_ctl00"]') || !!doc.getElementById('s_m_Content_Content_ListGridSelectionTree'));
}

export function docKind(doc: Document): BeskederDocKind {
  if (isLoginDoc(doc)) return 'login';
  if (isComposeDoc(doc)) return 'compose';
  if (isThreadDoc(doc)) return 'thread';
  if (isListDoc(doc)) return 'list';
  return 'unknown';
}

// ── Writing rows (compose and reply) ───────────────────────────────────

/** A MessagesGV row with a textarea and a SendMessageBtn: the open writing row. */
export function writingRows(doc: Document): Element[] {
  const rows = new Set<Element>();
  for (const send of Array.from(doc.querySelectorAll('[id$="_SendMessageBtn"]'))) {
    const row = send.closest('tr') ?? send.parentElement;
    if (row && row.querySelector('textarea')) rows.add(row);
  }
  return Array.from(rows);
}

export interface WritingRow {
  row: Element;
  send: Postback;
  titleName: string;
  bodyName: string;
  titleValue: string;
  titleMaxLength: number | null;
  notifyName: string;
  attachTarget: string;
  attachFieldName: string;
}

/** The single open writing row with its field names, or null. */
export function readWritingRow(doc: Document): WritingRow | null {
  const rows = writingRows(doc);
  if (rows.length !== 1) return null;
  const row = rows[0];
  const send = postbackOf(row.querySelector('[id$="_SendMessageBtn"]'));
  const title = fieldBySuffix<HTMLInputElement>(row, '$EditModeHeaderTitleTB$tb')
    ?? row.querySelector<HTMLInputElement>('input[id$="EditModeHeaderTitleTB_tb"]');
  const body = row.querySelector<HTMLTextAreaElement>('textarea[name$="$tb"], textarea');
  if (!send || !body) return null;
  const attach = fieldBySuffix<HTMLInputElement>(row, '$selectedDocumentId') ?? fieldBySuffix<HTMLInputElement>(doc, '$selectedDocumentId');
  const attachFieldName = attach?.getAttribute('name') ?? '';
  const notify = row.querySelector('select[name]') ?? null;
  const max = Number(title?.getAttribute('maxlength'));
  return {
    row,
    send,
    titleName: title?.getAttribute('name') ?? '',
    bodyName: body.getAttribute('name') ?? '',
    titleValue: title ? inputValue(title) : '',
    titleMaxLength: Number.isFinite(max) && max > 0 ? max : null,
    notifyName: notify?.getAttribute('name') ?? '',
    attachTarget: attachFieldName.replace(/\$selectedDocumentId$/, ''),
    attachFieldName,
  };
}

// ── Sanity checks (spec 7.3) ───────────────────────────────────────────

export interface FormCheck {
  ok: boolean;
  /** Static selector names of what is missing or off (telemetry-safe). */
  missing: string[];
}

function commonChecks(doc: Document, docUrl: string, schoolId: string, missing: string[]): void {
  const hasViewState = !!doc.querySelector('input[name="__VIEWSTATEX"], input[name="__VIEWSTATE"]');
  if (!hasViewState) missing.push('viewstate');
  if (!doc.getElementById('aspnetForm')) missing.push('aspnetForm');
  else if (!isSchoolBeskederUrl(resolveFormAction(doc, docUrl), schoolId)) missing.push('form_action');
  if (isLoginDoc(doc)) missing.push('login_page');
}

/** Compose: recipient box + id + add button, exactly one writing row with title, textarea and Send. */
export function checkComposeForm(doc: Document, docUrl: string, schoolId: string): FormCheck {
  const missing: string[] = [];
  if (!byIdSuffix(doc, '_addRecipientDD_inp')) missing.push('addRecipientDD_inp');
  if (!byIdSuffix(doc, '_addRecipientDD_inpid')) missing.push('addRecipientDD_inpid');
  if (!postbackBySuffix(doc, '_AddRecipientBtn')) missing.push('AddRecipientBtn');
  const rows = writingRows(doc);
  if (rows.length !== 1) missing.push(rows.length === 0 ? 'writing_row' : 'writing_row_count');
  else {
    if (!rows[0].querySelector('input[id$="EditModeHeaderTitleTB_tb"]')) missing.push('EditModeHeaderTitleTB');
    if (!postbackOf(rows[0].querySelector('[id$="_SendMessageBtn"]'))) missing.push('SendMessageBtn');
  }
  commonChecks(doc, docUrl, schoolId, missing);
  return { ok: missing.length === 0, missing };
}

/** Reply: MessagesGV and exactly one writing row, or (to open one) ReplyThreadBtn. */
export function checkReplyForm(doc: Document, docUrl: string, schoolId: string, opts: { allowClosedRow?: boolean } = {}): FormCheck {
  const missing: string[] = [];
  if (!byIdSuffix(doc, 'MessageThreadCtrl_MessagesGV')) missing.push('MessagesGV');
  const rows = writingRows(doc);
  if (rows.length > 1) missing.push('writing_row_count');
  else if (rows.length === 0) {
    if (!opts.allowClosedRow || !replyThreadPostback(doc)) missing.push('writing_row');
  } else if (!postbackOf(rows[0].querySelector('[id$="_SendMessageBtn"]'))) missing.push('SendMessageBtn');
  commonChecks(doc, docUrl, schoolId, missing);
  return { ok: missing.length === 0, missing };
}

/** Lectio's "Besvar tråd" postback (in the thread control, not the page header copy). */
export function replyThreadPostback(doc: Document): Postback | null {
  return postbackBySuffix(doc, 'MessageThreadCtrl_ReplyThreadBtn') ?? postbackBySuffix(doc, '_ReplyThreadBtn');
}

// ── Answer predicates (spec 6.x) ───────────────────────────────────────

/** Recipient rows in ThreadRecipientsGV, excluding "no records". */
export function recipientRowCount(doc: Document): number {
  const table = byIdSuffix(doc, '_ThreadRecipientsGV');
  if (!table) return 0;
  return Array.from(table.querySelectorAll('tr')).filter((tr) => !tr.querySelector('.noRecord') && !!tr.querySelector('td')
    && (tr.textContent ?? '').trim().length > 0).length;
}

export function recipientNames(doc: Document): string[] {
  const table = byIdSuffix(doc, '_ThreadRecipientsGV');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tr'))
    .filter((tr) => !tr.querySelector('.noRecord'))
    .map((tr) => (tr.querySelector('td')?.textContent ?? '').trim())
    .filter(Boolean);
}

/** 6.2: the add worked when the answer is still compose and has more recipient rows. */
export function recipientAdded(before: Document, after: Document): boolean {
  return isComposeDoc(after) && recipientRowCount(after) > recipientRowCount(before);
}

/** 6.3 */
export function recipientRemoved(before: Document, after: Document): boolean {
  return isComposeDoc(after) && recipientRowCount(after) < recipientRowCount(before);
}

/** File names in AttachmentsGV (writing row's grid). */
export function attachmentNames(doc: Document): string[] {
  const names: string[] = [];
  for (const table of Array.from(doc.querySelectorAll('table[id*="AttachmentsGV"]'))) {
    for (const row of Array.from(table.querySelectorAll('tr'))) {
      if (!row.querySelector('a[onclick*="__doPostBack"], a[href*="__doPostBack"]')) continue;
      const name = (row.querySelector('a[href*="LectioFileHandler"], a[href*="dokumenthent"], a[href*="GetFile"]')?.textContent
        ?? row.querySelector('td')?.textContent ?? '').trim();
      if (name) names.push(name);
    }
  }
  return names;
}

function normalizeFileName(name: string): string {
  return name.normalize('NFC').trim().toLowerCase();
}

/** 6.4: the grid grew and contains the file (Lectio may rewrite odd characters). */
export function attachmentAdded(before: Document, after: Document, fileName: string): boolean {
  const prev = attachmentNames(before);
  const next = attachmentNames(after);
  if (next.length <= prev.length) return false;
  const want = normalizeFileName(fileName);
  const stem = want.replace(/\.[^.]+$/, '');
  return next.some((name) => {
    const have = normalizeFileName(name);
    return have === want || have.startsWith(stem.slice(0, Math.max(4, stem.length - 4)));
  });
}

/** 6.6a: the answer has exactly one writing row. */
export function replyRowOpened(after: Document): boolean {
  return isThreadDoc(after) && writingRows(after).length === 1;
}

/** Visible validation text on a compose answer (ignoring the "maksimalt N tegn" hint). */
export function validationMessages(doc: Document): string[] {
  const out: string[] = [];
  const nodes = doc.querySelectorAll('.validation-summary-errors, .field-validation-error, .alert, [id$="_lv"]');
  for (const node of Array.from(nodes)) {
    const style = (node.getAttribute('style') || '').replace(/\s/g, '').toLowerCase();
    if (style.includes('display:none') || style.includes('visibility:hidden')) continue;
    const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text || /maksimalt\s+v(æ|ae)re\s+\d+\s+tegn/i.test(text)) continue;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

export type SendAnswer =
  | { kind: 'sent' }
  | { kind: 'validation'; messages: string[] }
  | { kind: 'session_expired' }
  | { kind: 'unknown' };

/**
 * 6.7: a new message was sent when the answer is not compose, shows no
 * validator, and is a thread or a list. Still compose with validator text →
 * nothing was sent. Anything else (login page aside) → unknown.
 */
export function classifySendAnswer(doc: Document): SendAnswer {
  if (isLoginDoc(doc)) return { kind: 'session_expired' };
  if (isComposeDoc(doc)) {
    const messages = validationMessages(doc);
    return messages.length ? { kind: 'validation', messages } : { kind: 'unknown' };
  }
  if (doc.querySelector('.validation-summary-errors, .field-validation-error')) return { kind: 'unknown' };
  if (isThreadDoc(doc) || isListDoc(doc)) return { kind: 'sent' };
  return { kind: 'unknown' };
}

/** 6.15: the tree's selected node is the folder we asked for. */
export function selectedFolderId(doc: Document): string | null {
  const selected = doc.querySelector('#s_m_Content_Content_ListGridSelectionTree .selectedFolder, [id$="ListGridSelectionTree"] .selectedFolder');
  const node = selected?.closest('[lec-node-id]');
  return node?.getAttribute('lec-node-id') ?? null;
}

/** "Skal ikke kunne besvares": only when Lectio renders it, with Lectio's own label. */
export function readNoReplyCheckbox(doc: Document): { name: string; label: string; checked: boolean } | null {
  const box = doc.querySelector<HTMLInputElement>('input[type="checkbox"][id*="Replies"]');
  if (!box) return null;
  const id = box.getAttribute('id') ?? '';
  const label = (id ? doc.querySelector(`label[for="${cssEscape(id)}"]`)?.textContent : '') ?? '';
  return {
    name: box.getAttribute('name') ?? '',
    label: label.replace(/\s+/g, ' ').trim(),
    checked: isChecked(box),
  };
}
