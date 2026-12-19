// ── Dokumenter page DOM parser ──────────────────────────────────────────
//
// Parses the native Lectio DokumentOversigt.aspx page into typed data
// structures for the BetterLectio DokumenterPage component.

import { headerMatches } from './header-match';

// ── Types ───────────────────────────────────────────────────────────────

export type FolderIcon =
  | 'recent'
  | 'personal'
  | 'hold'
  | 'folder'
  | 'activity'
  | 'materials'
  | 'group';

export interface DocFolder {
  /** lec-node-id, e.g. "S72721772841__5" or "H73099244933__" */
  id: string;
  name: string;
  icon: FolderIcon;
  comment?: string;
  children: DocFolder[];
  depth: number;
  /** Raw hold code for hold-mapping color resolution, e.g. "1x MA" */
  holdCode?: string;
}

export interface DocChangedBy {
  name: string;
  initials: string;
  contextCard: string;
  isTeacher: boolean;
}

export interface DocFile {
  /** documentid from download href */
  id: string;
  name: string;
  /** Lowercase extension without dot, e.g. "pdf", "docx" */
  extension: string;
  comment: string;
  changedBy: DocChangedBy | null;
  date: string;
  size: string;
  editUrl: string;
  downloadUrl: string;
  hasCheckbox: boolean;
}

export interface CurrentFolder {
  label: string;
  iconSrc: string;
  comment: string;
  folderId: string;
}

export interface DokumenterPageData {
  folders: DocFolder[];
  files: DocFile[];
  currentFolder: CurrentFolder;
  /** The selected folder's lec-node-id */
  selectedFolderId: string | null;
  /** Available move-to-folder options from the toolbar dropdown */
  moveTargets: { value: string; label: string }[];
  /** Whether the current folder supports checkboxes (editable folder) */
  hasCheckboxes: boolean;
  /**
   * Whether Lectio lets this user add a file to the current folder (its own
   * "Ny fil" button is present and enabled). True for an empty folder too,
   * which has no grid and therefore no checkbox column.
   */
  canCreateDocument: boolean;
  /** Whether Lectio lets this user add a subfolder here ("Ny mappe"). */
  canCreateFolder: boolean;
  /** Lectio's search box state, echoed back on a search result page. */
  search: DocSearchState;
}

export interface DocSearchState {
  /** Text in Lectio's own search box (non-empty only after a search). */
  query: string;
  /**
   * "Søg kun i denne mappe", only taken from the page after a search: Lectio
   * renders the box ticked on a fresh page, while BetterLectio's default is
   * all folders.
   */
  justThisFolder: boolean;
}

// ── Icon classification helpers ─────────────────────────────────────────

const ICON_MAP: Record<string, FolderIcon> = {
  'newdocsfolder.gif': 'recent',
  'mydocfolder.gif': 'personal',
  'class.auto': 'hold',
  'folder.gif': 'folder',
  'lesson.auto': 'activity',
  'book.auto': 'materials',
};

function classifyFolderIcon(src: string): FolderIcon {
  for (const [fragment, icon] of Object.entries(ICON_MAP)) {
    if (src.includes(fragment)) return icon;
  }
  return 'folder';
}

// ── Folder tree parser ──────────────────────────────────────────────────

function parseFolderNode(
  container: Element,
  depth: number,
): DocFolder | null {
  const nodeId = container.getAttribute('lec-node-id');
  if (!nodeId) return null;

  const titleEl = container.querySelector(
    ':scope > .TreeNode-container .TreeNode-title',
  );
  const iconEl = container.querySelector<HTMLImageElement>(
    ':scope > .TreeNode-container .TreeNode-icon',
  );

  const name = titleEl?.textContent?.trim() ?? '';
  const comment = titleEl?.getAttribute('title') ?? undefined;
  const iconSrc = iconEl?.src ?? '';
  const icon = classifyFolderIcon(iconSrc);

  // Extract hold code for hold-mapping color — hold folder names look like "1x MA", "1g3 da"
  let holdCode: string | undefined;
  if (icon === 'hold') {
    holdCode = name;
  }

  // Parse children from sub-list
  const sublist = container.querySelector(':scope > [lec-role="ltv-sublist"]');
  const children: DocFolder[] = [];
  if (sublist) {
    const childContainers = sublist.querySelectorAll(
      ':scope > [lec-role="treeviewnodecontainer"]',
    );
    for (const child of childContainers) {
      const childFolder = parseFolderNode(child, depth + 1);
      if (childFolder) children.push(childFolder);
    }
  }

  return { id: nodeId, name, icon, comment, children, depth, holdCode };
}

export function parseFolderTree(doc: Document = document): DocFolder[] {
  const treeRoot = doc.getElementById('s_m_Content_Content_FolderTreeView');
  if (!treeRoot) return [];

  const topNodes = treeRoot.querySelectorAll(
    ':scope > [lec-role="treeviewnodecontainer"]',
  );
  const folders: DocFolder[] = [];
  for (const node of topNodes) {
    const folder = parseFolderNode(node, 0);
    if (folder) folders.push(folder);
  }
  return folders;
}

// ── Selected folder detection ───────────────────────────────────────────

export function getSelectedFolderId(doc: Document = document): string | null {
  const selectedNode = doc.querySelector(
    '#s_m_Content_Content_FolderTreeView .selectedFolder',
  );
  if (!selectedNode) return null;

  const container = selectedNode.closest('[lec-role="treeviewnodecontainer"]');
  return container?.getAttribute('lec-node-id') ?? null;
}

// ── Current folder info ─────────────────────────────────────────────────

export function parseCurrentFolder(
  doc: Document = document,
): CurrentFolder {
  const label =
    doc.getElementById('s_m_Content_Content_FolderLabel')?.textContent?.trim() ??
    'Dokumenter';
  const iconImg = doc.getElementById(
    's_m_Content_Content_SelectedFolderIcon',
  ) as HTMLImageElement | null;
  const iconSrc = iconImg?.src ?? '';

  // Folder comment (appears in .infoText under the h1)
  const infoDiv = doc.querySelector(
    '.lectiofilepicker-right .infoText, .ls-lectiofilepicker-container .infoText',
  );
  const comment = infoDiv?.textContent?.trim() ?? '';

  // Lectio keeps the current folder in WebForms/tree-view state. Folder
  // selections now post back to DokumentOversigt.aspx without adding a
  // folderid query parameter, so the selected node is the source of truth.
  // Keep the query parameter as a fallback for older/direct page variants.
  const selectedFolderId = getSelectedFolderId(doc);
  const documentHref = doc.location?.href
    ?? (typeof window !== 'undefined' ? window.location.href : 'https://www.lectio.dk/');
  const urlFolderId = new URL(documentHref).searchParams.get('folderid');
  const folderId = selectedFolderId ?? urlFolderId ?? '';

  return { label, iconSrc, comment, folderId };
}

// ── Document grid parser ────────────────────────────────────────────────

function extractExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx < 0 || dotIdx === filename.length - 1) return '';
  return filename.slice(dotIdx + 1).toLowerCase();
}

function extractDocumentId(href: string): string {
  // Regular download links: /lectio/XX/dokumenthent.aspx?documentid=12345
  const documentIdMatch =
    href.match(/documentid=(\d+)/i) ?? href.match(/dokumentid=(\d+)/i);
  if (documentIdMatch) return documentIdMatch[1];

  // Aktiviteter links: /lectio/XX/lc/{activityId}/res/{resourceId}
  const lcMatch = href.match(/\/lc\/\d+\/res\/(\d+)/i);
  if (lcMatch) return lcMatch[1];

  return '';
}

/** Column type identified from header text or sort command. */
type GridColumn =
  | 'filename'
  | 'comment'
  | 'changedBy'
  | 'date'
  | 'size'
  | 'checkbox'
  | 'edit'
  | 'unknown';

/**
 * Build a column map from the header row. Lectio uses different column
 * orders for different folder types — e.g. Aktiviteter shows only
 * [Dato, Filnavn, Kommentar, Størrelse] while hold/personal folders also
 * include Ændret af and a checkbox.
 */
function parseHeaderColumns(headerRow: Element): GridColumn[] {
  const cells = headerRow.querySelectorAll('th');
  const columns: GridColumn[] = [];

  for (const th of cells) {
    // Checkbox column
    if (th.querySelector('input[type="checkbox"]')) {
      columns.push('checkbox');
      continue;
    }

    // Sort commands are the most reliable signal. Lectio GridView sort headers
    // may render as <a href="javascript:__doPostBack(...,'Sort$Name')"> OR
    // <a href="#" onclick="javascript:__doPostBack(...,'Sort$Name')"> — check both.
    const sortLink = th.querySelector<HTMLAnchorElement>(
      'a[onclick*="Sort$"], a[href*="Sort$"]',
    );
    const sortHref = (sortLink?.getAttribute('onclick')
      ?? sortLink?.getAttribute('href') ?? '');
    if (/Sort\$Name\b/i.test(sortHref)) {
      columns.push('filename');
      continue;
    }
    if (/Sort\$Comments\b/i.test(sortHref)) {
      columns.push('comment');
      continue;
    }
    if (/Sort\$ChangedBy\b/i.test(sortHref)) {
      columns.push('changedBy');
      continue;
    }
    if (/Sort\$(UploadedDate|StartDateTime)\b/i.test(sortHref)) {
      columns.push('date');
      continue;
    }
    if (/Sort\$Bytes\b/i.test(sortHref)) {
      columns.push('size');
      continue;
    }

    // Fallback to exact header text (never substring: an unknown column must
    // stay 'unknown' rather than be read as a known one).
    const text = th.textContent;
    if (headerMatches(text, 'filnavn')) columns.push('filename');
    else if (headerMatches(text, 'kommentar')) columns.push('comment');
    else if (headerMatches(text, ['ændret af', 'andret af'])) columns.push('changedBy');
    else if (headerMatches(text, 'dato')) columns.push('date');
    else if (headerMatches(text, ['størrelse', 'storrelse'])) columns.push('size');
    else columns.push('unknown');
  }

  return columns;
}

export function parseDocumentGrid(doc: Document = document): {
  files: DocFile[];
  hasCheckboxes: boolean;
} {
  const table = doc.getElementById(
    's_m_Content_Content_DocumentGridView',
  ) as HTMLTableElement | null;
  // Also try the alternate ID pattern Lectio sometimes uses
  const altTable = table ?? doc.getElementById(
    's_m_Content_Content_DocumentGridView_ctl00',
  ) as HTMLTableElement | null;

  if (!altTable) {
    // Check for empty state
    const noRecord = doc.querySelector(
      '#s_m_Content_Content_DocumentGridView .noRecord',
    );
    if (noRecord) return { files: [], hasCheckboxes: false };
    return { files: [], hasCheckboxes: false };
  }

  const rows = altTable.querySelectorAll('tr');
  if (rows.length < 2) return { files: [], hasCheckboxes: false };

  // Parse header to determine column layout for this folder type
  const headerRow = rows[0];
  const columns = parseHeaderColumns(headerRow);
  const hasCheckboxes = columns.includes('checkbox');

  const files: DocFile[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    // Skip rows that are just the noRecord message
    if (row.querySelector('.noRecord')) continue;

    const file = parseDesktopRow(row, columns, hasCheckboxes);
    if (file) {
      files.push(file);
      continue;
    }

    // Fallback: try mobile layout
    const mobileCell = row.querySelector('td.OnlyMobile');
    if (mobileCell) {
      const mobileFile = parseMobileCell(mobileCell, hasCheckboxes);
      if (mobileFile) files.push(mobileFile);
    }
  }

  return { files, hasCheckboxes };
}

/** Match both the legacy dokumenthent.aspx format and the Aktiviteter /lc/…/res/ format. */
const FILE_LINK_SELECTOR =
  'a[href*="dokumenthent"], a[href*="DokumentHent"], a[href*="/lc/"]';

function parseDesktopRow(
  row: Element,
  columns: GridColumn[],
  hasCheckboxes: boolean,
): DocFile | null {
  const cells = row.querySelectorAll(':scope > td');
  if (cells.length === 0) return null;

  // Map each known column to its cell, ignoring 'unknown'/'edit' slots
  const cellByColumn = new Map<GridColumn, Element>();
  for (let i = 0; i < columns.length && i < cells.length; i++) {
    const col = columns[i];
    if (col !== 'unknown' && !cellByColumn.has(col)) {
      cellByColumn.set(col, cells[i]);
    }
  }

  const filenameCell = cellByColumn.get('filename');
  if (!filenameCell) return null;

  const fileLink = filenameCell.querySelector<HTMLAnchorElement>(
    FILE_LINK_SELECTOR,
  );
  if (!fileLink) return null;

  const downloadUrl = fileLink.href;
  const id = extractDocumentId(downloadUrl);
  const name = fileLink.textContent?.trim() ?? '';
  const extension = extractExtension(name);

  // Comment
  const commentCell = cellByColumn.get('comment');
  const commentSpan = commentCell?.querySelector('span[title]');
  const comment =
    commentSpan?.getAttribute('title')?.trim() ??
    commentSpan?.textContent?.trim() ??
    commentCell?.textContent?.trim() ??
    '';

  // Changed by
  let changedBy: DocChangedBy | null = null;
  const changedByCell = cellByColumn.get('changedBy');
  if (changedByCell) {
    const personSpan = changedByCell.querySelector(
      '.prepend-fonticon-teacher, .prepend-fonticon-student',
    );
    if (personSpan) {
      const isTeacher = personSpan.classList.contains('prepend-fonticon-teacher');
      const fullName = personSpan.getAttribute('title') ?? '';
      const initials = personSpan.textContent?.trim() ?? '';
      const contextCard =
        changedByCell
          .closest('[data-lectioContextCard]')
          ?.getAttribute('data-lectioContextCard') ??
        changedByCell.getAttribute('data-lectioContextCard') ??
        '';
      changedBy = { name: fullName, initials, contextCard, isTeacher };
    }
  }

  // Date and size
  const date = cellByColumn.get('date')?.textContent?.trim() ?? '';
  const size = cellByColumn.get('size')?.textContent?.trim() ?? '';

  // Edit URL — look anywhere in the row since column mapping doesn't track it
  const editLink = row.querySelector<HTMLAnchorElement>(
    'a[href*="dokumentrediger"]',
  );
  const editUrl = editLink?.href ?? '';

  return {
    id,
    name,
    extension,
    comment,
    changedBy,
    date,
    size,
    editUrl,
    downloadUrl,
    hasCheckbox: hasCheckboxes,
  };
}

function parseMobileCell(cell: Element, hasCheckboxes: boolean): DocFile | null {
  const filenameLink = cell.querySelector<HTMLAnchorElement>(FILE_LINK_SELECTOR);
  if (!filenameLink) return null;

  const downloadUrl = (filenameLink as HTMLAnchorElement).href;
  const id = extractDocumentId(downloadUrl);
  const name = filenameLink.textContent?.trim() ?? '';
  const extension = extractExtension(name);

  const dateDiv = cell.querySelector('.document-list-datetime');
  const date = dateDiv?.textContent?.trim() ?? '';

  const personSpan = cell.querySelector(
    '.prepend-fonticon-teacher, .prepend-fonticon-student',
  );
  let changedBy: DocChangedBy | null = null;
  if (personSpan) {
    const isTeacher = personSpan.classList.contains('prepend-fonticon-teacher');
    changedBy = {
      name: personSpan.getAttribute('title') ?? '',
      initials: personSpan.textContent?.trim() ?? '',
      contextCard: '',
      isTeacher,
    };
  }

  const editLink = cell.querySelector('a[href*="dokumentrediger"]');
  const editUrl = (editLink as HTMLAnchorElement)?.href ?? '';

  return {
    id,
    name,
    extension,
    comment: '',
    changedBy,
    date,
    size: '',
    editUrl,
    downloadUrl,
    hasCheckbox: hasCheckboxes,
  };
}

// ── Move targets parser ─────────────────────────────────────────────────

export function parseMoveTargets(
  doc: Document = document,
): { value: string; label: string }[] {
  const select = doc.querySelector<HTMLSelectElement>(
    '[name="s$m$Content$Content$FolderSelect$ctl03"]',
  );
  if (!select) return [];

  return Array.from(select.options).map((opt) => ({
    value: opt.value,
    label: opt.textContent?.trim() ?? '',
  }));
}

// ── Create permissions ──────────────────────────────────────────────────

/** State of one of Lectio's own toolbar buttons. */
export type NativeButtonState = 'enabled' | 'disabled' | 'missing';

/**
 * Lectio renders "Ny fil" / "Ny mappe" for every folder, but as
 * `disabled='disabled'` with `onclick='return false;'` where the user may not
 * add anything (e.g. "Nyeste dokumenter"). Only a live postback counts.
 */
export function nativeButtonState(doc: Document, id: string): NativeButtonState {
  const btn = doc.getElementById(id);
  if (!btn) return 'missing';
  if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') return 'disabled';
  const command = `${btn.getAttribute('onclick') ?? ''} ${btn.getAttribute('href') ?? ''}`;
  return /__doPostBack|WebForm_DoPostBackWithOptions/.test(command) ? 'enabled' : 'disabled';
}

export const CREATE_DOCUMENT_BUTTON_ID = 's_m_Content_Content_CreateNewDocumentBtn';
export const CREATE_FOLDER_BUTTON_ID = 's_m_Content_Content_CreateNewFolderBtn';

/**
 * What the user may add to the current folder, read from Lectio's own buttons
 * so an empty folder (no grid, no checkbox column) still offers Upload and
 * Ny mappe. Only if Lectio stops rendering the buttons at all (markup change)
 * do we fall back to the grid's checkbox column, the old signal.
 */
export function parseCreatePermissions(
  doc: Document = document,
  hasCheckboxes = parseDocumentGrid(doc).hasCheckboxes,
): { canCreateDocument: boolean; canCreateFolder: boolean } {
  const resolve = (state: NativeButtonState) =>
    state === 'enabled' || (state === 'missing' && hasCheckboxes);
  return {
    canCreateDocument: resolve(nativeButtonState(doc, CREATE_DOCUMENT_BUTTON_ID)),
    canCreateFolder: resolve(nativeButtonState(doc, CREATE_FOLDER_BUTTON_ID)),
  };
}

// ── Search state ────────────────────────────────────────────────────────

export const SEARCH_JUST_THIS_FOLDER_FIELD = 's$m$Content$Content$searchJustThisFolderCb';

export function parseSearchState(doc: Document = document): DocSearchState {
  const input = doc.getElementById('s_m_Content_Content_SearchTb_tb') as HTMLInputElement | null;
  const query = (input?.getAttribute('value') ?? '').trim();
  if (!query) return { query: '', justThisFolder: false };
  const box = doc.getElementById('s_m_Content_Content_searchJustThisFolderCb');
  return { query, justThisFolder: !!box?.hasAttribute('checked') };
}

// ── Full page parser ────────────────────────────────────────────────────

export function parseDokumenterPage(
  doc: Document = document,
): DokumenterPageData {
  const folders = parseFolderTree(doc);
  const { files, hasCheckboxes } = parseDocumentGrid(doc);
  const currentFolder = parseCurrentFolder(doc);
  const selectedFolderId = getSelectedFolderId(doc);
  const moveTargets = parseMoveTargets(doc);
  const { canCreateDocument, canCreateFolder } = parseCreatePermissions(doc, hasCheckboxes);

  return {
    folders,
    files,
    currentFolder,
    selectedFolderId,
    moveTargets,
    hasCheckboxes,
    canCreateDocument,
    canCreateFolder,
    search: parseSearchState(doc),
  };
}

// ── Subfolder finder ────────────────────────────────────────────────────

/**
 * Find the direct children (subfolders) of the currently selected folder.
 */
/** Walk the folder tree and return the node with the given id, if any. */
export function findFolderById(
  folders: DocFolder[],
  id: string,
): DocFolder | null {
  for (const node of folders) {
    if (node.id === id) return node;
    if (node.children.length > 0) {
      const found = findFolderById(node.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function getSubfoldersOfSelected(
  folders: DocFolder[],
  selectedId: string | null,
): DocFolder[] {
  if (!selectedId) return [];

  function find(nodes: DocFolder[]): DocFolder[] | null {
    for (const node of nodes) {
      if (node.id === selectedId) return node.children;
      if (node.children.length > 0) {
        const result = find(node.children);
        if (result) return result;
      }
    }
    return null;
  }

  return find(folders) ?? [];
}

// ── Breadcrumb builder ──────────────────────────────────────────────────

export interface BreadcrumbItem {
  label: string;
  folderId: string;
}

/**
 * Build breadcrumb path by walking the folder tree from root to the
 * selected folder.
 */
export function buildBreadcrumbs(
  folders: DocFolder[],
  selectedId: string | null,
): BreadcrumbItem[] {
  if (!selectedId) return [];

  const path: BreadcrumbItem[] = [];

  function walk(nodes: DocFolder[]): boolean {
    for (const node of nodes) {
      path.push({ label: node.name, folderId: node.id });
      if (node.id === selectedId) return true;
      if (node.children.length > 0 && walk(node.children)) return true;
      path.pop();
    }
    return false;
  }

  walk(folders);
  return path;
}

// ── File extension helpers ──────────────────────────────────────────────

export type FileCategory =
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'pdf'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'code'
  | 'text'
  | 'other';

const EXT_CATEGORY: Record<string, FileCategory> = {
  // Documents
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  // Spreadsheets
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  ods: 'spreadsheet',
  csv: 'spreadsheet',
  // Presentations
  ppt: 'presentation',
  pptx: 'presentation',
  odp: 'presentation',
  // PDF
  pdf: 'pdf',
  // Images
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  // Video
  mp4: 'video',
  avi: 'video',
  mov: 'video',
  mkv: 'video',
  webm: 'video',
  // Audio
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  m4a: 'audio',
  // Archives
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  // Code
  js: 'code',
  ts: 'code',
  py: 'code',
  html: 'code',
  css: 'code',
  json: 'code',
  xml: 'code',
  // Text
  txt: 'text',
  md: 'text',
  log: 'text',
};

export function getFileCategory(extension: string): FileCategory {
  return EXT_CATEGORY[extension] ?? 'other';
}

/** Whether this file type can be previewed in-browser */
export function isPreviewable(extension: string): boolean {
  const cat = getFileCategory(extension);
  return cat === 'image' || cat === 'pdf';
}
