// ── Beskeder writes (spec 6 + 7) ────────────────────────────────────────
//
// Every write: start from the flow's latest doc, check that the form looks
// the way we expect (7.3: otherwise nothing is posted), post the full form
// once, check Lectio's answer. Sends and replies additionally go through the
// persistent outbox (7.1): a send whose outcome is unknown is remembered,
// and the next Send of the same content re-reads Lectio before posting.
// Nothing here is ever retried automatically.

import {
  attachmentAdded,
  checkComposeForm,
  checkReplyForm,
  classifySendAnswer,
  readNoReplyCheckbox,
  readWritingRow,
  recipientAdded,
  replyRowOpened,
  replyThreadPostback,
  fieldNameBySuffix,
  postbackBySuffix,
  isComposeDoc,
  isThreadDoc,
  type Postback,
} from './beskeder-form';
import { readAttachments, readComposeRecipients, type AttachmentView } from './beskeder-views';
import {
  BeskederSessionLostError,
  isOutcomeUnknownError,
  selectedFolderOf,
  type BeskederSession,
  type LoadedDoc,
} from './beskeder-session';
import {
  beginSend,
  decideAfterVerify,
  decideBeforeSend,
  loadOutbox,
  settleSend,
  type OutboxContent,
  type OutboxEntry,
  type OutboxStore,
} from './beskeder-outbox';
import { SENT_FOLDER_ID } from './beskeder-route';
import { composeLanded, replyLanded, type WriteOutcome } from './write-verify';
import { parseThreadsFromDOM } from './beskeder-parser';
import { parseThreadFromDOM, type ThreadMessage } from './beskeder-thread-parser';
import { trackFormUnexpected, trackSendResult } from './beskeder-telemetry';
import { LectioUploadError, uploadDocumentToLectio, type LectioUploadResult } from './lectio-file-upload';

export interface WriteContext {
  session: BeskederSession;
  schoolId: string;
  outbox: { store: OutboxStore; key: string };
  now?: () => number;
  upload?: (file: File) => Promise<LectioUploadResult>;
  /** Telemetry hooks (tests pass no-ops). */
  track?: { send: typeof trackSendResult; unexpected: typeof trackFormUnexpected };
}

function clock(ctx: WriteContext): number {
  return ctx.now ? ctx.now() : Date.now();
}

function tracker(ctx: WriteContext) {
  return ctx.track ?? { send: trackSendResult, unexpected: trackFormUnexpected };
}

export type StepResult =
  | { kind: 'ok'; doc: LoadedDoc }
  /** The form did not look as expected: nothing was posted. */
  | { kind: 'unexpected'; missing: string[] }
  /** Lectio answered, but the change is not there. */
  | { kind: 'failed'; doc?: LoadedDoc }
  | { kind: 'too_large' }
  | { kind: 'session_lost' }
  /** No answer in time: the change may or may not have been made. */
  | { kind: 'timeout' }
  | { kind: 'error' };

function stepError(err: unknown): StepResult {
  if (err instanceof BeskederSessionLostError) return { kind: 'session_lost' };
  if (err instanceof LectioUploadError) {
    if (err.code === 'session_expired') return { kind: 'session_lost' };
    if (err.telemetry.http_status === 413) return { kind: 'too_large' };
    return { kind: 'failed' };
  }
  if (isOutcomeUnknownError(err)) return { kind: 'timeout' };
  return { kind: 'error' };
}

/** What the user has typed, kept in every compose postback (Lectio re-renders the fields). */
export interface ComposeDraftFields {
  subject: string;
  body: string;
  noReply: boolean;
}

function composeKeepFields(doc: Document, draft: ComposeDraftFields): Record<string, string | null> {
  const row = readWritingRow(doc);
  const fields: Record<string, string | null> = {};
  if (row?.titleName) fields[row.titleName] = draft.subject;
  if (row?.bodyName) fields[row.bodyName] = draft.body;
  const noReply = readNoReplyCheckbox(doc);
  if (noReply?.name) fields[noReply.name] = draft.noReply ? 'on' : null;
  return fields;
}

function checkCompose(ctx: WriteContext, loaded: LoadedDoc, flow: 'compose' | 'recipient' | 'attach'): string[] {
  const check = checkComposeForm(loaded.doc, loaded.url, ctx.schoolId);
  if (!check.ok) tracker(ctx).unexpected(flow, check.missing);
  return check.missing;
}

// ── 6.2 / 6.3 Recipients ───────────────────────────────────────────────

export async function addRecipient(
  ctx: WriteContext,
  loaded: LoadedDoc,
  recipient: { title: string; key: string },
  draft: ComposeDraftFields,
): Promise<StepResult> {
  const missing = checkCompose(ctx, loaded, 'recipient');
  if (missing.length) return { kind: 'unexpected', missing };
  const add = postbackBySuffix(loaded.doc, '_AddRecipientBtn')!;
  try {
    const next = await ctx.session.act(loaded, add.target, add.arg, {
      ...composeKeepFields(loaded.doc, draft),
      [fieldNameBySuffix(loaded.doc, '$addRecipientDD$inp')]: recipient.title,
      [fieldNameBySuffix(loaded.doc, '$addRecipientDD$inpid')]: recipient.key,
    });
    return recipientAdded(loaded.doc, next.doc) ? { kind: 'ok', doc: next } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}

/** Who the student clicked ✕ on. `contextId` is the doc's own id for the row (null when Lectio gives none). */
export interface RecipientRef {
  name: string;
  contextId: string | null;
}

function foldName(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function recipientMatches(doc: Document, who: RecipientRef) {
  const want = foldName(who.name);
  return readComposeRecipients(doc).filter((r) => (who.contextId ? r.contextId === who.contextId : !r.contextId && foldName(r.name) === want));
}

/**
 * Lectio's remove postback names a row number (DEL$<row>), not a person, and
 * earlier queued writes may have shifted the rows since the student clicked.
 * So the postback is looked up in the doc we are about to post, by who it is.
 * Not there any more: nothing is posted. The answer must have lost exactly
 * that recipient and nobody else.
 */
export async function removeRecipient(
  ctx: WriteContext,
  loaded: LoadedDoc,
  who: RecipientRef,
  draft: ComposeDraftFields,
): Promise<StepResult> {
  const before = recipientMatches(loaded.doc, who);
  if (before.length === 0) return { kind: 'ok', doc: loaded };
  const remove = before[0].remove;
  if (!remove) return { kind: 'unexpected', missing: ['ThreadRecipientsGV_DEL'] };
  const totalBefore = readComposeRecipients(loaded.doc).length;
  try {
    const next = await ctx.session.act(loaded, remove.target, remove.arg, composeKeepFields(loaded.doc, draft));
    const ok = isComposeDoc(next.doc)
      && readComposeRecipients(next.doc).length === totalBefore - 1
      && recipientMatches(next.doc, who).length === before.length - 1;
    return ok ? { kind: 'ok', doc: next } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}

// ── 6.4 / 6.5 Attachments (strictly one at a time) ─────────────────────

/** Warn (not block) above this size: the usual Lectio ceiling. */
export const LARGE_FILE_BYTES = 20 * 1024 * 1024;

export async function attachFile(
  ctx: WriteContext,
  loaded: LoadedDoc,
  file: File,
  draft: ComposeDraftFields | null,
): Promise<StepResult> {
  const row = readWritingRow(loaded.doc);
  if (!row?.attachFieldName || !row.attachTarget) {
    tracker(ctx).unexpected('attach', ['AttachmentDocChooser']);
    return { kind: 'unexpected', missing: ['AttachmentDocChooser'] };
  }
  try {
    const uploaded = await (ctx.upload ?? ((f: File) => uploadDocumentToLectio(f, ctx.schoolId)))(file);
    const fields: Record<string, string | null> = {
      ...(draft ? composeKeepFields(loaded.doc, draft) : {}),
      [row.attachFieldName]: JSON.stringify({ serializedId: uploaded.serializedId }),
    };
    const next = await ctx.session.act(loaded, row.attachTarget, 'documentId', fields);
    const ok = attachmentAdded(loaded.doc, next.doc, uploaded.uploadedFilename)
      || attachmentAdded(loaded.doc, next.doc, file.name);
    return ok ? { kind: 'ok', doc: next } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}

function writingRowAttachments(doc: Document): AttachmentView[] {
  const row = readWritingRow(doc);
  return readAttachments(row?.row ?? doc);
}

function attachmentMatches(doc: Document, fileName: string): AttachmentView[] {
  const want = foldName(fileName);
  return writingRowAttachments(doc).filter((a) => foldName(a.name) === want);
}

/** Same rule as removeRecipient: the DEL$<row> postback is looked up at run time, by file name. */
export async function removeAttachment(
  ctx: WriteContext,
  loaded: LoadedDoc,
  fileName: string,
  draft: ComposeDraftFields | null,
): Promise<StepResult> {
  const before = attachmentMatches(loaded.doc, fileName);
  if (before.length === 0) return { kind: 'ok', doc: loaded };
  const remove = before[0].remove;
  if (!remove) return { kind: 'unexpected', missing: ['AttachmentsGV_DEL'] };
  const totalBefore = writingRowAttachments(loaded.doc).length;
  try {
    const next = await ctx.session.act(loaded, remove.target, remove.arg, draft ? composeKeepFields(loaded.doc, draft) : {});
    const ok = writingRowAttachments(next.doc).length === totalBefore - 1
      && attachmentMatches(next.doc, fileName).length === before.length - 1;
    return ok ? { kind: 'ok', doc: next } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}

// ── Verification reads ─────────────────────────────────────────────────

/** Re-read Sendte beskeder and look for the new message (read-only GET). */
export async function verifyNewMessage(ctx: WriteContext, subject: string, startedAt: number): Promise<WriteOutcome> {
  try {
    const sent = await ctx.session.fetchDoc(ctx.session.url({ view: 'list', folderId: SENT_FOLDER_ID }), 'user');
    if (sent.kind !== 'list') return 'unknown';
    const folder = selectedFolderOf(sent);
    if (folder && folder !== SENT_FOLDER_ID) return 'unknown';
    ctx.session.putList(SENT_FOLDER_ID, sent);
    return composeLanded(parseThreadsFromDOM(sent.doc), subject, new Date(startedAt)) ? 'landed' : 'not_landed';
  } catch {
    return 'unknown';
  }
}

/** Re-read the thread (GET) and look for the reply. */
export async function verifyReply(
  ctx: WriteContext,
  threadId: string,
  body: string,
  before: { messages?: ThreadMessage[]; count?: number },
): Promise<{ outcome: WriteOutcome; doc?: LoadedDoc }> {
  try {
    const doc = await ctx.session.getThread(threadId, { force: true });
    const after = parseThreadFromDOM(doc.doc).messages;
    const baseline = before.messages ?? after.slice(0, Math.max(0, before.count ?? after.length));
    return { outcome: replyLanded(baseline, after, body) ? 'landed' : 'not_landed', doc };
  } catch {
    return { outcome: 'unknown' };
  }
}

// ── 6.6 / 6.7 Send ─────────────────────────────────────────────────────

export type SendResult =
  | { kind: 'sent'; doc: LoadedDoc | null; verified: boolean }
  /** An unconfirmed earlier send of this content turned out to have landed (verification). */
  | { kind: 'already_sent'; doc?: LoadedDoc }
  /** "Vi er ikke sikre…": [Tjek igen] [Send alligevel] (needs a second click). */
  | { kind: 'not_sure'; doc?: LoadedDoc }
  | { kind: 'validation'; messages: string[]; doc: LoadedDoc }
  | { kind: 'unexpected'; missing: string[] }
  | { kind: 'row_not_opened'; doc?: LoadedDoc }
  | { kind: 'cannot_reply' }
  | { kind: 'session_lost' }
  | { kind: 'error' };

function outboxEntries(ctx: WriteContext): OutboxEntry[] {
  return loadOutbox(ctx.outbox.store, ctx.outbox.key, clock(ctx));
}

/**
 * The outbox check every Send runs first. Returns a result to show instead
 * of sending, or null to go ahead.
 */
async function preSendCheck(
  ctx: WriteContext,
  content: OutboxContent,
  verify: (entry: OutboxEntry) => Promise<{ outcome: WriteOutcome; doc?: LoadedDoc }>,
): Promise<SendResult | null> {
  const decision = decideBeforeSend(outboxEntries(ctx), content);
  if (decision.action === 'send') return null;
  const { outcome, doc } = await verify(decision.entry);
  const next = decideAfterVerify(decision.entry, outcome, clock(ctx));
  if (next === 'already_sent') {
    settleSend(ctx.outbox.store, ctx.outbox.key, decision.entry.id, 'sent', clock(ctx));
    return { kind: 'already_sent', doc };
  }
  if (next === 'ask') return { kind: 'not_sure', doc };
  // Old enough and confirmed absent: the earlier attempt did not land.
  settleSend(ctx.outbox.store, ctx.outbox.key, decision.entry.id, 'failed', clock(ctx));
  return null;
}

/** [Tjek igen]: verification only, never a send. */
export async function recheckPending(
  ctx: WriteContext,
  content: OutboxContent,
  before?: { messages?: ThreadMessage[] },
): Promise<'already_sent' | 'not_sure' | 'clear'> {
  const decision = decideBeforeSend(outboxEntries(ctx), content);
  if (decision.action === 'send') return 'clear';
  const outcome = content.kind === 'new'
    ? await verifyNewMessage(ctx, content.subject, decision.entry.startedAt)
    : (await verifyReply(ctx, content.threadId ?? '', content.body, { messages: before?.messages, count: decision.entry.beforeCount })).outcome;
  if (outcome === 'landed') {
    settleSend(ctx.outbox.store, ctx.outbox.key, decision.entry.id, 'sent', clock(ctx));
    return 'already_sent';
  }
  return 'not_sure';
}

export interface SendNewInput {
  subject: string;
  body: string;
  noReply: boolean;
  /** Appended at send time (student-to-student only); never stored. */
  signature: string;
  /** [Send alligevel] after a second click: skip the outbox verification. */
  force?: boolean;
}

/** 6.7: send a new message from the compose doc. */
export async function sendNewMessage(ctx: WriteContext, loaded: LoadedDoc, input: SendNewInput): Promise<SendResult> {
  const content: OutboxContent = { kind: 'new', subject: input.subject, body: input.body };
  if (!input.force) {
    const pre = await preSendCheck(ctx, content, async (entry) => ({
      outcome: await verifyNewMessage(ctx, input.subject, entry.startedAt),
    }));
    if (pre) {
      if (pre.kind === 'already_sent') tracker(ctx).send('new', 'verified_landed');
      return pre;
    }
  }
  const missing = checkCompose(ctx, loaded, 'compose');
  if (missing.length) return { kind: 'unexpected', missing };
  const row = readWritingRow(loaded.doc)!;
  const entry = beginSend(ctx.outbox.store, ctx.outbox.key, content, clock(ctx));
  const fields: Record<string, string | null> = {
    ...composeKeepFields(loaded.doc, { subject: input.subject, body: input.body + input.signature, noReply: input.noReply }),
  };
  if (row.attachFieldName) fields[row.attachFieldName] = '';
  let answer: LoadedDoc;
  try {
    answer = await ctx.session.act(loaded, row.send.target, row.send.arg, fields);
  } catch (err) {
    if (err instanceof BeskederSessionLostError) {
      // Lectio answered with its login page; keep the entry so the next
      // visit checks Sendte before anything is posted again.
      settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'unknown', clock(ctx));
      tracker(ctx).send('new', 'unknown');
      return { kind: 'session_lost' };
    }
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'unknown', clock(ctx));
    tracker(ctx).send('new', 'unknown');
    return afterUnknownNew(ctx, entry, input.subject);
  }
  const verdict = classifySendAnswer(answer.doc);
  if (verdict.kind === 'sent') {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent', clock(ctx));
    tracker(ctx).send('new', 'ok');
    ctx.session.invalidateList(SENT_FOLDER_ID);
    return { kind: 'sent', doc: answer, verified: false };
  }
  if (verdict.kind === 'validation') {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'failed', clock(ctx));
    tracker(ctx).send('new', 'validation');
    return { kind: 'validation', messages: verdict.messages, doc: answer };
  }
  settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'unknown', clock(ctx));
  tracker(ctx).send('new', 'unknown');
  if (verdict.kind === 'session_expired') return { kind: 'session_lost' };
  return afterUnknownNew(ctx, entry, input.subject);
}

async function afterUnknownNew(ctx: WriteContext, entry: OutboxEntry, subject: string): Promise<SendResult> {
  const outcome = await verifyNewMessage(ctx, subject, entry.startedAt);
  if (outcome === 'landed') {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent', clock(ctx));
    tracker(ctx).send('new', 'verified_landed');
    return { kind: 'sent', doc: null, verified: true };
  }
  if (outcome === 'not_landed') tracker(ctx).send('new', 'verified_missing');
  return { kind: 'not_sure' };
}

export interface SendReplyInput {
  threadId: string;
  threadSubject: string;
  body: string;
  notify: { name: string; value: string } | null;
  signature: string;
  /** Messages the user saw before sending (for the landed check). */
  before: ThreadMessage[];
  force?: boolean;
}

/**
 * 6.6: reply. When Lectio has no open reply row but offers ReplyThreadBtn,
 * that button is activated first (6.6a) — only now, on Send, never on load.
 */
export async function sendReply(ctx: WriteContext, loaded: LoadedDoc, input: SendReplyInput): Promise<SendResult> {
  const content: OutboxContent = { kind: 'reply', threadId: input.threadId, subject: input.threadSubject, body: input.body };
  if (!input.force) {
    const pre = await preSendCheck(ctx, content, (entry) => verifyReply(ctx, input.threadId, input.body, {
      messages: input.before,
      count: entry.beforeCount,
    }));
    if (pre) {
      if (pre.kind === 'already_sent') tracker(ctx).send('reply', 'verified_landed');
      return pre;
    }
  }
  let doc = loaded;
  let rowCheck = checkReplyForm(doc.doc, doc.url, ctx.schoolId, { allowClosedRow: true });
  if (!rowCheck.ok) {
    if (!readWritingRow(doc.doc) && !replyThreadPostback(doc.doc)) return { kind: 'cannot_reply' };
    tracker(ctx).unexpected('reply', rowCheck.missing);
    return { kind: 'unexpected', missing: rowCheck.missing };
  }
  if (!readWritingRow(doc.doc)) {
    const open = replyThreadPostback(doc.doc)!;
    try {
      const opened = await ctx.session.act(doc, open.target, open.arg);
      if (!replyRowOpened(opened.doc)) return { kind: 'row_not_opened', doc: isThreadDoc(opened.doc) ? opened : undefined };
      doc = { ...opened, url: loaded.url };
    } catch (err) {
      if (err instanceof BeskederSessionLostError) return { kind: 'session_lost' };
      return { kind: 'row_not_opened' };
    }
    rowCheck = checkReplyForm(doc.doc, doc.url, ctx.schoolId);
    if (!rowCheck.ok) {
      tracker(ctx).unexpected('reply', rowCheck.missing);
      return { kind: 'unexpected', missing: rowCheck.missing };
    }
  }
  const row = readWritingRow(doc.doc)!;
  const fields: Record<string, string | null> = {
    [row.bodyName]: input.body + input.signature,
  };
  if (row.titleName) fields[row.titleName] = row.titleValue.trim() || `Re: ${input.threadSubject}`;
  if (row.attachFieldName) fields[row.attachFieldName] = '';
  if (input.notify && row.notifyName) fields[row.notifyName] = input.notify.value;
  const entry = beginSend(ctx.outbox.store, ctx.outbox.key, { ...content, beforeCount: input.before.length }, clock(ctx));
  let answer: LoadedDoc;
  try {
    answer = await ctx.session.act(doc, row.send.target, row.send.arg, fields);
  } catch (err) {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'unknown', clock(ctx));
    tracker(ctx).send('reply', 'unknown');
    if (err instanceof BeskederSessionLostError) return { kind: 'session_lost' };
    return afterUnknownReply(ctx, entry, input);
  }
  if (isThreadDoc(answer.doc) && replyLanded(input.before, parseThreadFromDOM(answer.doc).messages, input.body)) {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent', clock(ctx));
    tracker(ctx).send('reply', 'ok');
    const threadDoc = { ...answer, url: loaded.url };
    ctx.session.putThread(input.threadId, threadDoc);
    return { kind: 'sent', doc: threadDoc, verified: false };
  }
  settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'unknown', clock(ctx));
  tracker(ctx).send('reply', 'unknown');
  return afterUnknownReply(ctx, entry, input);
}

async function afterUnknownReply(ctx: WriteContext, entry: OutboxEntry, input: SendReplyInput): Promise<SendResult> {
  const { outcome, doc } = await verifyReply(ctx, input.threadId, input.body, { messages: input.before });
  if (outcome === 'landed') {
    settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent', clock(ctx));
    tracker(ctx).send('reply', 'verified_landed');
    return { kind: 'sent', doc: doc ?? null, verified: true };
  }
  if (outcome === 'not_landed') tracker(ctx).send('reply', 'verified_missing');
  return { kind: 'not_sure', doc };
}

// ── Thread header actions (navigation-like postbacks) ──────────────────

/** Flag, delete, "Ny tråd med samme modtagere", "Svar i ny tråd": one postback each. */
export async function threadAction(ctx: WriteContext, loaded: LoadedDoc, postback: Postback): Promise<StepResult> {
  try {
    return { kind: 'ok', doc: await ctx.session.act(loaded, postback.target, postback.arg) };
  } catch (err) {
    return stepError(err);
  }
}

// ── 6.16 Reactions and 6.8 edits (doc-based) ───────────────────────────

/** A first reaction is a reply carrier through the open writing row (no outbox: it carries no user text). */
export async function sendReactionCarrier(
  ctx: WriteContext,
  loaded: LoadedDoc,
  input: { threadSubject: string; body: string; notify: { value: string } | null },
): Promise<StepResult> {
  const row = readWritingRow(loaded.doc);
  if (!row) return { kind: 'unexpected', missing: ['writing_row'] };
  const fields: Record<string, string | null> = { [row.bodyName]: input.body };
  if (row.titleName) fields[row.titleName] = row.titleValue.trim() || `Re: ${input.threadSubject}`;
  if (row.attachFieldName) fields[row.attachFieldName] = '';
  if (input.notify && row.notifyName) fields[row.notifyName] = input.notify.value;
  try {
    const next = await ctx.session.act(loaded, row.send.target, row.send.arg, fields);
    return isThreadDoc(next.doc) ? { kind: 'ok', doc: { ...next, url: loaded.url } } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}

export interface EditSession {
  doc: LoadedDoc;
  titleName: string;
  bodyName: string;
  save: string;
  currentTitle: string;
  currentBody: string;
}

/** Open Lectio's per-message edit mode (EditModeToggleBtn) and read the row-scoped fields. */
export async function beginEdit(ctx: WriteContext, loaded: LoadedDoc, editTarget: string): Promise<EditSession | StepResult> {
  try {
    const opened = await ctx.session.act(loaded, editTarget, '');
    const { parseMessageEditSession } = await import('./beskeder-submit');
    const session = parseMessageEditSession(opened.doc, editTarget, { tokens: {}, action: '' });
    if (!session) return { kind: 'failed', doc: opened };
    return {
      doc: { ...opened, url: loaded.url },
      titleName: session.titleFieldName,
      bodyName: session.bodyFieldName,
      save: session.savePostbackTarget,
      currentTitle: session.currentTitle,
      currentBody: session.currentBody,
    };
  } catch (err) {
    return stepError(err);
  }
}

export async function saveEdit(ctx: WriteContext, edit: EditSession, title: string, body: string): Promise<StepResult> {
  try {
    const next = await ctx.session.act(edit.doc, edit.save, '', { [edit.titleName]: title, [edit.bodyName]: body });
    const stillEditing = !!next.doc.querySelector(`[name="${edit.bodyName.replace(/"/g, '\\"')}"]`);
    return isThreadDoc(next.doc) && !stillEditing ? { kind: 'ok', doc: { ...next, url: edit.doc.url } } : { kind: 'failed', doc: next };
  } catch (err) {
    return stepError(err);
  }
}
