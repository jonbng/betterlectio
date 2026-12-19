// ── Dokumenter page server-side actions ─────────────────────────────────
//
// All mutations use iframe-based navigation to stay in the browser's
// session context. The pattern:
//   1. Load the target Lectio page in a hidden iframe (GET)
//   2. Read the iframe's document to extract form tokens + field names
//   3. Modify the iframe's form fields
//   4. Submit the iframe's form (POST) from within the iframe
//
// This preserves ASP.NET's __EVENTVALIDATION, ViewState, and session
// cookies exactly as Lectio expects.

//
// Write safety: every action reports its REAL outcome (`WriteOutcome`). After
// the POST, Lectio's answer is checked for validation errors and the page
// state is re-read (the document/folder is gone, the comment is saved, the
// new file is listed…). A timed-out submit is never reported as success or
// plain failure — it is verified, and 'unknown' when Lectio can't be re-read.

import { uploadFileToLectio } from './beskeder-submit';
import { isSessionExpired } from './iframe-post';
import { lectioExclusive, lectioFetch } from './lectio-fetch';
import { LectioUploadError, sanitizeLectioUploadFilename } from './lectio-file-upload';
import {
  SEARCH_JUST_THIS_FOLDER_FIELD,
  findFolderById,
  parseDocumentGrid,
  parseFolderTree,
} from './dokumenter-parser';
import {
  WriteOutcomeUnknownError,
  findPostbackError,
  isWriteOutcomeUnknown,
  normalizeFormValue,
  type WriteOutcome,
} from './write-verify';

/** A failure before anything was submitted to Lectio. */
class NotSentError extends Error {}

/** GET a Lectio page for verification. Null when it could not be read. */
async function fetchLectioDoc(url: string): Promise<Document | null> {
  try {
    const resp = await lectioFetch(new URL(url, window.location.origin).href, {
      credentials: 'include', lane: 'user', cache: 'no-store',
    });
    if (resp.type === 'opaqueredirect') return null;
    const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
    return isSessionExpired(doc) ? null : doc;
  } catch {
    return null;
  }
}

/**
 * Run a write and decide its outcome. `write` returns Lectio's final answer;
 * `verify` re-reads the page state: true = the change is there, false = it is
 * not, null = unreadable.
 */
export async function runVerifiedWrite(
  write: () => Promise<Document | null>,
  verify: () => Promise<boolean | null>,
): Promise<WriteOutcome> {
  try {
    const doc = await write();
    if (doc && (findPostbackError(doc) || isSessionExpired(doc))) return 'not_landed';
  } catch (err) {
    if (err instanceof NotSentError) return 'not_landed';
    if (!isWriteOutcomeUnknown(err)) console.error('[BetterLectio] Document action failed:', err);
    // Fall through: the POST may still have landed.
  }
  let verified: boolean | null = null;
  try {
    verified = await verify();
  } catch {
    verified = null;
  }
  if (verified === null) return 'unknown';
  return verified ? 'landed' : 'not_landed';
}

function documentsOverviewUrl(schoolId: string, folderId: string): string {
  const url = new URL(`/lectio/${schoolId}/DokumentOversigt.aspx`, window.location.origin);
  const elevid = new URL(window.location.href).searchParams.get('elevid');
  if (elevid) url.searchParams.set('elevid', elevid);
  url.searchParams.set('folderid', folderId);
  return url.href;
}

function folderEditUrl(schoolId: string, folderId: string): string {
  const url = new URL(`/lectio/${schoolId}/DokumentFolderRediger.aspx`, window.location.origin);
  url.searchParams.set('folderid', folderId);
  return url.href;
}

function sameName(a: string, b: string): boolean {
  const n = (v: string) => v.normalize('NFC').trim().toLowerCase();
  return n(a) === n(b);
}

/** Folder still present on its edit page? (name field filled = exists). */
function folderStillExists(doc: Document, name: string): boolean {
  const nameInput = doc.querySelector<HTMLInputElement>('#m_Content_EditFolderName_tb, input[name$="$EditFolderName$tb"]');
  const value = nameInput?.value ?? nameInput?.getAttribute('value') ?? '';
  return !!value.trim() && (!name || sameName(value, name));
}

/** Document still present on its edit page? */
function documentStillExists(doc: Document): boolean {
  return !!doc.querySelector('#m_Content_GetDocumentlink')?.textContent?.trim();
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Load a URL in a hidden iframe and wait for it to finish loading.
 * Returns the iframe's contentDocument for reading/manipulating.
 */
function loadInIframe(url: string, timeoutMs = 30_000): Promise<{ doc: Document; iframe: HTMLIFrameElement }> {
  // One slot of the serialized Lectio queue per iframe navigation.
  return lectioExclusive(() => loadInIframeNow(url, timeoutMs));
}

function loadInIframeNow(url: string, timeoutMs: number): Promise<{ doc: Document; iframe: HTMLIFrameElement }> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.name = `bl-doc-action-${Date.now()}`;

    const timer = setTimeout(() => {
      iframe.remove();
      reject(new Error('Iframe load timeout'));
    }, timeoutMs);

    iframe.addEventListener('load', () => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) throw new Error('No iframe document');
        // Skip the initial about:blank load
        if (doc.location?.href === 'about:blank') return;
        clearTimeout(timer);
        resolve({ doc, iframe });
      } catch (err) {
        clearTimeout(timer);
        iframe.remove();
        reject(err);
      }
    });

    document.body.appendChild(iframe);
    iframe.src = url;
  });
}

/**
 * Submit the form inside an iframe and wait for the response.
 * Modifies the form fields, then submits.
 */
function submitIframeForm(
  iframe: HTMLIFrameElement,
  fieldOverrides: Record<string, string>,
  timeoutMs = 30_000,
): Promise<Document> {
  return lectioExclusive(() => submitIframeFormNow(iframe, fieldOverrides, timeoutMs));
}

function submitIframeFormNow(
  iframe: HTMLIFrameElement,
  fieldOverrides: Record<string, string>,
  timeoutMs: number,
): Promise<Document> {
  return new Promise((resolve, reject) => {
    const doc = iframe.contentDocument;
    if (!doc) return reject(new Error('No iframe document'));

    const form = doc.getElementById('aspnetForm') as HTMLFormElement | null;
    if (!form) return reject(new Error('No form in iframe'));

    // Apply all field overrides — set existing inputs or create hidden ones
    for (const [name, value] of Object.entries(fieldOverrides)) {
      // Try exact name match first (hidden inputs, textareas, etc.)
      let el = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `input[name="${CSS.escape(name)}"], textarea[name="${CSS.escape(name)}"]`,
      );
      if (el) {
        el.value = value;
      } else {
        // Create a new hidden input
        const hidden = doc.createElement('input');
        hidden.type = 'hidden';
        hidden.name = name;
        hidden.value = value;
        form.appendChild(hidden);
      }
    }

    // Also sync JS .value to attribute for __EVENTTARGET/__EVENTARGUMENT
    // (these are the standard ASP.NET postback fields)
    const etEl = doc.getElementById('__EVENTTARGET') as HTMLInputElement | null;
    const eaEl = doc.getElementById('__EVENTARGUMENT') as HTMLInputElement | null;
    if (etEl && fieldOverrides['__EVENTTARGET'] != null) etEl.value = fieldOverrides['__EVENTTARGET'];
    if (eaEl && fieldOverrides['__EVENTARGUMENT'] != null) eaEl.value = fieldOverrides['__EVENTARGUMENT'];

    const timer = setTimeout(() => {
      iframe.remove();
      // Submitted but unanswered: the change may have landed. Callers verify.
      reject(new WriteOutcomeUnknownError('Submit timeout', 'timeout'));
    }, timeoutMs);

    iframe.addEventListener('load', function onLoad() {
      iframe.removeEventListener('load', onLoad);
      try {
        const responseDoc = iframe.contentDocument;
        // Cross-origin = the browser's own error page after submitting.
        if (!responseDoc) throw new WriteOutcomeUnknownError('No response document', 'network_error_page');
        clearTimeout(timer);
        resolve(responseDoc);
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });

    // Direct form submit — bypasses Lectio's __doPostBack override
    // and any window.confirm() dialogs
    form.submit();
  });
}

// ── Search ──────────────────────────────────────────────────────────────

/**
 * The fields Lectio's search postback needs on top of the page's hidden
 * ASP.NET fields. "Søg kun i denne mappe" is a plain checkbox: ASP.NET only
 * receives it when ticked (value `on`), and an absent field means all folders.
 */
export function buildDocumentSearchFields(
  hiddenFields: Record<string, string>,
  query: string,
  options: { justThisFolder?: boolean } = {},
): Record<string, string> {
  const fields: Record<string, string> = { ...hiddenFields };
  delete fields[SEARCH_JUST_THIS_FOLDER_FIELD];
  fields['__EVENTTARGET'] = 's$m$Content$Content$SearchBtn';
  fields['__EVENTARGUMENT'] = '';
  fields['s$m$Content$Content$SearchTb$tb'] = query;
  if (options.justThisFolder) fields[SEARCH_JUST_THIS_FOLDER_FIELD] = 'on';
  return fields;
}

export function triggerDocumentSearch(
  query: string,
  options: { justThisFolder?: boolean } = {},
): void {
  if (!query.trim()) return;

  const form = document.getElementById('aspnetForm') as HTMLFormElement | null;
  if (!form) return;

  // Collect hidden fields
  const hidden: Record<string, string> = {};
  form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]').forEach((el) => {
    hidden[el.name] = el.value;
  });
  const tokens = buildDocumentSearchFields(hidden, query, options);

  const action = form.getAttribute('action') || window.location.pathname;
  const actionUrl = new URL(action, window.location.href).href;

  const submitForm = document.createElement('form');
  submitForm.method = 'POST';
  submitForm.action = actionUrl;
  submitForm.style.display = 'none';

  for (const [name, value] of Object.entries(tokens)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    submitForm.appendChild(input);
  }

  document.body.appendChild(submitForm);
  submitForm.submit();
}

// ── File Upload ─────────────────────────────────────────────────────────

/**
 * Lectio's upload endpoint often answers HTTP 413 well below any limit we
 * know of. Above this size we warn before uploading. Local to Dokumenter on
 * purpose: the shared uploader and its request stay unchanged.
 */
export const DOKUMENTER_LARGE_FILE_WARN_BYTES = 20 * 1024 * 1024;

export function isLargeForLectio(file: { size: number }): boolean {
  return file.size > DOKUMENTER_LARGE_FILE_WARN_BYTES;
}

/** Lectio answered the file upload with HTTP 413 Payload Too Large. */
export function isUploadTooLarge(err: unknown): boolean {
  return err instanceof LectioUploadError
    && err.code === 'http_error'
    && Number(err.telemetry.http_status) === 413;
}

/** A Dokumenter upload's outcome; `too_large` = Lectio refused it with 413, nothing was saved. */
export type DocumentUploadOutcome = WriteOutcome | 'too_large';

export async function uploadDocumentToFolder(
  file: File,
  folderId: string,
  schoolId: string,
  onStatus?: (status: 'uploading' | 'saving' | 'done' | 'error') => void,
): Promise<DocumentUploadOutcome> {
  const overviewUrl = documentsOverviewUrl(schoolId, folderId);
  const uploadedName = sanitizeLectioUploadFilename(file.name);
  const snapshot = (doc: Document) => {
    const files = parseDocumentGrid(doc).files;
    return {
      total: files.length,
      named: files.filter((f) => sameName(f.name, uploadedName) || sameName(f.name, file.name)).length,
    };
  };
  // Snapshot the folder first so an older file with the same name is not
  // mistaken for this upload.
  const beforeDoc = await fetchLectioDoc(overviewUrl);
  const before = beforeDoc ? snapshot(beforeDoc) : null;
  let tooLarge = false;

  const outcome = await runVerifiedWrite(
    async () => {
      // Step 1: Upload file blob (creates no document on its own)
      onStatus?.('uploading');
      let serializedId: string;
      try {
        serializedId = await uploadFileToLectio(file, schoolId);
      } catch (err) {
        tooLarge = isUploadTooLarge(err);
        console.error('[BetterLectio] Document upload failed:', err);
        throw new NotSentError('upload failed');
      }

      // Step 2: Load the new-document page in a hidden iframe
      onStatus?.('saving');
      const editPageUrl = new URL(`/lectio/${schoolId}/dokumentrediger.aspx`, window.location.origin);
      editPageUrl.searchParams.set('folderid', folderId);
      let iframe: HTMLIFrameElement;
      try {
        ({ iframe } = await loadInIframe(editPageUrl.href));
      } catch {
        throw new NotSentError('edit page did not load');
      }

      try {
        // Step 3: Set the document chooser field and submit
        const chooserDoc = await submitIframeForm(iframe, {
          '__EVENTTARGET': 'm$Content$docChooser',
          '__EVENTARGUMENT': 'documentId',
          'm$Content$docChooser$selectedDocumentId': JSON.stringify({ serializedId }),
          'm$Content$EditDocComments$tb': '',
        });
        if (findPostbackError(chooserDoc)) throw new NotSentError('document chooser rejected');

        // Step 4: Save — the iframe has the updated page after the chooser postback
        return await submitIframeForm(iframe, {
          '__EVENTTARGET': 'm$Content$SaveButtonsRow$svbtn',
          '__EVENTARGUMENT': '',
        });
      } finally {
        iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(overviewUrl);
      if (!doc) return null;
      const after = snapshot(doc);
      if (!before) return after.named > 0 ? null : false; // no baseline: a match could be an older file
      // Lectio may list the file under a rewritten name: a new row counts too.
      return after.named > before.named || after.total > before.total;
    },
  );
  onStatus?.(outcome === 'landed' ? 'done' : 'error');
  // The blob never reached Lectio, so no document can exist: not_landed is certain.
  if (tooLarge && outcome === 'not_landed') return 'too_large';
  return outcome;
}

// ── Folder Creation ─────────────────────────────────────────────────────

export async function createDocumentFolder(
  folderName: string,
  parentFolderId: string,
  schoolId: string,
  comment?: string,
): Promise<WriteOutcome> {
  const overviewUrl = documentsOverviewUrl(schoolId, parentFolderId);
  const countNamed = (doc: Document): number | null => {
    const parent = findFolderById(parseFolderTree(doc), parentFolderId);
    return parent ? parent.children.filter((c) => sameName(c.name, folderName)).length : null;
  };
  const beforeDoc = await fetchLectioDoc(overviewUrl);
  const before = beforeDoc ? countNamed(beforeDoc) : null;

  return runVerifiedWrite(
    async () => {
      const folderUrl = new URL(`/lectio/${schoolId}/DokumentFolderRediger.aspx`, window.location.origin);
      folderUrl.searchParams.set('parentfolderid', parentFolderId);
      let loaded: { doc: Document; iframe: HTMLIFrameElement };
      try {
        loaded = await loadInIframe(folderUrl.href);
      } catch {
        throw new NotSentError('folder page did not load');
      }
      const { doc, iframe } = loaded;
      try {
        const nameInput = doc.querySelector<HTMLInputElement>('input[type="text"][name*="Content"]');
        const nameFieldName = nameInput?.name ?? 'm$Content$FolderNameTB$tb';
        const fields: Record<string, string> = {
          [nameFieldName]: folderName,
          '__EVENTTARGET': 'm$Content$SaveButtonsRow$svbtn',
          '__EVENTARGUMENT': '',
        };
        const commentTextarea = doc.querySelector<HTMLTextAreaElement>('textarea[name*="Content"]');
        if (commentTextarea) fields[commentTextarea.name] = comment ?? '';
        return await submitIframeForm(iframe, fields);
      } finally {
        iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(overviewUrl);
      const after = doc ? countNamed(doc) : null;
      if (after === null) return null;
      return after > (before ?? 0);
    },
  );
}

// ── Folder Detail (for edit modal) ──────────────────────────────────────

export interface FolderDetail {
  name: string;
  comment: string;
  isPublic: boolean;
  folderId: string;
  nameFieldName: string;
  commentFieldName: string;
  publicFieldName: string;
  deleteTarget: string;
  /** DokumentFolderRediger URL, re-read to verify saves/deletes. */
  editUrl: string;
  _iframe: HTMLIFrameElement;
}

export async function fetchFolderDetail(
  folderId: string,
  schoolId: string,
): Promise<FolderDetail | null> {
  try {
    const url = new URL(
      `/lectio/${schoolId}/DokumentFolderRediger.aspx`,
      window.location.origin,
    );
    url.searchParams.set('folderid', folderId);

    const { doc, iframe } = await loadInIframe(url.href);

    const nameInput = doc.querySelector<HTMLInputElement>(
      '#m_Content_EditFolderName_tb',
    );
    const name = nameInput?.value ?? '';
    const nameFieldName = nameInput?.name ?? 'm$Content$EditFolderName$tb';

    const commentEl = doc.querySelector<HTMLTextAreaElement>(
      '#m_Content_EditFolderComments',
    );
    const comment = commentEl?.value ?? commentEl?.textContent?.trim() ?? '';
    const commentFieldName = commentEl?.name ?? 'm$Content$EditFolderComments';

    const publicCheckbox = doc.querySelector<HTMLInputElement>(
      '#m_Content_EditFolderIsPublic',
    );
    const isPublic = publicCheckbox?.checked ?? false;
    const publicFieldName = publicCheckbox?.name ?? 'm$Content$EditFolderIsPublic';

    // Find delete button target
    const deleteBtn = doc.querySelector<HTMLAnchorElement>(
      '#m_Content_EditFolderDeleteButton',
    );
    let deleteTarget = 'm$Content$EditFolderDeleteButton';
    if (deleteBtn) {
      const onclick = deleteBtn.getAttribute('onclick') ?? '';
      const match = onclick.match(/__doPostBack\('([^']+)'/);
      if (match) deleteTarget = match[1];
    }

    return {
      name,
      comment,
      isPublic,
      folderId,
      nameFieldName,
      commentFieldName,
      publicFieldName,
      deleteTarget,
      editUrl: url.href,
      _iframe: iframe,
    };
  } catch (err) {
    console.error('[BetterLectio] Failed to fetch folder detail:', err);
    return null;
  }
}

export async function saveFolderEdits(
  detail: FolderDetail,
  newName: string,
  newComment: string,
  newIsPublic: boolean,
): Promise<WriteOutcome> {
  return runVerifiedWrite(
    async () => {
      // Set the checkbox directly in the iframe DOM (can't do via submitIframeForm value)
      const doc = detail._iframe.contentDocument;
      if (!doc) throw new NotSentError('iframe lost');
      const cb = doc.querySelector<HTMLInputElement>(`[name="${CSS.escape(detail.publicFieldName)}"]`);
      if (cb) cb.checked = newIsPublic;
      try {
        return await submitIframeForm(detail._iframe, {
          [detail.nameFieldName]: newName,
          [detail.commentFieldName]: newComment,
          '__EVENTTARGET': 'm$Content$SaveButtonsRow$svbtn',
          '__EVENTARGUMENT': '',
        });
      } finally {
        detail._iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(detail.editUrl);
      if (!doc) return null;
      const nameInput = doc.querySelector<HTMLInputElement>('#m_Content_EditFolderName_tb');
      if (!nameInput) return null;
      const commentEl = doc.querySelector<HTMLTextAreaElement>('#m_Content_EditFolderComments');
      const comment = commentEl?.value ?? commentEl?.textContent ?? '';
      return sameName(nameInput.value, newName)
        && normalizeFormValue(comment) === normalizeFormValue(newComment);
    },
  );
}

export async function deleteFolder(detail: FolderDetail): Promise<WriteOutcome> {
  return runVerifiedWrite(
    async () => {
      try {
        return await submitIframeForm(detail._iframe, {
          '__EVENTTARGET': detail.deleteTarget,
          '__EVENTARGUMENT': '',
        });
      } finally {
        detail._iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(detail.editUrl);
      return doc ? !folderStillExists(doc, detail.name) : null;
    },
  );
}

// ── Document Detail (for edit modal) ────────────────────────────────────

export interface DocAffiliation {
  name: string;
  canEdit: boolean;
  folder: string;
  /** Row index for DEL$ postback, e.g. 0, 1, 2 */
  rowIndex: number;
}

export interface DocumentDetail {
  id: string;
  name: string;
  size: string;
  createdBy: string;
  changedBy: string;
  comment: string;
  isPublic: boolean;
  editUrl: string;
  commentFieldName: string;
  publicFieldName: string;
  affiliations: DocAffiliation[];
  /** The hidden iframe holding the live edit page — kept alive for saving */
  _iframe: HTMLIFrameElement;
}

export async function fetchDocumentDetail(
  editUrl: string,
): Promise<DocumentDetail | null> {
  try {
    const { doc, iframe } = await loadInIframe(editUrl);

    const nameEl = doc.querySelector('#m_Content_GetDocumentlink');
    const name = nameEl?.textContent?.trim() ?? '';

    let size = '';
    let createdBy = '';
    let changedBy = '';
    for (const row of doc.querySelectorAll('.ls-std-table-inputlist tr')) {
      const th = row.querySelector('th')?.textContent?.trim() ?? '';
      const td = row.querySelector('td')?.textContent?.trim() ?? '';
      if (th.includes('Størrelse')) size = td;
      if (th.includes('Oprettet')) createdBy = td;
      if (th.includes('Ændret')) changedBy = td;
    }

    const commentField = doc.querySelector<HTMLTextAreaElement>(
      'textarea[name*="EditDocComments"]',
    );
    const comment = commentField?.value ?? commentField?.textContent?.trim() ?? '';
    const commentFieldName = commentField?.name ?? 'm$Content$EditDocComments$tb';

    const publicCheckbox = doc.querySelector<HTMLInputElement>(
      'input[name*="EditDocIsPublic"]',
    );
    const isPublic = publicCheckbox?.checked ?? false;
    const publicFieldName = publicCheckbox?.name ?? 'm$Content$EditDocIsPublic';

    // Parse affiliations from AffiliationsGV table
    const affiliations: DocAffiliation[] = [];
    const affRows = doc.querySelectorAll('#m_Content_AffiliationsGV tr');
    for (let i = 1; i < affRows.length; i++) { // skip header row
      const row = affRows[i];
      const cells = row.querySelectorAll('td');
      if (cells.length < 3) continue;

      const affName = cells[0]?.textContent?.trim() ?? '';
      const canEditCheckbox = cells[1]?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      const canEdit = canEditCheckbox?.checked ?? false;
      const folderLabel = cells[2]?.querySelector('span[id*="FolderBox_ctl02"]')?.textContent?.trim() ?? '\\';

      affiliations.push({
        name: affName,
        canEdit,
        folder: folderLabel,
        rowIndex: i - 1,
      });
    }

    const idMatch = editUrl.match(/dokumentid=(\d+)/i);

    return {
      id: idMatch?.[1] ?? '',
      name,
      size,
      createdBy,
      changedBy,
      comment,
      isPublic,
      editUrl,
      commentFieldName,
      publicFieldName,
      affiliations,
      _iframe: iframe,
    };
  } catch (err) {
    console.error('[BetterLectio] Failed to fetch document detail:', err);
    return null;
  }
}

// ── Affiliations ────────────────────────────────────────────────────────

function countAffiliations(doc: Document): number {
  return Math.max(0, doc.querySelectorAll('#m_Content_AffiliationsGV tr').length - 1);
}

/**
 * Remove an affiliation row from the document. After removal, the iframe
 * reloads with the updated page — call fetchDocumentDetail again to
 * get fresh affiliations. Verified by the affiliation count shrinking.
 */
export async function removeAffiliation(
  detail: DocumentDetail,
  rowIndex: number,
): Promise<WriteOutcome> {
  const before = detail.affiliations.length;
  let after: number | null = null;
  return runVerifiedWrite(
    async () => {
      const doc = await submitIframeForm(detail._iframe, {
        '__EVENTTARGET': 'm$Content$AffiliationsGV',
        '__EVENTARGUMENT': `DEL$${rowIndex}`,
      });
      after = countAffiliations(doc);
      return doc;
    },
    async () => (after === null ? null : after < before),
  );
}

/**
 * Add an affiliation by setting the search input value and triggering
 * the "Tilføj" button postback inside the iframe. Verified by the count growing.
 */
export async function addAffiliation(
  detail: DocumentDetail,
  entityId: string,
): Promise<WriteOutcome> {
  const before = detail.affiliations.length;
  let after: number | null = null;
  return runVerifiedWrite(
    async () => {
      const doc = await submitIframeForm(detail._iframe, {
        'm$Content$EditDocRelatedAddDD$inpid': entityId,
        '__EVENTTARGET': 'm$Content$EditDocRelatedAddButton',
        '__EVENTARGUMENT': '',
      });
      after = countAffiliations(doc);
      return doc;
    },
    async () => (after === null ? null : after > before),
  );
}

// ── Save Document Edits ─────────────────────────────────────────────────

export async function saveDocumentEdits(
  detail: DocumentDetail,
  newComment: string,
  newIsPublic: boolean,
): Promise<WriteOutcome> {
  return runVerifiedWrite(
    async () => {
      const doc = detail._iframe.contentDocument;
      if (!doc) throw new NotSentError('iframe lost');
      const commentEl = doc.querySelector<HTMLTextAreaElement>(`[name="${CSS.escape(detail.commentFieldName)}"]`);
      if (commentEl) commentEl.value = newComment;
      const publicEl = doc.querySelector<HTMLInputElement>(`[name="${CSS.escape(detail.publicFieldName)}"]`);
      if (publicEl) publicEl.checked = newIsPublic;
      try {
        return await submitIframeForm(detail._iframe, {
          '__EVENTTARGET': 'm$Content$SaveButtonsRow$svbtn',
          '__EVENTARGUMENT': '',
          [detail.commentFieldName]: newComment,
        });
      } finally {
        detail._iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(detail.editUrl);
      if (!doc || !documentStillExists(doc)) return null;
      const commentEl = doc.querySelector<HTMLTextAreaElement>('textarea[name*="EditDocComments"]');
      const comment = commentEl?.value ?? commentEl?.textContent ?? '';
      const publicEl = doc.querySelector<HTMLInputElement>('input[name*="EditDocIsPublic"]');
      const isPublic = publicEl ? (publicEl.checked || publicEl.hasAttribute('checked')) : newIsPublic;
      return normalizeFormValue(comment) === normalizeFormValue(newComment) && isPublic === newIsPublic;
    },
  );
}

// ── Delete Document ─────────────────────────────────────────────────────

/**
 * Delete a document via the Slet button on dokumentrediger.aspx.
 * Only works for documents you own (the button won't exist otherwise).
 *
 * The Slet button uses: __doPostBack('m$Content$SaveButtonsRow$db','Delete')
 * Verified by re-reading the edit page: the document must be gone.
 */
export async function deleteDocument(editUrl: string): Promise<WriteOutcome> {
  return runVerifiedWrite(
    async () => {
      let loaded: { doc: Document; iframe: HTMLIFrameElement };
      try {
        loaded = await loadInIframe(editUrl);
      } catch {
        throw new NotSentError('edit page did not load');
      }
      const { doc, iframe } = loaded;
      try {
        // Extract the exact postback target and argument from the Slet button
        const deleteBtn = doc.querySelector<HTMLAnchorElement>('#m_Content_SaveButtonsRow_db');
        let target = 'm$Content$SaveButtonsRow$db';
        let arg = 'Delete';
        const onclick = deleteBtn?.getAttribute('onclick') ?? '';
        const match = onclick.match(/__doPostBack\('([^']+)','([^']*)'\)/);
        if (match) {
          target = match[1];
          arg = match[2];
        }
        return await submitIframeForm(iframe, {
          '__EVENTTARGET': target,
          '__EVENTARGUMENT': arg,
        });
      } finally {
        iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(editUrl);
      return doc ? !documentStillExists(doc) : null;
    },
  );
}

// ── Delete Folder ───────────────────────────────────────────────────────

export async function deleteDocumentFolder(
  folderId: string,
  schoolId: string,
): Promise<WriteOutcome> {
  const editUrl = folderEditUrl(schoolId, folderId);
  let folderName = '';
  return runVerifiedWrite(
    async () => {
      let loaded: { doc: Document; iframe: HTMLIFrameElement };
      try {
        loaded = await loadInIframe(editUrl);
      } catch {
        throw new NotSentError('folder page did not load');
      }
      const { doc, iframe } = loaded;
      folderName = doc.querySelector<HTMLInputElement>('#m_Content_EditFolderName_tb')?.value ?? '';
      try {
        const deleteBtn = doc.querySelector<HTMLAnchorElement>('a[id*="dbtn"]');
        const onclick = deleteBtn?.getAttribute('onclick') ?? '';
        const match = onclick.match(/PostBackOptions\("([^"]+)"/) ?? onclick.match(/__doPostBack\('([^']+)'/);
        return await submitIframeForm(iframe, {
          '__EVENTTARGET': match?.[1] ?? 'm$Content$SaveButtonsRow$dbtn',
          '__EVENTARGUMENT': '',
        });
      } finally {
        iframe.remove();
      }
    },
    async () => {
      const doc = await fetchLectioDoc(editUrl);
      return doc ? !folderStillExists(doc, folderName) : null;
    },
  );
}
