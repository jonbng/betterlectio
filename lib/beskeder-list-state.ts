// ── Beskeder list: selection and optimistic rows across list docs ───────
//
// Lectio's row checkboxes are named by position (…$threadGV$ctl02$threadCB,
// ctl03, …), so a name is only valid on the exact doc it was read from. The
// selection is therefore kept as thread ids and turned into checkbox names
// on the doc that is actually posted, right before the postback.

import type { BeskedThread } from './beskeder-parser';
import type { LoadedDoc } from './beskeder-session';
import { readListControls, threadCheckboxNames } from './beskeder-views';

export type RowPatch = Partial<BeskedThread> & { removed?: boolean };

/**
 * The checkbox fields that select `ids` on `doc` (the doc being posted).
 * Null when any id has no row there: the list moved on, so post nothing.
 */
export function selectionFields(doc: Document, ids: Iterable<string>): Record<string, string> | null {
  const names = threadCheckboxNames(doc);
  const out: Record<string, string> = {};
  for (const id of ids) {
    const name = names.get(id);
    if (!name) return null;
    out[name] = 'on';
  }
  return out;
}

/**
 * The selection after a new doc of the list arrived (poll, action answer,
 * refetch). Same folder or search: keep the threads that are still there.
 * Another folder or search: start over.
 */
export function carrySelection(selected: Set<string>, sameList: boolean, rows: readonly Pick<BeskedThread, 'threadId'>[]): Set<string> {
  if (!selected.size) return selected;
  if (!sameList) return new Set();
  const present = new Set(rows.map((r) => r.threadId));
  const next = new Set(Array.from(selected).filter((id) => present.has(id)));
  return next.size === selected.size ? selected : next;
}

function caughtUp(patch: RowPatch, row: BeskedThread | undefined): boolean {
  if (patch.removed) return !row;
  if (!row) return true; // nothing left to patch
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'removed') continue;
    if ((row as unknown as Record<string, unknown>)[key] !== value) return false;
  }
  return true;
}

/**
 * Optimistic row patches after a new doc of the list arrived. A patch the
 * server already agrees with is dropped. One it does not agree with yet is
 * kept only while a list action is still in flight (its answer decides);
 * otherwise the server's doc wins.
 */
export function carryPatches(
  patches: Map<string, RowPatch>,
  sameList: boolean,
  rows: readonly BeskedThread[],
  actionInFlight: boolean,
): Map<string, RowPatch> {
  if (!patches.size) return patches;
  if (!sameList || !actionInFlight) return new Map();
  const byId = new Map(rows.map((r) => [r.threadId, r]));
  const next = new Map<string, RowPatch>();
  for (const [id, patch] of patches) {
    if (!caughtUp(patch, byId.get(id))) next.set(id, patch);
  }
  return next.size === patches.size ? patches : next;
}

// ── Which list doc a write posts against ───────────────────────────────

export interface ListWriteBase {
  doc: LoadedDoc;
  /** The doc is a search result (Lectio's SPSearchBtn answer). */
  fromSearch: boolean;
  /** The doc on screen was used up and this one was just fetched: show it. */
  fresh: boolean;
}

export interface ListWriteSource {
  getList(folderId: string, opts: { force?: boolean }): Promise<LoadedDoc>;
  act(loaded: LoadedDoc, target: string, arg?: string, fields?: Record<string, string | null>, opts?: { remember?: boolean }): Promise<LoadedDoc>;
}

/**
 * The doc a list action posts from: the one on screen, or, when a thread was
 * opened from it (`consumed`), a fresh GET of the folder. A used-up search
 * result is searched again on that fresh folder doc (the same query), so the
 * write runs on the rows the student is looking at, never on the folder's.
 */
export async function pickListDocForWrite(
  source: ListWriteSource,
  opts: { folderDoc: LoadedDoc | null; search: { query: string; doc: LoadedDoc } | null; folderId: string },
): Promise<ListWriteBase> {
  const { folderDoc, search, folderId } = opts;
  if (search) {
    if (!search.doc.consumed) return { doc: search.doc, fromSearch: true, fresh: false };
    const folder = await source.getList(folderId, { force: true });
    const controls = readListControls(folder.doc);
    if (!controls.search) throw new Error('no search control');
    const answer = await source.act(folder, controls.search.target, '', { [controls.search.field]: search.query }, { remember: false });
    if (answer.kind !== 'list') throw new Error('not a list');
    return { doc: answer, fromSearch: true, fresh: true };
  }
  if (folderDoc && !folderDoc.consumed) return { doc: folderDoc, fromSearch: false, fresh: false };
  const fresh = await source.getList(folderId, { force: true });
  return { doc: fresh, fromSearch: false, fresh: true };
}
