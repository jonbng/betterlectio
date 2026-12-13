// A compact, persistent copy of Lectio's FindSkema (AvanceretSkema) dropdown:
// people, holds, rooms, classes. Written whenever a page already fetched the
// dropdown (FindSkema, Beskeder name lookups), read by the command palette,
// which never fetches anything itself. Same data the name→id cache already
// keeps in this origin's localStorage, plus the display names and types.

const PREFIX = 'bl-findskema-index-v1';
/** Rewrite at most this often when the item count is unchanged. */
const REWRITE_AFTER_MS = 12 * 60 * 60 * 1000;
/** Ignore an index this old (people change schools, holds end). */
export const INDEX_MAX_AGE_MS = 120 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 12_000;

export type IndexItem = [name: string, id: string];

interface IndexShape {
  v: 1;
  savedAt: number;
  items: IndexItem[];
}

function key(schoolId: string): string {
  return `${PREFIX}:${schoolId}`;
}

function read(schoolId: string): IndexShape | null {
  try {
    const raw = localStorage.getItem(key(schoolId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as IndexShape;
    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.items) || typeof parsed.savedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Store the dropdown items (`[name, id, ...]`) we just received. */
export function saveFindSkemaIndex(schoolId: string, dropdownItems: ReadonlyArray<ReadonlyArray<unknown>>, now = Date.now()): void {
  const items: IndexItem[] = [];
  for (const item of dropdownItems) {
    const name = item[0];
    const id = item[1];
    if (typeof name !== 'string' || typeof id !== 'string' || !name.trim() || !id || id.startsWith('URL:')) continue;
    items.push([name.trim(), id]);
    if (items.length >= MAX_ITEMS) break;
  }
  if (items.length === 0) return;
  const existing = read(schoolId);
  if (existing && existing.items.length === items.length && now - existing.savedAt < REWRITE_AFTER_MS) return;
  try {
    localStorage.setItem(key(schoolId), JSON.stringify({ v: 1, savedAt: now, items } satisfies IndexShape));
  } catch { /* quota: the palette simply shows fewer people */ }
}

export function readFindSkemaIndex(schoolId: string, now = Date.now()): IndexItem[] {
  const index = read(schoolId);
  if (!index || now - index.savedAt > INDEX_MAX_AGE_MS) return [];
  return index.items;
}
