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

  put(snapshot: PageSnapshot): void {
    if (!snapshot.html || snapshot.html.length > SNAPSHOT_MAX_BYTES) return;
    this.remember(snapshot);
    void this.persistent?.put(snapshot).catch(() => {});
  }

  clear(): void {
    this.memory.clear();
    void this.persistent?.clear().catch(() => {});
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

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB store; also purges expired rows when opened. */
export function createIdbSnapshotStore(ttl = SNAPSHOT_TTL_MS): SnapshotStore | null {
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
    if (typeof indexedDB === 'undefined') return;
    indexedDB.deleteDatabase(IDB_NAME);
  } catch { /* ignore */ }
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
