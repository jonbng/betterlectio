// ── No-reload message submission layer ──────────────────────────────────
//
// All message actions use hidden iframe POSTs instead of native doPostBack
// to avoid full page reloads. ASP.NET ViewState is stateful: each response
// contains new tokens, so operations are serialized via a mutex.

import { postFormViaHiddenIframe, parseFormTokensFromDoc, isSessionExpired } from './iframe-post';
import { captureException } from './posthog';
import { uploadDocumentToLectio } from './lectio-file-upload';
import {
  parseFoldersFromDOM,
  parseThreadsFromDOM,
  parseToolbarFromDOM,
  type BeskedThread,
  type BeskedFolder,
  type BeskederToolbar,
} from './beskeder-parser';
import type {
  ThreadMessage,
  ThreadRecipient,
  ComposeRecipient,
  ComposeFormData,
} from './beskeder-thread-parser';
import { lectioFetch } from '@/lib/lectio-fetch';
import { isWriteOutcomeUnknown } from './write-verify';

// ── Types ──────────────────────────────────────────────────────────────

export interface FormState {
  tokens: Record<string, string>;
  action: string;
}

export interface AttachedFile {
  name: string;
  /** Postback target + argument for DEL, e.g. "s$m$...AttachmentsGV" and "DEL$0" */
  deleteTarget: string;
  deleteArgument: string;
}

export type SubmitError =
  | { kind: 'session_expired' }
  | { kind: 'parse_failure'; message: string }
  | { kind: 'timeout' }
  | { kind: 'viewstate_mismatch' }
  | { kind: 'unknown'; message: string };

export type SubmitResult<T> =
  | { success: true; formState: FormState; data: T }
  | { success: false; error: SubmitError };

// ── Mutex ──────────────────────────────────────────────────────────────
// ASP.NET ViewState is sequential — each POST returns new tokens that
// must be used for the next request. This mutex serializes operations.

let mutexPromise: Promise<void> = Promise.resolve();

function withMutex<T>(fn: () => Promise<T>): Promise<T> {
  const prev = mutexPromise;
  let resolve: () => void;
  mutexPromise = new Promise<void>((r) => { resolve = r; });
  return prev.then(fn).finally(() => resolve!());
}

// ── Helpers ────────────────────────────────────────────────────────────

function buildFields(
  formState: FormState,
  overrides: Record<string, string>,
): Record<string, string> {
  return { ...formState.tokens, ...overrides };
}

function collectSelectedThreadFields(doc: Document = document): Record<string, string> {
  const selected: Record<string, string> = {};
  const checkboxes = doc.querySelectorAll<HTMLInputElement>(
    '#s_m_Content_Content_threadGV_ctl00 input[type="checkbox"][id$="_threadCB"][name]',
  );

  for (const checkbox of checkboxes) {
    if (!checkbox.checked) continue;
    selected[checkbox.name] = checkbox.value || 'on';
  }

  return selected;
}

function handleError(err: unknown): SubmitResult<never> {
  // 'timeout' means "may have been sent": the UI must verify before a resend.
  if (isWriteOutcomeUnknown(err)) {
    return { success: false, error: { kind: 'timeout' } };
  }
  captureException(err, undefined, { source: 'beskeder-submit' });
  const msg = err instanceof Error ? err.message : String(err);
  return { success: false, error: { kind: 'unknown', message: msg } };
}

function parseNewFormState(doc: Document): FormState | null {
  const { tokens, action } = parseFormTokensFromDoc(doc);
  if (!('__VIEWSTATE' in tokens) && !('__VIEWSTATEX' in tokens)) return null;
  return { tokens, action };
}

function checkSessionAndParse(doc: Document): { expired: boolean; formState: FormState | null } {
  if (isSessionExpired(doc)) {
    return { expired: true, formState: null };
  }
  return { expired: false, formState: parseNewFormState(doc) };
}

/** True when the editor contains no user-visible message text. */
export function isEmptyMessageBody(body: string): boolean {
  return body
    .replace(/\[[^\]]+\]/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .trim().length === 0;
}

/**
 * A valid ViewState only proves that Lectio returned a page. Failed sends keep
 * the compose form open with validation markup, while successful sends leave
 * compose and return a message thread/list.
 */
export function messageSendResponseLooksSuccessful(doc: Document): boolean {
  if (doc.querySelector('.validation-summary-errors, .field-validation-error')) return false;

  const bodyText = doc.body?.textContent?.toLowerCase() ?? '';
  if (bodyText.includes('fejlhandled.aspx') || bodyText.includes('du er blevet logget ud')) {
    return false;
  }

  // Thread pages also contain an EditModeContentBBTB reply textarea. The
  // recipient editor is specific to the new-message compose state.
  const composeStillOpen = !!doc.querySelector(
    '#s_m_Content_Content_MessageThreadCtrl_RecipientsEditMode',
  );
  if (composeStillOpen) return false;

  return !!doc.querySelector(
    'table[id*="MessageThreadCtrl_MessagesGV"], table[id*="threadGV"]',
  );
}

// ── Thread List Operations ─────────────────────────────────────────────

export function toggleFlagViaIframe(
  formState: FormState,
  threadId: string,
  currentlyFlagged: boolean,
): Promise<SubmitResult<{ isFlagged: boolean }>> {
  return withMutex(async () => {
    try {
      const command = currentlyFlagged ? `UNFLAGMESSAGE_${threadId}` : `FLAGMESSAGE_${threadId}`;
      const fields = buildFields(formState, {
        __EVENTTARGET: '__Page',
        __EVENTARGUMENT: command,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      // Determine new flag state from response
      const threads = parseThreadsFromDOM(doc);
      const thread = threads.find(t => t.threadId === threadId);
      const isFlagged = thread?.isFlagged ?? !currentlyFlagged;

      return { success: true, formState: newState, data: { isFlagged } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function toggleReadViaIframe(
  formState: FormState,
  threadId: string,
  currentlyRead: boolean,
): Promise<SubmitResult<{ isRead: boolean }>> {
  return withMutex(async () => {
    try {
      const command = currentlyRead ? `UNREADMESSAGE_${threadId}` : `READMESSAGE_${threadId}`;
      const fields = buildFields(formState, {
        __EVENTTARGET: '__Page',
        __EVENTARGUMENT: command,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      return { success: true, formState: newState, data: { isRead: !currentlyRead } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function deleteThreadViaIframe(
  formState: FormState,
  threadId: string,
  isDeleted?: boolean,
): Promise<SubmitResult<void>> {
  return withMutex(async () => {
    try {
      const command = isDeleted ? `UNHIDEMESSAGE_${threadId}` : `HIDEMESSAGE_${threadId}`;
      const fields = buildFields(formState, {
        __EVENTTARGET: '__Page',
        __EVENTARGUMENT: command,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      return { success: true, formState: newState, data: undefined };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function selectFolderViaIframe(
  formState: FormState,
  commandArgument: string,
): Promise<SubmitResult<{
  threads: BeskedThread[];
  folders: BeskedFolder[];
  toolbar: BeskederToolbar;
  currentFolderName: string;
  currentFolderIcon: string;
}>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: 's$m$Content$Content$ListGridSelectionTree',
        __EVENTARGUMENT: commandArgument,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const threads = parseThreadsFromDOM(doc);
      const folders = parseFoldersFromDOM(doc);
      const toolbar = parseToolbarFromDOM(doc);

      const label = doc.getElementById('s_m_Content_Content_MessageFolderLabel');
      const icon = doc.getElementById('s_m_Content_Content_FolderIcon') as HTMLImageElement | null;
      const currentFolderName = label?.textContent?.trim() || 'Beskeder';
      const currentFolderIcon = icon?.src || '';

      return {
        success: true,
        formState: newState,
        data: { threads, folders, toolbar, currentFolderName, currentFolderIcon },
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function executeSearchViaIframe(
  formState: FormState,
  query: string,
): Promise<SubmitResult<{
  threads: BeskedThread[];
  toolbar: BeskederToolbar;
}>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: 's$m$Content$Content$SPSearchBtn',
        __EVENTARGUMENT: '',
        's$m$Content$Content$SPSearchText$tb': query,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const threads = parseThreadsFromDOM(doc);
      const toolbar = parseToolbarFromDOM(doc);

      return { success: true, formState: newState, data: { threads, toolbar } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function executeBulkActionViaIframe(
  formState: FormState,
  value: string,
): Promise<SubmitResult<{
  threads: BeskedThread[];
}>> {
  return withMutex(async () => {
    try {
      const selectedFields = collectSelectedThreadFields();
      const fields = buildFields(formState, {
        ...selectedFields,
        __EVENTTARGET: 's$m$Content$Content$MarkChkDD',
        __EVENTARGUMENT: '',
        's$m$Content$Content$MarkChkDD': value,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const threads = parseThreadsFromDOM(doc);

      return { success: true, formState: newState, data: { threads } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function markAllReadViaIframe(
  formState: FormState,
): Promise<SubmitResult<{
  threads: BeskedThread[];
}>> {
  return withMutex(async () => {
    try {
      const selectedFields = collectSelectedThreadFields();
      const fields = buildFields(formState, {
        ...selectedFields,
        __EVENTTARGET: 's$m$Content$Content$MarkReadButton',
        __EVENTARGUMENT: '',
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const threads = parseThreadsFromDOM(doc);

      return { success: true, formState: newState, data: { threads } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function refreshThreadListViaIframe(
  formState: FormState,
): Promise<SubmitResult<{
  threads: BeskedThread[];
  folders: BeskedFolder[];
  toolbar: BeskederToolbar;
  currentFolderName: string;
  currentFolderIcon: string;
}>> {
  return withMutex(async () => {
    try {
      // Send a no-op post to refresh server state while preserving current folder/search context.
      const doc = await postFormViaHiddenIframe(formState.action, buildFields(formState, {}));
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const threads = parseThreadsFromDOM(doc);
      const folders = parseFoldersFromDOM(doc);
      const toolbar = parseToolbarFromDOM(doc);

      const label = doc.getElementById('s_m_Content_Content_MessageFolderLabel');
      const icon = doc.getElementById('s_m_Content_Content_FolderIcon') as HTMLImageElement | null;
      const currentFolderName = label?.textContent?.trim() || 'Beskeder';
      const currentFolderIcon = icon?.src || '';

      return {
        success: true,
        formState: newState,
        data: { threads, folders, toolbar, currentFolderName, currentFolderIcon },
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

// ── Thread View Operations ─────────────────────────────────────────────

export const BETTERLECTIO_SIGNATURE =
  '\n\n[url=https://betterlectio.dk/download]Sendt med BetterLectio[/url]';

/** Serializable reply form fields that may change between postbacks (ctl index shifts). */
export interface ReplyFormTargets {
  sendPostbackTarget: string;
  titleFieldName: string;
  bodyFieldName: string;
  attachPostbackTarget: string;
  attachDocIdFieldName: string;
  currentTitle: string;
  notifyFieldName: string;
  notifyValue: string;
}

export interface ThreadMutationData {
  messages: ThreadMessage[];
  recipients: ThreadRecipient[];
  replyFormTargets: ReplyFormTargets | null;
}

async function parseThreadMutationData(doc: Document): Promise<ThreadMutationData> {
  const { parseThreadFromDOM } = await import('./beskeder-thread-parser');
  const threadData = parseThreadFromDOM(doc);
  let replyFormTargets: ReplyFormTargets | null = null;

  if (threadData.replyForm) {
    const rf = threadData.replyForm;
    replyFormTargets = {
      sendPostbackTarget: rf.sendPostbackTarget,
      titleFieldName: rf.titleInputId?.replace(/_/g, '$') || '',
      bodyFieldName: rf.bodyTextareaId?.replace(/_/g, '$') || '',
      attachPostbackTarget: rf.attachPostbackTarget,
      attachDocIdFieldName: rf.attachDocumentIdInput?.getAttribute('name') || '',
      currentTitle: rf.currentTitle,
      notifyFieldName: rf.notifyFieldName,
      notifyValue: rf.notifyValue,
    };
  }

  return {
    messages: threadData.messages,
    recipients: threadData.recipients,
    replyFormTargets,
  };
}

export function sendReplyViaIframe(
  formState: FormState,
  sendPostbackTarget: string,
  titleInputName: string,
  bodyTextareaName: string,
  title: string,
  body: string,
  skipSignature: boolean,
  notifyFieldName = '',
  notifyValue = '',
): Promise<SubmitResult<{
  messages: ThreadMessage[];
  recipients: ThreadRecipient[];
  replyFormTargets: ReplyFormTargets | null;
}>> {
  return withMutex(async () => {
    try {
      const sig = skipSignature ? '' : BETTERLECTIO_SIGNATURE;
      const fields = buildFields(formState, {
        __EVENTTARGET: sendPostbackTarget,
        __EVENTARGUMENT: '',
        ...(notifyFieldName ? { [notifyFieldName]: notifyValue } : {}),
        [titleInputName]: title,
        [bodyTextareaName]: body + sig,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      // Parse updated thread from response
      const { parseThreadFromDOM } = await import('./beskeder-thread-parser');
      const threadData = parseThreadFromDOM(doc);

      // Extract updated reply form targets (ctl index may have shifted)
      let replyFormTargets: ReplyFormTargets | null = null;
      if (threadData.replyForm) {
        const rf = threadData.replyForm;
        const titleFN = rf.titleInputId?.replace(/_/g, '$') || '';
        const bodyFN = rf.bodyTextareaId?.replace(/_/g, '$') || '';
        const attachDocName = rf.attachDocumentIdInput?.getAttribute('name') || '';
        replyFormTargets = {
          sendPostbackTarget: rf.sendPostbackTarget,
          titleFieldName: titleFN,
          bodyFieldName: bodyFN,
          attachPostbackTarget: rf.attachPostbackTarget,
          attachDocIdFieldName: attachDocName,
          currentTitle: rf.currentTitle,
          notifyFieldName: rf.notifyFieldName,
          notifyValue: rf.notifyValue,
        };
      }

      return {
        success: true,
        formState: newState,
        data: {
          messages: threadData.messages,
          recipients: threadData.recipients,
          replyFormTargets,
        },
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

export interface MessageEditSession {
  formState: FormState;
  titleFieldName: string;
  bodyFieldName: string;
  savePostbackTarget: string;
  cancelPostbackTarget: string;
  currentTitle: string;
  currentBody: string;
}

function postbackTargetFromElement(element: Element | null): string {
  const script = element?.getAttribute('onclick') || element?.getAttribute('href') || '';
  return script.match(/__doPostBack\('([^']+)'/)?.[1] || '';
}

export function parseMessageEditSession(
  doc: Document,
  editPostbackTarget: string,
  formState: FormState,
): MessageEditSession | null {
  const rowPrefix = editPostbackTarget.replace(/\$EditModeToggleBtn$/, '');
  if (!rowPrefix || rowPrefix === editPostbackTarget) return null;

  const textareas = Array.from(doc.querySelectorAll<HTMLTextAreaElement>(
    'textarea[name*="EditModeContentBBTB"]',
  ));
  const body = textareas.find((element) => element.name.startsWith(`${rowPrefix}$`));
  if (!body) return null;

  const row = body.closest('tr') || body.closest('#GridRowMessage') || body.parentElement;
  const titleCandidates = Array.from((row || doc).querySelectorAll<HTMLInputElement>(
    'input[name*="EditModeHeaderTitleTB"]',
  ));
  const title = titleCandidates.find((element) => element.name.startsWith(`${rowPrefix}$`));
  if (!title) return null;

  const saveCandidates = Array.from((row || doc).querySelectorAll(
    'a[id*="SendMessageBtn"], a[id*="SaveMessageBtn"], a[id*="UpdateMessageBtn"], a[onclick*="__doPostBack"], a[href*="__doPostBack"]',
  ));
  const savePostbackTarget = saveCandidates
    .map(postbackTargetFromElement)
    .find((target) => target.startsWith(`${rowPrefix}$`)
      && /\$(?:Send|Save|Update)MessageBtn$/i.test(target))
    || '';
  const cancelPostbackTarget = Array.from((row || doc).querySelectorAll(
    'a[id*="BackMessageBtn"], a[onclick*="__doPostBack"]',
  ))
    .map(postbackTargetFromElement)
    .find((target) => target.startsWith(`${rowPrefix}$`) && /\$BackMessageBtn$/i.test(target))
    || '';

  if (!savePostbackTarget) return null;
  return {
    formState,
    titleFieldName: title.name,
    bodyFieldName: body.name,
    savePostbackTarget,
    cancelPostbackTarget,
    currentTitle: title.value,
    currentBody: body.value,
  };
}

export function beginMessageEditViaIframe(
  formState: FormState,
  editPostbackTarget: string,
): Promise<SubmitResult<MessageEditSession>> {
  return withMutex(async () => {
    try {
      const openDoc = await postFormViaHiddenIframe(formState.action, buildFields(formState, {
        __EVENTTARGET: editPostbackTarget,
        __EVENTARGUMENT: '',
      }));
      const openResult = checkSessionAndParse(openDoc);
      if (openResult.expired) return { success: false, error: { kind: 'session_expired' } };
      if (!openResult.formState) {
        return { success: false, error: { kind: 'parse_failure', message: 'No tokens after opening message edit mode' } };
      }
      const session = parseMessageEditSession(openDoc, editPostbackTarget, openResult.formState);
      if (!session) {
        return { success: false, error: { kind: 'parse_failure', message: 'Could not resolve row-scoped message edit fields' } };
      }
      return { success: true, formState: session.formState, data: session };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function saveMessageEditViaIframe(
  session: MessageEditSession,
  title: string,
  body: string,
): Promise<SubmitResult<ThreadMutationData>> {
  return withMutex(async () => {
    try {
      const saveDoc = await postFormViaHiddenIframe(
        session.formState.action,
        buildFields(session.formState, {
          __EVENTTARGET: session.savePostbackTarget,
          __EVENTARGUMENT: '',
          [session.titleFieldName]: title,
          [session.bodyFieldName]: body,
        }),
      );
      const saveResult = checkSessionAndParse(saveDoc);
      if (saveResult.expired) return { success: false, error: { kind: 'session_expired' } };
      if (!saveResult.formState) {
        return { success: false, error: { kind: 'parse_failure', message: 'No tokens after saving message edit' } };
      }
      return {
        success: true,
        formState: saveResult.formState,
        data: await parseThreadMutationData(saveDoc),
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

/**
 * Replaces an existing reaction carrier in-place through Lectio's native
 * per-message edit mode. The two postbacks must use separate ViewState values.
 */
export function editReactionViaIframe(
  formState: FormState,
  editPostbackTarget: string,
  body: string,
): Promise<SubmitResult<ThreadMutationData>> {
  return beginMessageEditViaIframe(formState, editPostbackTarget).then((opened) => {
    if (!opened.success) return opened;
    return saveMessageEditViaIframe(opened.data, opened.data.currentTitle, body);
  });
}

function normalizeSubject(s: string): string {
  return s.trim().replace(/^re:\s*/i, '').toLowerCase();
}

export function refreshThreadViaIframe(
  formState: FormState,
  threadSubject: string,
): Promise<SubmitResult<{
  messages: ThreadMessage[];
  recipients: ThreadRecipient[];
  replyFormTargets: ReplyFormTargets | null;
}>> {
  return withMutex(async () => {
    try {
      // Lectio's thread view is server-side state referenced by __VIEWSTATEY_KEY.
      // To force the server to re-query the DB, we replay the same flow Lectio
      // uses when the user clicks a thread in the inbox:
      //   1. GET beskeder2.aspx?mappeid=<folderId> (fresh inbox + fresh viewstate)
      //   2. Find the thread by subject in the inbox list
      //   3. POST back with __EVENTARGUMENT=VIEWTHREAD_<threadId>
      //   4. Parse the thread view response
      const folderId = formState.tokens['s$m$Content$Content$ListGridSelectionTree$folders'] || '-70';
      const inboxUrl = new URL(formState.action, window.location.href);
      inboxUrl.searchParams.set('mappeid', folderId);

      console.debug('[BetterLectio] refreshThread step 1: GET inbox', inboxUrl.href);
      const inboxResp = await lectioFetch(inboxUrl.href, { credentials: 'include', lane: 'user', cache: 'no-store' });
      if (!inboxResp.ok) {
        return { success: false, error: { kind: 'unknown', message: `inbox GET ${inboxResp.status}` } };
      }
      const inboxHtml = await inboxResp.text();
      const inboxDoc = new DOMParser().parseFromString(inboxHtml, 'text/html');

      if (isSessionExpired(inboxDoc)) {
        console.debug('[BetterLectio] refreshThread session expired on inbox GET');
        return { success: false, error: { kind: 'session_expired' } };
      }

      const inboxState = parseNewFormState(inboxDoc);
      if (!inboxState) {
        return { success: false, error: { kind: 'parse_failure', message: 'No tokens in inbox GET' } };
      }

      const threads = parseThreadsFromDOM(inboxDoc);
      const normTarget = normalizeSubject(threadSubject);
      const match = threads.find((t) => normalizeSubject(t.subject) === normTarget);
      console.debug('[BetterLectio] refreshThread step 2: find thread', {
        targetSubject: threadSubject,
        folderId,
        inboxThreadCount: threads.length,
        match: match ? { threadId: match.threadId, subject: match.subject, date: match.dateText } : null,
      });
      if (!match) {
        return {
          success: false,
          error: {
            kind: 'parse_failure',
            message: `Thread "${threadSubject}" not found in folder ${folderId}`,
          },
        };
      }

      const openFields = buildFields(inboxState, {
        __EVENTTARGET: '__Page',
        __EVENTARGUMENT: `VIEWTHREAD_${match.threadId}`,
      });
      console.debug('[BetterLectio] refreshThread step 3: POST VIEWTHREAD', {
        action: inboxState.action,
        threadId: match.threadId,
        inboxViewstateXLen: inboxState.tokens.__VIEWSTATEX?.length,
      });
      const doc = await postFormViaHiddenIframe(inboxState.action, openFields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) {
        console.debug('[BetterLectio] refreshThread session expired on POST');
        return { success: false, error: { kind: 'session_expired' } };
      }
      if (!newState) {
        return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };
      }

      const hasThreadView = !!doc.getElementById(
        's_m_Content_Content_MessageThreadCtrl_messageThreadHeaderDiv',
      );
      const hasMessagesGV = !!doc.getElementById(
        's_m_Content_Content_MessageThreadCtrl_MessagesGV',
      );
      console.debug('[BetterLectio] refreshThread step 4: response state', {
        hasThreadView,
        hasMessagesGV,
        newViewstateYKey: newState.tokens.__VIEWSTATEY_KEY?.slice(0, 60),
      });
      if (!hasThreadView || !hasMessagesGV) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'Response is not thread view after VIEWTHREAD' },
        };
      }

      const { parseThreadFromDOM } = await import('./beskeder-thread-parser');
      const threadData = parseThreadFromDOM(doc);
      console.debug(
        '[BetterLectio] refreshThread parsed',
        'messages=', threadData.messages.length,
        'recipients=', threadData.recipients.length,
        'timestamps=', threadData.messages.map((m) => m.timestamp),
      );

      let replyFormTargets: ReplyFormTargets | null = null;
      if (threadData.replyForm) {
        const rf = threadData.replyForm;
        const titleFN = rf.titleInputId?.replace(/_/g, '$') || '';
        const bodyFN = rf.bodyTextareaId?.replace(/_/g, '$') || '';
        const attachDocName = rf.attachDocumentIdInput?.getAttribute('name') || '';
        replyFormTargets = {
          sendPostbackTarget: rf.sendPostbackTarget,
          titleFieldName: titleFN,
          bodyFieldName: bodyFN,
          attachPostbackTarget: rf.attachPostbackTarget,
          attachDocIdFieldName: attachDocName,
          currentTitle: rf.currentTitle,
          notifyFieldName: rf.notifyFieldName,
          notifyValue: rf.notifyValue,
        };
      }

      return {
        success: true,
        formState: newState,
        data: {
          messages: threadData.messages,
          recipients: threadData.recipients,
          replyFormTargets,
        },
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

// ── Write verification ─────────────────────────────────────────────────

const SENT_FOLDER_ID = '-80';

function findSelectedFolderId(folders: BeskedFolder[]): string | null {
  for (const f of folders) {
    if (f.isSelected) return f.id;
    const child = findSelectedFolderId(f.children ?? []);
    if (child) return child;
  }
  return null;
}

/**
 * Reads "Sendte beskeder" straight from Lectio so a send whose outcome is
 * unknown can be verified before a resend is offered. Read-only: a GET, plus a
 * folder-switch navigation postback when Lectio's session still points at
 * another folder. Returns null when Lectio could not be read.
 */
export function fetchSentThreadsForVerification(schoolId: string): Promise<BeskedThread[] | null> {
  return withMutex(async () => {
    try {
      const url = new URL(`/lectio/${schoolId}/beskeder2.aspx`, window.location.origin);
      url.searchParams.set('mappeid', SENT_FOLDER_ID);
      const resp = await lectioFetch(url.href, { credentials: 'include', lane: 'user', cache: 'no-store' });
      if (!resp.ok) return null;
      const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
      if (isSessionExpired(doc)) return null;
      if (findSelectedFolderId(parseFoldersFromDOM(doc)) === SENT_FOLDER_ID) return parseThreadsFromDOM(doc);

      const state = parseNewFormState(doc);
      if (!state) return null;
      const switched = await postFormViaHiddenIframe(state.action, buildFields(state, {
        __EVENTTARGET: 's$m$Content$Content$ListGridSelectionTree',
        __EVENTARGUMENT: SENT_FOLDER_ID,
      }));
      if (isSessionExpired(switched)) return null;
      if (findSelectedFolderId(parseFoldersFromDOM(switched)) !== SENT_FOLDER_ID) return null;
      return parseThreadsFromDOM(switched);
    } catch (err) {
      if (!isWriteOutcomeUnknown(err)) captureException(err, undefined, { source: 'beskeder-verify-sent' });
      return null;
    }
  });
}

// ── Compose Operations ─────────────────────────────────────────────────

export interface StandaloneComposeSession {
  formState: FormState;
  compose: ComposeFormData;
  document: Document;
}

/**
 * Opens a fresh Lectio compose state without navigating the visible page.
 * Settings and other global surfaces can use the returned detached document
 * to load the exact recipient caches that Lectio registered for this session.
 */
export function beginStandaloneComposeViaIframe(
  schoolId: string,
): Promise<SubmitResult<StandaloneComposeSession>> {
  return withMutex(async () => {
    try {
      const inboxUrl = new URL(
        `/lectio/${schoolId}/beskeder2.aspx?mappeid=-70`,
        window.location.origin,
      ).href;
      const response = await lectioFetch(inboxUrl, { credentials: 'include', lane: 'user' });
      if (!response.ok) {
        return {
          success: false,
          error: { kind: 'unknown', message: `Inbox request failed (${response.status})` },
        };
      }

      const parser = new DOMParser();
      const inboxDoc = parser.parseFromString(await response.text(), 'text/html');
      if (isSessionExpired(inboxDoc)) {
        return { success: false, error: { kind: 'session_expired' } };
      }

      const initialState = parseNewFormState(inboxDoc);
      if (!initialState) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'No tokens on message list' },
        };
      }

      const newMessageTarget = inboxDoc.getElementById('s_m_Content_Content_NewMessageLnk')
        ? 's$m$Content$Content$NewMessageLnk'
        : inboxDoc.getElementById('s_m_HeaderContent_NewMessageThreadBtn')
          ? 's$m$HeaderContent$NewMessageThreadBtn'
          : '';
      if (!newMessageTarget) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'New-message postback not found' },
        };
      }

      const composeDoc = await postFormViaHiddenIframe(
        initialState.action,
        buildFields(initialState, {
          __EVENTTARGET: newMessageTarget,
          __EVENTARGUMENT: '',
        }),
      );
      const { expired, formState } = checkSessionAndParse(composeDoc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!formState) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'No tokens in compose response' },
        };
      }

      const { parseComposeFromDOM } = await import('./beskeder-thread-parser');
      const compose = parseComposeFromDOM(composeDoc);
      if (!compose) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'Compose form not found' },
        };
      }

      return {
        success: true,
        formState,
        data: { formState, compose, document: composeDoc },
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function addRecipientViaIframe(
  formState: FormState,
  addBtnTarget: string,
  autocompleteInputName: string,
  autocompleteInputValue: string,
  autocompleteHiddenInputName?: string,
  autocompleteHiddenInputValue?: string,
): Promise<SubmitResult<{
  recipients: ComposeRecipient[];
}>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: addBtnTarget,
        __EVENTARGUMENT: '',
        [autocompleteInputName]: autocompleteInputValue,
        ...(autocompleteHiddenInputName
          ? { [autocompleteHiddenInputName]: autocompleteHiddenInputValue || '' }
          : {}),
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const { parseComposeFromDOM } = await import('./beskeder-thread-parser');
      const compose = parseComposeFromDOM(doc);
      const recipients = compose?.recipients ?? [];

      return { success: true, formState: newState, data: { recipients } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function removeRecipientViaIframe(
  formState: FormState,
  target: string,
  argument: string,
): Promise<SubmitResult<{
  recipients: ComposeRecipient[];
}>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: target,
        __EVENTARGUMENT: argument,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const { parseComposeFromDOM } = await import('./beskeder-thread-parser');
      const compose = parseComposeFromDOM(doc);
      const recipients = compose?.recipients ?? [];

      return { success: true, formState: newState, data: { recipients } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function sendMessageViaIframe(
  formState: FormState,
  sendPostbackTarget: string,
  titleInputName: string,
  bodyTextareaName: string,
  title: string,
  body: string,
  skipSignature: boolean,
): Promise<SubmitResult<void>> {
  return withMutex(async () => {
    try {
      const sig = skipSignature ? '' : BETTERLECTIO_SIGNATURE;
      const fields = buildFields(formState, {
        __EVENTTARGET: sendPostbackTarget,
        __EVENTARGUMENT: '',
        [titleInputName]: title,
        [bodyTextareaName]: body + sig,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      if (!messageSendResponseLooksSuccessful(doc)) {
        return {
          success: false,
          error: { kind: 'parse_failure', message: 'Lectio did not confirm the sent message' },
        };
      }

      return { success: true, formState: newState, data: undefined };
    } catch (err) {
      return handleError(err);
    }
  });
}

// ── File Attachment (shared by compose and reply) ──────────────────────

export async function uploadFileToLectio(
  file: File,
  schoolId: string,
): Promise<string> {
  return (await uploadDocumentToLectio(file, schoolId)).serializedId;
}

/**
 * Parse the AttachmentsGV table from a response Document to get the list
 * of currently attached files and their delete postback info.
 */
function parseAttachmentsFromDoc(doc: Document): AttachedFile[] {
  const files: AttachedFile[] = [];
  // Find all AttachmentsGV tables (there may be one per reply row)
  const tables = doc.querySelectorAll<HTMLTableElement>('table[id*="AttachmentsGV"]');
  for (const table of tables) {
    const rows = table.querySelectorAll('tr');
    for (const row of rows) {
      // Each row has: file name link + delete button.
      // Lectio now renders the delete link as <a href="#" onclick="javascript:__doPostBack(...)">
      // instead of <a href="javascript:__doPostBack(...)">, so check onclick first.
      const deleteLink = (
        row.querySelector('a[onclick*="AttachmentsGV"]')
        ?? row.querySelector('a[href*="AttachmentsGV"]')
      ) as HTMLAnchorElement | null;
      if (!deleteLink) continue;

      const attr = deleteLink.getAttribute('onclick')
        || deleteLink.getAttribute('href') || '';
      // attr is like: javascript:__doPostBack('s$m$...AttachmentsGV','DEL$0'); return false;
      const match = attr.match(/__doPostBack\('([^']+)','([^']+)'\)/)
        || attr.match(/__doPostBack\(&#39;([^&]+)&#39;,&#39;([^&]+)&#39;\)/);
      if (!match) continue;

      // File name: first <a> that's not the delete button, or first <td> text
      const nameLink = row.querySelector('a[href*="LectioFileHandler"]') as HTMLAnchorElement | null;
      const name = nameLink?.textContent?.trim()
        || row.querySelector('td')?.textContent?.trim()
        || 'Ukendt fil';

      files.push({
        name,
        deleteTarget: match[1],
        deleteArgument: match[2],
      });
    }
  }
  return files;
}

export function attachFileViaIframe(
  formState: FormState,
  serializedId: string,
  attachPostbackTarget: string,
  attachDocIdFieldName: string,
): Promise<SubmitResult<{ attachments: AttachedFile[] }>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: attachPostbackTarget,
        __EVENTARGUMENT: 'documentId',
        [attachDocIdFieldName]: JSON.stringify({ serializedId }),
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const attachments = parseAttachmentsFromDoc(doc);
      return { success: true, formState: newState, data: { attachments } };
    } catch (err) {
      return handleError(err);
    }
  });
}

export function removeAttachmentViaIframe(
  formState: FormState,
  deleteTarget: string,
  deleteArgument: string,
): Promise<SubmitResult<{ attachments: AttachedFile[] }>> {
  return withMutex(async () => {
    try {
      const fields = buildFields(formState, {
        __EVENTTARGET: deleteTarget,
        __EVENTARGUMENT: deleteArgument,
      });

      const doc = await postFormViaHiddenIframe(formState.action, fields);
      const { expired, formState: newState } = checkSessionAndParse(doc);
      if (expired) return { success: false, error: { kind: 'session_expired' } };
      if (!newState) return { success: false, error: { kind: 'parse_failure', message: 'No tokens in response' } };

      const attachments = parseAttachmentsFromDoc(doc);
      return { success: true, formState: newState, data: { attachments } };
    } catch (err) {
      return handleError(err);
    }
  });
}
