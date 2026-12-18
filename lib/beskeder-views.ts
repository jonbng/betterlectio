// ── Read models for the Beskeder compose and thread docs ────────────────
//
// Plain data read from a Lectio document (live page or DOMParser output).
// Nothing here keeps a reference to a DOM element, so the app can render a
// detached document and post its form later.

import {
  byIdSuffix,
  postbackOf,
  readNoReplyCheckbox,
  readWritingRow,
  replyThreadPostback,
  writingRows,
  type Postback,
} from './beskeder-form';

export interface ComposeRecipientView {
  name: string;
  contextId: string | null;
  remove: Postback | null;
}

export interface AttachmentView {
  name: string;
  remove: Postback | null;
  href: string | null;
}

export interface ComposeView {
  recipients: ComposeRecipientView[];
  subject: string;
  subjectMaxLength: number | null;
  body: string;
  noReply: { label: string; checked: boolean } | null;
  attachments: AttachmentView[];
  canAttach: boolean;
  /** "Ny tråd med samme modtagere": Lectio's compose arrives prefilled. */
}

function contextIdOf(el: Element | null): string | null {
  if (!el) return null;
  const node = el.matches('[data-lectioContextCard], [data-lectiocontextcard]')
    ? el
    : el.querySelector('[data-lectioContextCard], [data-lectiocontextcard]');
  return node?.getAttribute('data-lectioContextCard') || node?.getAttribute('data-lectiocontextcard') || null;
}

/** Recipient rows in ThreadRecipientsGV (skipping "no records"). */
export function readComposeRecipients(doc: Document): ComposeRecipientView[] {
  const table = byIdSuffix(doc, '_ThreadRecipientsGV');
  if (!table) return [];
  const out: ComposeRecipientView[] = [];
  for (const row of Array.from(table.querySelectorAll('tr'))) {
    if (row.querySelector('.noRecord')) continue;
    const cell = row.querySelector('td');
    const name = (cell?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const link = Array.from(row.querySelectorAll('a')).find((a) => !!postbackOf(a));
    out.push({ name, contextId: contextIdOf(cell ?? null), remove: postbackOf(link ?? null) });
  }
  return out;
}

/** Files in the (single open) writing row's AttachmentsGV. */
export function readAttachments(scope: ParentNode): AttachmentView[] {
  const out: AttachmentView[] = [];
  for (const table of Array.from(scope.querySelectorAll('table[id*="AttachmentsGV"]'))) {
    for (const row of Array.from(table.querySelectorAll('tr'))) {
      const remove = Array.from(row.querySelectorAll('a')).map((a) => postbackOf(a)).find(Boolean) ?? null;
      if (!remove) continue;
      const link = row.querySelector<HTMLAnchorElement>('a[href*="LectioFileHandler"], a[href*="dokumenthent"], a[href*="GetFile"]');
      const name = (link?.textContent ?? row.querySelector('td')?.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      out.push({ name, remove, href: link?.getAttribute('href') ?? null });
    }
  }
  return out;
}

export function readComposeView(doc: Document): ComposeView {
  const row = readWritingRow(doc);
  const rowEl = row?.row ?? null;
  const body = rowEl?.querySelector('textarea');
  const noReply = readNoReplyCheckbox(doc);
  return {
    recipients: readComposeRecipients(doc),
    subject: row?.titleValue ?? '',
    subjectMaxLength: row?.titleMaxLength ?? null,
    body: (body?.textContent ?? '').trim(),
    noReply: noReply && noReply.name ? { label: noReply.label, checked: noReply.checked } : null,
    attachments: rowEl ? readAttachments(rowEl) : [],
    canAttach: !!row?.attachFieldName && !!row.attachTarget,
  };
}

// ── Thread doc: what the header and composer can offer ─────────────────

export interface NotifyOption {
  value: string;
  label: string;
}

export interface ThreadActions {
  flag: Postback | null;
  /** Best guess from Lectio's label ("Fjern flag" vs "Flag besked"). */
  flagged: boolean | null;
  delete: Postback | null;
  sameReceivers: Postback | null;
  replyThread: Postback | null;
  /** The open writing row's notify select, rendered by us. */
  notify: { name: string; options: NotifyOption[]; value: string } | null;
  /** The thread is being edited (inputs in the header): not supported here. */
  headerInEditMode: boolean;
  hasWritingRow: boolean;
}

function controlBySuffixes(doc: Document, suffixes: string[]): Element | null {
  for (const suffix of suffixes) {
    const el = byIdSuffix(doc, suffix);
    if (el && postbackOf(el)) return el;
  }
  return null;
}

export function readThreadActions(doc: Document): ThreadActions {
  const flagEl = controlBySuffixes(doc, [
    'MessageThreadCtrl_FlagThreadHeaderBtnDesktop',
    'MessageThreadCtrl_FlagThreadHeaderOutsideBtn',
    '_FlagThreadHeaderBtn2',
  ]);
  const flagText = (flagEl?.textContent ?? '').toLowerCase();
  const flagged = !flagEl ? null : /fjern|afflag|unflag/.test(flagText) ? true : /flag/.test(flagText) ? false : null;
  const deleteEl = controlBySuffixes(doc, ['MessageThreadCtrl_MarkThreadAsDeletedBtnDesktop', '_MarkThreadAsDeletedBtn']);
  const sameEl = controlBySuffixes(doc, ['MessageThreadCtrl_NewMessageSameReceiversBtnDesktop', '_NewMessageSameReceiversBtn']);
  const row = readWritingRow(doc);
  let notify: ThreadActions['notify'] = null;
  if (row?.notifyName) {
    const select = row.row.querySelector('select[name]');
    if (select) {
      const options = Array.from(select.querySelectorAll('option')).map((o) => ({
        value: o.getAttribute('value') ?? (o.textContent ?? ''),
        label: (o.textContent ?? '').replace(/\s+/g, ' ').trim(),
      }));
      const selected = Array.from(select.querySelectorAll('option')).filter((o) => o.hasAttribute('selected')).pop();
      notify = {
        name: row.notifyName,
        options,
        value: selected?.getAttribute('value') ?? options[0]?.value ?? '',
      };
    }
  }
  const header = byIdSuffix(doc, 'MessageThreadCtrl_messageThreadHeaderDiv');
  const headerInEditMode = !!header?.querySelector('input[type="text"][id*="EditModeHeaderTitle"]') && !row;
  return {
    flag: postbackOf(flagEl),
    flagged,
    delete: postbackOf(deleteEl),
    sameReceivers: postbackOf(sameEl),
    replyThread: replyThreadPostback(doc),
    notify,
    headerInEditMode,
    hasWritingRow: writingRows(doc).length === 1,
  };
}

/** "Holdet 2x Ma", "Gruppen Kor": the plain-text (non-person) recipients of a thread. */
export function readThreadGroups(doc: Document): string[] {
  const box = byIdSuffix(doc, 'MessageThreadCtrl_RecipientsReadMode');
  if (!box) return [];
  const clone = box.cloneNode(true) as Element;
  clone.querySelectorAll('[data-lectioContextCard], [data-lectiocontextcard]').forEach((el) => el.remove());
  return (clone.textContent ?? '')
    .split(/[,;\n]+/)
    .map((part) => part.replace(/\s+/g, ' ').replace(/^(til|modtagere)\s*:\s*/i, '').trim())
    .filter((part) => /^(holdet|klassen|gruppen|hold|gruppe|klasse)\b/i.test(part));
}

// ── List doc controls ──────────────────────────────────────────────────

const THREAD_ID_IN_SCRIPT = /(?:VIEWTHREAD_|\$LB2\$_MC_\$_|(?:UN)?FLAGMESSAGE_|(?:UN)?READMESSAGE_|(?:UN)?HIDEMESSAGE_)(\d+)/;

/** threadId → the row's `_threadCB` checkbox name (bulk actions post the checked ones). */
export function threadCheckboxNames(doc: Document): Map<string, string> {
  const out = new Map<string, string>();
  const table = doc.querySelector('[id$="_threadGV_ctl00"]') ?? doc.querySelector('[id$="threadGV"]');
  if (!table) return out;
  for (const row of Array.from(table.querySelectorAll('tr'))) {
    const box = row.querySelector('input[type="checkbox"][id$="_threadCB"][name]');
    if (!box) continue;
    const html = (row.innerHTML || '').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const id = html.match(THREAD_ID_IN_SCRIPT)?.[1];
    if (id && !out.has(id)) out.set(id, box.getAttribute('name') ?? '');
  }
  return out;
}

export interface ListControls {
  markAllRead: Postback | null;
  showDeleted: Postback | null;
  search: { target: string; field: string } | null;
  bulk: { target: string; field: string } | null;
}

function firstPostback(doc: Document, suffixes: string[]): Postback | null {
  for (const suffix of suffixes) {
    const el = byIdSuffix(doc, suffix);
    const direct = postbackOf(el);
    if (direct) return direct;
    const inner = el ? Array.from(el.querySelectorAll('a')).map((a) => postbackOf(a)).find(Boolean) : null;
    if (inner) return inner;
  }
  return null;
}

export function readListControls(doc: Document): ListControls {
  const searchField = doc.querySelector('[name$="$SPSearchText$tb"]')?.getAttribute('name') ?? '';
  const searchBtn = firstPostback(doc, ['_SPSearchBtn']);
  const bulkSelect = doc.querySelector('select[name$="$MarkChkDD"]');
  const bulkName = bulkSelect?.getAttribute('name') ?? '';
  return {
    markAllRead: firstPostback(doc, ['_MarkReadButton', '_MarkReadButtonMobile']),
    showDeleted: firstPostback(doc, ['_ShowHiddenMessages', '_ShowHiddenMessagesMobile']),
    search: searchField
      ? { target: searchBtn?.target ?? searchField.replace(/\$SPSearchText\$tb$/, '$SPSearchBtn'), field: searchField }
      : null,
    bulk: bulkName ? { target: bulkName, field: bulkName } : null,
  };
}

/** Lectio's folder label on a list doc ("Nyeste", "Sendte beskeder", …). */
export function readFolderLabel(doc: Document): string {
  return (doc.querySelector('[id$="_MessageFolderLabel"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
}
