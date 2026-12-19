import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import { checkDokumenter } from './page-health';
import {
  nativeButtonState,
  parseCreatePermissions,
  parseCurrentFolder,
  parseDokumenterPage,
  parseSearchState,
} from './dokumenter-parser';

function documentFor(html: string, href: string): Document {
  const doc = new DOMParser().parseFromString(
    `<html><body>${html}</body></html>`,
    'text/html',
  ) as unknown as Document;
  Object.defineProperty(doc, 'location', { value: { href }, configurable: true });
  return doc;
}

describe('document folder parsing', () => {
  test('uses Lectio tree selection when postbacks leave folderid out of the URL', () => {
    const doc = documentFor(`
      <div id="s_m_Content_Content_FolderTreeView">
        <div lec-role="treeviewnodecontainer" lec-node-id="S123__">
          <div class="TreeNode-container">
            <a class="TreeNode selectedFolder" lec-command="ltv-selectnode">Egne dokumenter</a>
          </div>
        </div>
      </div>
      <span id="s_m_Content_Content_FolderLabel">Egne dokumenter</span>
    `, 'https://www.lectio.dk/lectio/94/DokumentOversigt.aspx');

    assert.equal(parseCurrentFolder(doc).folderId, 'S123__');
  });

  test('prefers current tree state over a stale folderid query parameter', () => {
    const doc = documentFor(`
      <div id="s_m_Content_Content_FolderTreeView">
        <div lec-role="treeviewnodecontainer" lec-node-id="S456__7">
          <div class="TreeNode-container">
            <a class="TreeNode selectedFolder" lec-command="ltv-selectnode">Ny mappe</a>
          </div>
        </div>
      </div>
    `, 'https://www.lectio.dk/lectio/94/DokumentOversigt.aspx?folderid=S123__');

    assert.equal(parseCurrentFolder(doc).folderId, 'S456__7');
  });

  test('retains folderid URL support when no tree selection is rendered', () => {
    const doc = documentFor(
      '',
      'https://www.lectio.dk/lectio/94/DokumentOversigt.aspx?folderid=S789__',
    );

    assert.equal(parseCurrentFolder(doc).folderId, 'S789__');
  });
});

// ── Create permissions (Upload / Ny mappe) ──────────────────────────────
//
// Anonymized excerpts of live DokumentOversigt.aspx pages (12 Dec 2026):
// the search row, the folder toolbar and the document grid, with folder ids
// and folder names replaced. Both live pages were EMPTY folders, which have
// no grid header and so no checkbox column — the case that used to hide
// Upload and Ny mappe.

const OVERSIGT = 'https://www.lectio.dk/lectio/94/DokumentOversigt.aspx';

function searchRow(opts: { query?: string; checked?: boolean } = {}): string {
  const value = opts.query ? ` value="${opts.query}"` : '';
  const checked = opts.checked === false ? '' : ' checked="checked"';
  return `
    <div id="s_m_Content_Content_searchInputDiv" class="noWrap">
      <input id="s_m_Content_Content_searchJustThisFolderCb" type="checkbox" name="s$m$Content$Content$searchJustThisFolderCb"${checked} /><label for="s_m_Content_Content_searchJustThisFolderCb">Søg kun i aktuel mappe</label>&nbsp;
      <span class="nowrap"><input name="s$m$Content$Content$SearchTb$tb" type="text" autocomplete="off" id="s_m_Content_Content_SearchTb_tb"${value} /></span>
      <div class='buttonoutlined lf-excel-exclude'><a href="#" data-role="button" tabindex='0' onclick="__doPostBack('s$m$Content$Content$SearchBtn',''); return false;" id="s_m_Content_Content_SearchBtn"><span class="ls-fonticon">search</span>Søg</a></div>
    </div>`;
}

const ENABLED_TOOLBAR = `
  <div class="ls-std-rowblock ls-std-toolbar-filled ls-hidden-smallscreen"><div class="noWrap">
    <div class='buttontext'><a href="#" data-role="button" title="Opret ny fil i denne mappe." tabindex='0' onclick="__doPostBack('s$m$Content$Content$CreateNewDocumentBtn',''); return false;" id="s_m_Content_Content_CreateNewDocumentBtn"><span class="ls-fonticon">upload</span>Ny fil</a></div>
    <div class='buttontext'><a href="#" data-role="button" title="Opret undermappe til denne mappe." tabindex='0' onclick="__doPostBack('s$m$Content$Content$CreateNewFolderBtn',''); return false;" id="s_m_Content_Content_CreateNewFolderBtn"><span class="ls-fonticon">folder</span>Ny mappe</a></div>
    <div class='buttontext' title="Rediger denne mappe"><a href="#" data-role="button" disabled='disabled' tabindex='0' onclick='return false;' id="s_m_Content_Content_EditFolderBtn"><span class="ls-fonticon ls-fonticon-fill">edit</span>Rediger mappe</a></div>
  </div></div>`;

// Read-only virtual folder ("Nyeste dokumenter"): Lectio keeps the buttons but disables them.
const DISABLED_TOOLBAR = `
  <div class="ls-std-rowblock ls-std-toolbar-filled ls-hidden-smallscreen"><div class="noWrap">
    <div class='buttontext'><a href="#" data-role="button" title="Opret ny fil i denne mappe." disabled='disabled' tabindex='0' onclick='return false;' id="s_m_Content_Content_CreateNewDocumentBtn"><span class="ls-fonticon">upload</span>Ny fil</a></div>
    <div class='buttontext'><a href="#" data-role="button" title="Opret undermappe til denne mappe." disabled='disabled' tabindex='0' onclick='return false;' id="s_m_Content_Content_CreateNewFolderBtn"><span class="ls-fonticon">folder</span>Ny mappe</a></div>
  </div></div>`;

const EMPTY_GRID = `
  <div class="ls-table-wrapper">
    <table class="ls-table-layout5 lf-grid" id="s_m_Content_Content_DocumentGridView">
      <tr><td colspan="9"><div class="noRecord">Ingen tilgængelige dokumenter i mappen.</div></td></tr>
    </table>
  </div>`;

const GRID_WITH_CHECKBOX_COLUMN = `
  <table class="ls-table-layout5 lf-grid" id="s_m_Content_Content_DocumentGridView">
    <tr>
      <th class="OnlyDesktop" scope="col"><span class="tooltip" title="Markér / afmarkér alle"><input id="s_m_Content_Content_DocumentGridView_ctl01_ctl01" type="checkbox" name="s$m$Content$Content$DocumentGridView$ctl01$ctl01" /></span></th>
      <th class="noWrap OnlyDesktop" scope="col"><a class="tooltiphead" href="javascript:__doPostBack('s$m$Content$Content$DocumentGridView','Sort$Name')">Filnavn</a></th>
    </tr>
    <tr>
      <td class="OnlyDesktop"><input type="checkbox" name="s$m$Content$Content$DocumentGridView$ctl02$ctl01" /></td>
      <td class="OnlyDesktop"><a href="/lectio/94/dokumenthent.aspx?documentid=1001">Noter.pdf</a></td>
    </tr>
  </table>`;

function folderPage(opts: {
  nodeId: string;
  label: string;
  toolbar: string;
  grid: string;
  search?: string;
}): Document {
  return documentFor(`
    <form id="aspnetForm">
      <div id="s_m_Content_Content_FolderTreeView">
        <div lec-role="treeviewnodecontainer" lec-node-id="${opts.nodeId}">
          <div class="TreeNode-container">
            <img class="TreeNode-icon" src="/lectio/img/mydocfolder.gif" />
            <a class="TreeNode selectedFolder" lec-command="ltv-selectnode"><span class="TreeNode-title">${opts.label}</span></a>
          </div>
        </div>
      </div>
      ${opts.search ?? searchRow()}
      ${opts.toolbar}
      <h1><span><span id="s_m_Content_Content_FolderLabel" class="documentFolderContentTitle">${opts.label}</span></span></h1>
      <div id="printfoldercontent">${opts.grid}</div>
    </form>
  `, OVERSIGT);
}

describe('document create permissions', () => {
  test('an empty "Egne dokumenter" offers Upload and Ny mappe although the grid has no checkbox column', () => {
    const doc = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID });
    const page = parseDokumenterPage(doc);
    assert.equal(page.files.length, 0);
    assert.equal(page.hasCheckboxes, false);
    assert.equal(page.canCreateDocument, true);
    assert.equal(page.canCreateFolder, true);
  });

  test('an empty subfolder of a hold folder offers Upload and Ny mappe', () => {
    const doc = folderPage({ nodeId: 'H2000_FH3000_', label: 'Noter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID });
    assert.deepEqual(parseCreatePermissions(doc), { canCreateDocument: true, canCreateFolder: true });
  });

  test('a read-only folder with disabled native buttons offers neither, even with files', () => {
    const empty = folderPage({ nodeId: 'S1000__1', label: 'Nyeste dokumenter', toolbar: DISABLED_TOOLBAR, grid: EMPTY_GRID });
    assert.deepEqual(parseCreatePermissions(empty), { canCreateDocument: false, canCreateFolder: false });

    const withFiles = folderPage({ nodeId: 'S1000__1', label: 'Nyeste dokumenter', toolbar: DISABLED_TOOLBAR, grid: GRID_WITH_CHECKBOX_COLUMN });
    assert.deepEqual(parseCreatePermissions(withFiles), { canCreateDocument: false, canCreateFolder: false });
  });

  test('a folder with files and enabled buttons still offers both', () => {
    const doc = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: GRID_WITH_CHECKBOX_COLUMN });
    const page = parseDokumenterPage(doc);
    assert.equal(page.files.length, 1);
    assert.equal(page.canCreateDocument, true);
    assert.equal(page.canCreateFolder, true);
  });

  test('falls back to the checkbox column only when Lectio renders no create buttons at all', () => {
    const editable = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: '', grid: GRID_WITH_CHECKBOX_COLUMN });
    assert.deepEqual(parseCreatePermissions(editable), { canCreateDocument: true, canCreateFolder: true });

    const unknown = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: '', grid: EMPTY_GRID });
    assert.deepEqual(parseCreatePermissions(unknown), { canCreateDocument: false, canCreateFolder: false });
  });

  test('a button without a postback command counts as disabled', () => {
    const doc = documentFor(
      `<a href="#" onclick="return false;" id="s_m_Content_Content_CreateNewFolderBtn">Ny mappe</a>`,
      OVERSIGT,
    );
    assert.equal(nativeButtonState(doc, 's_m_Content_Content_CreateNewFolderBtn'), 'disabled');
    assert.equal(nativeButtonState(doc, 's_m_Content_Content_CreateNewDocumentBtn'), 'missing');
  });

  test('an empty folder passes the page-health contract', () => {
    const doc = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID });
    assert.equal(checkDokumenter(doc, parseDokumenterPage(doc)).ok, true);
  });
});

describe('document search state', () => {
  test('a fresh page defaults to all folders although Lectio renders its box ticked', () => {
    const doc = folderPage({ nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID });
    assert.deepEqual(parseSearchState(doc), { query: '', justThisFolder: false });
  });

  test('a search result page keeps the scope the search was sent with', () => {
    const scoped = folderPage({
      nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID,
      search: searchRow({ query: 'noter', checked: true }),
    });
    assert.deepEqual(parseSearchState(scoped), { query: 'noter', justThisFolder: true });

    const everywhere = folderPage({
      nodeId: 'S1000__', label: 'Egne dokumenter', toolbar: ENABLED_TOOLBAR, grid: EMPTY_GRID,
      search: searchRow({ query: 'noter', checked: false }),
    });
    assert.deepEqual(parseSearchState(everywhere), { query: 'noter', justThisFolder: false });
  });
});

// ── Live private fixtures (never committed; skipped when absent) ────────

const PRIVATE_DIR = process.env.BL_PRIVATE_FIXTURES
  ?? fileURLToPath(new URL('../../plan/fixtures-private/live-2026-12-12/', import.meta.url));

for (const name of ['DokumentOversigt.html', 'DokumentOversigt-holdfolder.html']) {
  const file = path.join(PRIVATE_DIR, name);
  test(`live ${name}: empty folder offers Upload and Ny mappe`, { skip: !existsSync(file) }, () => {
    const doc = new DOMParser().parseFromString(readFileSync(file, 'utf8'), 'text/html') as unknown as Document;
    Object.defineProperty(doc, 'location', { value: { href: OVERSIGT }, configurable: true });
    const page = parseDokumenterPage(doc);
    assert.equal(page.files.length, 0);
    assert.equal(page.hasCheckboxes, false, 'no grid header in an empty folder');
    assert.equal(page.canCreateDocument, true);
    assert.equal(page.canCreateFolder, true);
    assert.ok(page.folders.length > 0);
    assert.ok(page.currentFolder.folderId, 'upload needs the current folder id');
    assert.deepEqual(page.search, { query: '', justThisFolder: false });
    assert.equal(checkDokumenter(doc, page).ok, true);
  });
}
