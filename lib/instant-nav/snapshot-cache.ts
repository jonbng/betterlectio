/**
 * Instant navigation — stale-while-revalidate snapshot cache.
 *
 * Stores the *rendered* BetterLectio page (outerHTML of our redesign
 * containers, never native Lectio HTML/ViewState) per student + URL, so a
 * revisit can paint the last-seen data immediately while the fresh page is
 * fetched. Snapshots are shown inert (no handlers, no forms that could post
 * stale ViewState) and are replaced as soon as the real page is rendered.
 *
 * Two layers: an in-memory LRU (this document) and IndexedDB (survives the
 * full reloads that still happen for non-instant pages). Short TTL; every
 * IndexedDB failure degrades silently to memory-only.
 */

import { OFFLINE_OWNER_KEY, OFFLINE_RETENTION_MS, isUsableLastGood, shouldWipeForOwner } from '@/lib/offline-copy/policy';
import type { LessonItem } from '@/lib/notifications/types';
import { isOtherSchoolYearSelected } from '@/lib/school-year';

/**
 * How long a snapshot counts as *fresh* for stale-while-revalidate paints.
 * Rows are kept longer (`OFFLINE_RETENTION_MS`) for the offline "last good
 * copy" (lib/offline-copy), which never presents them as fresh.
 */
export const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
export const SNAPSHOT_MAX_BYTES = 1_500_000;
const MEMORY_MAX_ENTRIES = 8;
const IDB_NAME = 'bl-instant-nav';
const IDB_STORE = 'snapshots';
const IDB_VERSION = 1;

export interface PageSnapshot {
  /** `${studentId}|${routeKey}` */
  id: string;
  studentId: string;
  html: string;
  /** Body classes the page had (e.g. `il-lektier-page-active`). */
  bodyClasses: string[];
  title: string;
  savedAt: number;
  /** `rendered` (default): `html` holds our redesign. `schedule`: parsed week. */
  kind?: 'rendered' | 'schedule';
  schedule?: OfflineScheduleWeek;
}

/** Parsed own-schedule week kept for the offline copy (no HTML). */
export interface OfflineScheduleWeek {
  /** ISO week key, e.g. `2026-W51`. */
  week: string;
  /** YYYY-MM-DD day columns. */
  days: string[];
  lessons: LessonItem[];
}

/** Never persist anything that looks like a login form. */
export function looksLikeLoginMarkup(html: string): boolean {
  return /<input[^>]+type=["']?password/i.test(html)
    || /name="m\$Content\$username"/i.test(html)
    || /<form[^>]+action="[^"]*login(?:_list)?\.aspx/i.test(html);
}

function isStorable(snapshot: PageSnapshot): boolean {
  if (snapshot.kind === 'schedule') {
    const week = snapshot.schedule;
    return Boolean(week && Array.isArray(week.lessons) && Array.isArray(week.days) && week.days.length > 0);
  }
  if (!snapshot.html || snapshot.html.length > SNAPSHOT_MAX_BYTES) return false;
  return !looksLikeLoginMarkup(snapshot.html);
}

export function snapshotId(studentId: string, routeKey: string): string {
  return `${studentId}|${routeKey}`;
}

export function isFresh(snapshot: PageSnapshot, now: number, ttl = SNAPSHOT_TTL_MS): boolean {
  return now - snapshot.savedAt >= 0 && now - snapshot.savedAt <= ttl;
}

export interface SnapshotStore {
  get(id: string): Promise<PageSnapshot | null>;
  put(snapshot: PageSnapshot): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory LRU + optional persistent backing store. */
export class SnapshotCache {
  private memory = new Map<string, PageSnapshot>();

  constructor(
    private readonly persistent: SnapshotStore | null,
    private readonly now: () => number = Date.now,
    private readonly ttl = SNAPSHOT_TTL_MS,
    private readonly retention = OFFLINE_RETENTION_MS,
  ) {}

  /** Synchronous memory lookup (used to paint without awaiting IDB). */
  peek(id: string): PageSnapshot | null {
    const hit = this.memory.get(id);
    if (!hit) return null;
    if (!isFresh(hit, this.now(), this.ttl)) {
      this.memory.delete(id);
      return null;
    }
    return hit;
  }

  async get(id: string): Promise<PageSnapshot | null> {
    const mem = this.peek(id);
    if (mem) return mem;
    if (!this.persistent) return null;
    try {
      const stored = await this.persistent.get(id);
      if (!stored || !isFresh(stored, this.now(), this.ttl)) return null;
      this.remember(stored);
      return stored;
    } catch {
      return null;
    }
  }

  /**
   * Last good copy for the offline view: any stored snapshot younger than
   * the retention window, fresh or not. Callers must label it as old.
   */
  async getLastGood(id: string): Promise<PageSnapshot | null> {
    const now = this.now();
    const mem = this.memory.get(id);
    if (mem && isUsableLastGood(mem.savedAt, now, this.retention)) return mem;
    if (!this.persistent) return null;
    try {
      const stored = await this.persistent.get(id);
      if (!stored || !isUsableLastGood(stored.savedAt, now, this.retention)) return null;
      return stored;
    } catch {
      return null;
    }
  }

  put(snapshot: PageSnapshot): void {
    if (!isStorable(snapshot)) return;
    if (snapshot.kind !== 'schedule') this.remember(snapshot);
    void this.persistent?.put(snapshot).catch(() => {});
  }

  clear(): void {
    this.memory.clear();
    void this.persistent?.clear().catch(() => {});
  }

  /**
   * Copies belong to one student. When another student's (or school's)
   * pages start arriving, everything stored so far is wiped first.
   */
  claimOwner(owner: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocalStorage()): void {
    try {
      const stored = storage?.getItem(OFFLINE_OWNER_KEY) ?? null;
      if (shouldWipeForOwner(stored, owner)) this.clear();
      if (stored !== owner) storage?.setItem(OFFLINE_OWNER_KEY, owner);
    } catch { /* storage blocked: ids are per student anyway */ }
  }

  private remember(snapshot: PageSnapshot): void {
    this.memory.delete(snapshot.id);
    this.memory.set(snapshot.id, snapshot);
    while (this.memory.size > MEMORY_MAX_ENTRIES) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * IndexedDB store; also purges rows older than the offline retention window
 * when opened (fresh-vs-stale is decided by the reader, not by deletion).
 */
export function createIdbSnapshotStore(ttl = OFFLINE_RETENTION_MS): SnapshotStore | null {
  if (typeof indexedDB === 'undefined') return null;
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            const store = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
            store.createIndex('savedAt', 'savedAt');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('idb blocked'));
      }).then((db) => {
        // Let a logout purge (deleteDatabase) proceed instead of blocking.
        db.onversionchange = () => {
          try { db.close(); } catch { /* ignore */ }
          dbPromise = null;
        };
        // Opportunistic purge of expired snapshots (privacy on shared PCs).
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          const range = IDBKeyRange.upperBound(Date.now() - ttl);
          const cursorReq = tx.objectStore(IDB_STORE).index('savedAt').openCursor(range);
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            }
          };
        } catch { /* ignore */ }
        return db;
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  };

  return {
    async get(id) {
      const db = await open();
      const tx = db.transaction(IDB_STORE, 'readonly');
      return (await requestToPromise(tx.objectStore(IDB_STORE).get(id))) ?? null;
    },
    async put(snapshot) {
      const db = await open();
      const tx = db.transaction(IDB_STORE, 'readwrite');
      await requestToPromise(tx.objectStore(IDB_STORE).put(snapshot));
    },
    async clear() {
      const db = await open();
      const tx = db.transaction(IDB_STORE, 'readwrite');
      await requestToPromise(tx.objectStore(IDB_STORE).clear());
    },
  };
}

/** Best-effort wipe of persisted snapshots (logout / login page). */
export function purgePersistedSnapshots(): void {
  try {
    sharedCache?.clear();
    safeLocalStorage()?.removeItem(OFFLINE_OWNER_KEY);
  } catch { /* ignore */ }
  try {
    if (typeof indexedDB === 'undefined') return;
    indexedDB.deleteDatabase(IDB_NAME);
  } catch { /* ignore */ }
}

let sharedCache: SnapshotCache | null = null;

/**
 * One cache per document, shared by instant navigation (SWR paints) and the
 * offline last-good copy, so both read and write the same rows.
 */
export function getSharedSnapshotCache(): SnapshotCache {
  if (!sharedCache) sharedCache = new SnapshotCache(createIdbSnapshotStore());
  return sharedCache;
}

/** Leaving a page whose redesign is still loading: don't snapshot spinners. */
export const SNAPSHOT_LOADING_SELECTOR = '[aria-busy="true"], .il-fravaer-initial-loading, [data-bl-loading]';

/** Ids of our own overlays that must never end up inside a snapshot. */
export const SNAPSHOT_EXCLUDED_IDS = ['bl-instant-snapshot', 'bl-offline-copy'];

/**
 * Build a snapshot of the rendered redesign in `#il-lectio-content`
 * (everything but the native wrapper). Returns null while the page is still
 * loading, when nothing is rendered, or when the markup looks like a login.
 */
export function captureRenderedSnapshot(opts: {
  container: Element;
  wrapper: Element;
  id: string;
  studentId: string;
  bodyClasses: string[];
  title: string;
  now: number;
}): PageSnapshot | null {
  // Another skoleår is selected in the Lectio session: never keep that year's
  // page as the "last good copy" / instant-nav snapshot of this route.
  const doc = opts.container.ownerDocument;
  if (doc && isOtherSchoolYearSelected(doc, new Date(opts.now))) return null;
  const parts = Array.from(opts.container.children).filter(
    (el) => el !== opts.wrapper && !SNAPSHOT_EXCLUDED_IDS.includes(el.id),
  );
  if (parts.length === 0) return null;
  if (parts.some((el) => el.matches(SNAPSHOT_LOADING_SELECTOR) || el.querySelector(SNAPSHOT_LOADING_SELECTOR))) return null;
  const html = parts.map((el) => el.outerHTML).join('');
  if (looksLikeLoginMarkup(html)) return null;
  return {
    id: opts.id,
    studentId: opts.studentId,
    html,
    bodyClasses: opts.bodyClasses.filter((c) => /^il-.+-page-active$/.test(c)),
    title: opts.title,
    savedAt: opts.now,
    kind: 'rendered',
  };
}

/**
 * Turn stored snapshot HTML into an inert DOM fragment. Snapshots come from
 * our own render, but IndexedDB lives on the lectio.dk origin, so treat it
 * as untrusted: drop scripts/embeds/forms, inline handlers and script URLs.
 */
export function buildInertSnapshot(html: string, doc: Document): DocumentFragment {
  const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, 'text/html');
  parsed
    .querySelectorAll('script, iframe, object, embed, form, input, textarea, select, button, link, meta, base, style:not([data-bl-keep])')
    .forEach((el) => {
      // Keep visual buttons/inputs as inert shells: replace with a span.
      if (/^(button|input|textarea|select)$/i.test(el.tagName)) {
        const span = parsed.createElement('span');
        span.className = el.getAttribute('class') || '';
        span.textContent = (el as HTMLInputElement).value || el.textContent || '';
        el.replaceWith(span);
      } else if (el.tagName.toLowerCase() === 'form') {
        el.replaceWith(...Array.from(el.childNodes));
      } else {
        el.remove();
      }
    });
  for (const el of Array.from(parsed.body.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(attr.name);
      else if ((name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action' || name === 'formaction')
        && /^\s*(javascript|data|vbscript):/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      } else if (name === 'id') {
        // Avoid duplicate ids with the real page while both briefly coexist.
        el.setAttribute('data-bl-snapshot-id', attr.value);
        el.removeAttribute('id');
      }
    }
  }
  const fragment = doc.createDocumentFragment();
  for (const node of Array.from(parsed.body.childNodes)) fragment.appendChild(doc.importNode(node, true));
  return fragment;
}
