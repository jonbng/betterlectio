import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMParser } from 'linkedom';
import { BeskederSession, type SessionDeps } from './beskeder-session';
import { carryPatches, carrySelection, pickListDocForWrite, selectionFields, type RowPatch } from './beskeder-list-state';
import { listHtml, threadHtml } from './beskeder-test-pages';
import { threadCheckboxNames } from './beskeder-views';
import type { BeskedThread } from './beskeder-parser';
import type { FormEntries } from './beskeder-form';

const O = 'https://www.lectio.dk';
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html') as unknown as Document;
const SEARCH_BTN = 's$m$Content$Content$SPSearchBtn';
const SEARCH_FIELD = 's$m$Content$Content$SPSearchText$tb';
const box = (n: number) => `s$m$Content$Content$threadGV$ctl00$ctl0${n}$threadCB`;

type Row = { id: string; subject: string; unread?: boolean };

/** A mock Ulæste folder whose rows the test changes, like Lectio's server state. */
function harness(initial: Row[]) {
  let rows = initial;
  let searchRows: Row[] = [];
  const gets: string[] = [];
  const posts: Array<{ fields: Record<string, string> }> = [];
  const deps: SessionDeps = {
    async get(url) {
      gets.push(url.replace(O, ''));
      return { status: 200, url, html: listHtml({ folder: '-70', threads: rows }) };
    },
    async post(_action, fields: FormEntries) {
      const map = Object.fromEntries(fields);
      posts.push({ fields: map });
      if (map.__EVENTTARGET === SEARCH_BTN) return parse(listHtml({ folder: '-70', threads: searchRows }));
      if (map.__EVENTTARGET === '__Page' && map.__EVENTARGUMENT.startsWith('$LB2$')) {
        // Opening a thread marks it read: it leaves Ulæste on the next GET.
        const id = map.__EVENTARGUMENT.split('_').pop();
        rows = rows.filter((r) => r.id !== id);
        return parse(threadHtml());
      }
      return parse(listHtml({ folder: '-70', threads: rows }));
    },
    parse,
    now: () => 1_000_000,
    deadlineMs: 0,
  };
  return {
    session: new BeskederSession('94', O, deps),
    gets,
    posts,
    setSearchRows: (r: Row[]) => { searchRows = r; },
  };
}

const U3: Row[] = [
  { id: '1001', subject: 'A', unread: true },
  { id: '1002', subject: 'B', unread: true },
  { id: '1003', subject: 'C', unread: true },
];

describe('selectionFields', () => {
  test('maps ids to the checkbox names of the posted doc', () => {
    const doc = parse(listHtml({ threads: U3 }));
    expect(selectionFields(doc, ['1002', '1003'])).toEqual({ [box(5)]: 'on', [box(6)]: 'on' });
    expect(selectionFields(doc, [])).toEqual({});
  });

  test('null when a selected thread has no row on the posted doc', () => {
    const doc = parse(listHtml({ threads: U3.slice(1) }));
    expect(selectionFields(doc, ['1001', '1002'])).toBeNull();
  });

  test('real Ulæste page: names are row-positional (ctl02, ctl03, …)', () => {
    const html = readFileSync(join(import.meta.dir, '..', 'test-corpus', 'fixtures', 'beskeder-list', '24.031-real-ulaeste.html'), 'utf8');
    const doc = parse(html);
    const names = Array.from(threadCheckboxNames(doc).entries());
    expect(names.length).toBeGreaterThan(2);
    expect(names[0][1]).toBe('s$m$Content$Content$threadGV$ctl02$threadCB');
    expect(names[1][1]).toBe('s$m$Content$Content$threadGV$ctl03$threadCB');
    expect(selectionFields(doc, [names[1][0]])).toEqual({ [names[1][1]]: 'on' });
    expect(selectionFields(doc, ['999999999'])).toBeNull();
  });
});

describe('bulk action on a consumed list doc', () => {
  test('the selection is mapped on the fresh doc that is posted, not the doc on screen', async () => {
    const h = harness(U3);
    const shown = await h.session.getList('-70');
    // Open the top unread thread from the list (read-only open postback).
    await h.session.getThread('1001', { fromList: shown });
    expect(shown.consumed).toBe(true);
    // Back on the list, the student ticks B and C (ctl05, ctl06 on screen).
    const onScreen = selectionFields(shown.doc, ['1002', '1003']);
    expect(onScreen).toEqual({ [box(5)]: 'on', [box(6)]: 'on' });

    const base = await pickListDocForWrite(h.session, { folderDoc: shown, search: null, folderId: '-70' });
    expect(base.fresh).toBe(true);
    expect(base.fromSearch).toBe(false);
    expect(h.gets).toHaveLength(2); // the fresh GET
    const fields = selectionFields(base.doc.doc, ['1002', '1003']);
    // Every row moved up one: B and C are ctl04 and ctl05 on the posted doc.
    expect(fields).toEqual({ [box(4)]: 'on', [box(5)]: 'on' });
    await h.session.act(base.doc, 's$m$Content$Content$MarkChkDD', '', { ...fields, 's$m$Content$Content$MarkChkDD': 'delete' });
    const posted = h.posts[h.posts.length - 1].fields;
    expect(posted[box(4)]).toBe('on');
    expect(posted[box(5)]).toBe('on');
    expect(posted[box(6)]).toBeUndefined();
  });

  test('a ticked thread that left the folder aborts the action: nothing is posted', async () => {
    const h = harness(U3);
    const shown = await h.session.getList('-70');
    await h.session.getThread('1001', { fromList: shown });
    const postsBefore = h.posts.length;
    const base = await pickListDocForWrite(h.session, { folderDoc: shown, search: null, folderId: '-70' });
    expect(selectionFields(base.doc.doc, ['1001', '1002'])).toBeNull();
    expect(h.posts.length).toBe(postsBefore);
  });

  test('an unused doc is posted as it is, without a GET', async () => {
    const h = harness(U3);
    const shown = await h.session.getList('-70');
    const base = await pickListDocForWrite(h.session, { folderDoc: shown, search: null, folderId: '-70' });
    expect(base).toEqual({ doc: shown, fromSearch: false, fresh: false });
    expect(h.gets).toHaveLength(1);
  });
});

describe('bulk action on a consumed search result', () => {
  test('the search is run again and the selection is mapped on its rows, never the folder rows', async () => {
    const results: Row[] = [{ id: '2001', subject: 'Tur' }, { id: '2002', subject: 'Tur 2' }, { id: '2003', subject: 'Tur 3' }];
    const h = harness(U3);
    h.setSearchRows(results);
    const folder = await h.session.getList('-70');
    const searchDoc = await h.session.act(folder, SEARCH_BTN, '', { [SEARCH_FIELD]: 'tur' }, { remember: false });
    // The search result never replaces the folder's cached list.
    expect(h.session.peekList('-70')).toBe(folder);
    await h.session.getThread('2001', { fromList: searchDoc });
    expect(searchDoc.consumed).toBe(true);

    const base = await pickListDocForWrite(h.session, { folderDoc: folder, search: { query: 'tur', doc: searchDoc }, folderId: '-70' });
    expect(base.fromSearch).toBe(true);
    expect(base.fresh).toBe(true);
    const research = h.posts[h.posts.length - 1].fields;
    expect(research.__EVENTTARGET).toBe(SEARCH_BTN);
    expect(research[SEARCH_FIELD]).toBe('tur');
    expect(h.session.peekList('-70')?.doc.querySelector('table')?.textContent).not.toContain('Tur');

    expect(selectionFields(base.doc.doc, ['2002', '2003'])).toEqual({ [box(5)]: 'on', [box(6)]: 'on' });
    // Search rows never map onto the folder's rows.
    const plainFolder = await h.session.getList('-70', { force: true });
    expect(selectionFields(plainFolder.doc, ['2002', '2003'])).toBeNull();
  });

  test('an unused search result is posted as it is', async () => {
    const h = harness(U3);
    h.setSearchRows([{ id: '2001', subject: 'Tur' }]);
    const folder = await h.session.getList('-70');
    const searchDoc = await h.session.act(folder, SEARCH_BTN, '', { [SEARCH_FIELD]: 'tur' }, { remember: false });
    const postsBefore = h.posts.length;
    const base = await pickListDocForWrite(h.session, { folderDoc: folder, search: { query: 'tur', doc: searchDoc }, folderId: '-70' });
    expect(base).toEqual({ doc: searchDoc, fromSearch: true, fresh: false });
    expect(h.posts.length).toBe(postsBefore);
  });
});

function row(id: string, extra: Partial<BeskedThread> = {}): BeskedThread {
  return { threadId: id, isFlagged: false, isRead: true, isUnread: false, ...extra } as BeskedThread;
}

describe('carrySelection', () => {
  test('a poll of the same folder keeps the ticked threads that are still there', () => {
    const selected = new Set(['1', '2', '3']);
    const next = carrySelection(selected, true, [row('1'), row('3'), row('4')]);
    expect(Array.from(next).sort()).toEqual(['1', '3']);
  });

  test('unchanged selection keeps its identity (no re-render)', () => {
    const selected = new Set(['1']);
    expect(carrySelection(selected, true, [row('1'), row('2')])).toBe(selected);
  });

  test('another folder or search starts over', () => {
    expect(carrySelection(new Set(['1']), false, [row('1')]).size).toBe(0);
  });
});

describe('carryPatches', () => {
  const patches = (entries: Array<[string, RowPatch]>) => new Map(entries);

  test('no action in flight: the server doc wins', () => {
    const p = patches([['1', { isFlagged: true }]]);
    expect(carryPatches(p, true, [row('1')], false).size).toBe(0);
  });

  test('while an action is in flight, a patch the server has not caught up with stays', () => {
    const p = patches([['1', { isFlagged: true }], ['2', { isRead: true, isUnread: false }], ['3', { removed: true }], ['4', { removed: true }]]);
    const next = carryPatches(p, true, [row('1'), row('2'), row('3')], true);
    expect(Array.from(next.keys()).sort()).toEqual(['1', '3']);
  });

  test('another folder or search drops every patch', () => {
    expect(carryPatches(patches([['1', { isFlagged: true }]]), false, [row('1')], true).size).toBe(0);
  });
});
