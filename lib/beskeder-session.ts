// ── Beskeder data layer (spec 4.2) ──────────────────────────────────────
//
// Every Beskeder state is a Lectio document:
//   getList(folder)   GET ?mappeid=…            cached per folder (stale-while-revalidate)
//   getThread(id)     the read-only open postback on the list doc it was
//                     clicked in, else GET ?type=visbesked&id=…
//   openCompose(ids)  ALWAYS a fresh GET ?type=nybesked[&sendids=]
//   act(doc, …)       one postback against that flow's latest doc; Lectio's
//                     answer replaces it
// Reads and writes go through the serialized Lectio queue (`lectioFetch` /
// `postFormViaHiddenIframe`). Nothing here posts on its own: every postback is
// the direct result of a user action.

import { lectioFetch, isLoginHtml, isLoginUrl, type LectioLane } from './lectio-fetch';
import { postFormViaHiddenIframe } from './iframe-post';
import { isWriteOutcomeUnknown } from './write-verify';
import {
  buildPostFields,
  docKind,
  isLoginDoc,
  resolveFormAction,
  type BeskederDocKind,
  type FormEntries,
} from './beskeder-form';
import { routeUrl, NEWEST_FOLDER_ID } from './beskeder-route';

export interface LoadedDoc {
  url: string;
  doc: Document;
  fetchedAt: number;
  kind: BeskederDocKind;
  /**
   * A navigation postback (open thread) was already made from this list doc;
   * its server state may have moved on, so the next write re-reads first.
   */
  consumed?: boolean;
}

/** Lectio answered with its login page. */
export class BeskederSessionLostError extends Error {
  constructor() {
    super('Lectio session lost');
    this.name = 'BeskederSessionLostError';
  }
}

/** Lectio could not be read (HTTP error, network). Reads only. */
export class BeskederReadError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'BeskederReadError';
  }
}

/** The UI stopped waiting after 45 s. For a write the outcome is unknown. */
export class BeskederDeadlineError extends Error {
  constructor() {
    super('Lectio did not answer within 45 s');
    this.name = 'BeskederDeadlineError';
  }
}

/** No control stays disabled longer than this (spec 7.4). */
export const UI_DEADLINE_MS = 45_000;
/** A cached folder is shown as-is up to this age, then refreshed in the background. */
export const LIST_FRESH_MS = 45_000;
/** Cached threads are reused for this long (poll keeps them current). */
export const THREAD_FRESH_MS = 5 * 60_000;
/** The read-only open postback is only made from a list doc this young. */
const LIST_POSTBACK_MAX_AGE_MS = 5 * 60_000;

export interface SessionDeps {
  /** GET a Lectio page through the queue. Resolves with the final URL and HTML. */
  get(url: string, lane: LectioLane): Promise<{ status: number; url: string; html: string }>;
  /** One postback through the queue (hidden iframe). Resolves with Lectio's answer. */
  post(action: string, fields: FormEntries): Promise<Document>;
  parse(html: string): Document;
  now(): number;
  /** Never stop waiting (tests). */
  deadlineMs?: number;
}

export function defaultSessionDeps(): SessionDeps {
  return {
    async get(url, lane) {
      // The session keeps its own per-folder cache; the queue's short
      // background cache would hand a poll a list from before a postback.
      const resp = await lectioFetch(url, { credentials: 'include', lane, cache: 'no-store', cacheTtlMs: 0 });
      const html = await resp.text();
      return { status: resp.status, url: resp.url || url, html };
    },
    post: (action, fields) => postFormViaHiddenIframe(action, fields),
    parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
    now: () => Date.now(),
  };
}

function withDeadline<T>(promise: Promise<T>, ms: number | undefined): Promise<T> {
  if (!ms || !Number.isFinite(ms)) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BeskederDeadlineError()), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** True for errors after which a write may or may not have reached Lectio. */
export function isOutcomeUnknownError(err: unknown): boolean {
  return err instanceof BeskederDeadlineError || isWriteOutcomeUnknown(err);
}

type Listener = () => void;

export class BeskederSession {
  private lists = new Map<string, LoadedDoc>();
  private threads = new Map<string, LoadedDoc>();
  private inflightLists = new Map<string, Promise<LoadedDoc>>();
  private listeners = new Set<Listener>();
  private readonly deadline: number | undefined;

  constructor(
    readonly schoolId: string,
    readonly origin: string,
    private readonly deps: SessionDeps = defaultSessionDeps(),
  ) {
    this.deadline = deps.deadlineMs === undefined ? UI_DEADLINE_MS : deps.deadlineMs;
  }

  /** Called whenever a cached doc changed (background revalidation). */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch { /* a listener never breaks the session */ }
    }
  }

  url(route: Parameters<typeof routeUrl>[2]): string {
    return routeUrl(this.origin, this.schoolId, route);
  }

  private load(doc: Document, url: string): LoadedDoc {
    return { url, doc, fetchedAt: this.deps.now(), kind: docKind(doc) };
  }

  /** Seed the cache with the page the content script landed on. */
  adopt(doc: Document, url: string): LoadedDoc {
    const loaded = this.load(doc, url);
    this.remember(loaded);
    return loaded;
  }

  private remember(loaded: LoadedDoc, folderHint?: string | null): void {
    if (loaded.kind === 'list') {
      const key = folderHint ?? selectedFolderOf(loaded) ?? NEWEST_FOLDER_ID;
      this.lists.set(key, loaded);
    } else if (loaded.kind === 'thread') {
      const id = threadIdOfUrl(loaded.url);
      if (id) this.threads.set(id, loaded);
    }
  }

  async fetchDoc(url: string, lane: LectioLane = 'user'): Promise<LoadedDoc> {
    const res = await withDeadline(this.deps.get(url, lane), this.deadline);
    if (isLoginUrl(res.url) || isLoginHtml(res.html)) throw new BeskederSessionLostError();
    if (res.status < 200 || res.status >= 400) throw new BeskederReadError(`HTTP ${res.status}`, res.status);
    const doc = this.deps.parse(res.html);
    if (isLoginDoc(doc)) throw new BeskederSessionLostError();
    return this.load(doc, url);
  }

  peekList(folderId: string): LoadedDoc | null {
    return this.lists.get(folderId) ?? null;
  }

  /** Any cached list (most recent first), for a list pane next to a thread. */
  anyList(): LoadedDoc | null {
    let best: LoadedDoc | null = null;
    for (const doc of this.lists.values()) if (!best || doc.fetchedAt > best.fetchedAt) best = doc;
    return best;
  }

  peekThread(threadId: string): LoadedDoc | null {
    return this.threads.get(threadId) ?? null;
  }

  /**
   * The folder's list. A cached copy younger than 45 s is returned as-is;
   * an older one is returned immediately and refreshed in the background
   * (subscribers are told when it lands). `force` always fetches.
   */
  async getList(folderId: string, opts: { force?: boolean; lane?: LectioLane } = {}): Promise<LoadedDoc> {
    const cached = this.lists.get(folderId);
    const now = this.deps.now();
    if (cached && !opts.force) {
      if (now - cached.fetchedAt > LIST_FRESH_MS) void this.revalidateList(folderId);
      return cached;
    }
    return this.fetchList(folderId, opts.lane ?? 'user');
  }

  private fetchList(folderId: string, lane: LectioLane): Promise<LoadedDoc> {
    const inflight = this.inflightLists.get(folderId);
    if (inflight) return inflight;
    const promise = this.fetchDoc(this.url({ view: 'list', folderId }), lane)
      .then((loaded) => {
        if (loaded.kind !== 'list') throw new BeskederReadError('Not a message list');
        this.lists.set(folderId, loaded);
        return loaded;
      })
      .finally(() => this.inflightLists.delete(folderId));
    this.inflightLists.set(folderId, promise);
    return promise;
  }

  private async revalidateList(folderId: string): Promise<void> {
    try {
      await this.fetchList(folderId, 'page');
      this.emit();
    } catch {
      // The stale copy stays; the next visit tries again.
    }
  }

  /**
   * A thread. From a list row (and a fresh, unused list doc) this is Lectio's
   * own read-only open postback, which marks the thread read like a click in
   * Lectio. Otherwise a GET of the thread URL.
   */
  async getThread(threadId: string, opts: { fromList?: LoadedDoc | null; force?: boolean; lane?: LectioLane } = {}): Promise<LoadedDoc> {
    const cached = this.threads.get(threadId);
    if (cached && !opts.force && this.deps.now() - cached.fetchedAt < THREAD_FRESH_MS) return cached;
    const list = opts.fromList;
    const canPost = !!list && list.kind === 'list' && !list.consumed
      && this.deps.now() - list.fetchedAt < LIST_POSTBACK_MAX_AGE_MS
      && listHasThread(list.doc, threadId);
    let loaded: LoadedDoc;
    if (canPost && list) {
      list.consumed = true;
      const answer = await this.act(list, '__Page', `$LB2$_MC_$_${threadId}`);
      loaded = { ...answer, url: this.url({ view: 'thread', threadId }) };
      if (loaded.kind !== 'thread') loaded = await this.fetchDoc(this.url({ view: 'thread', threadId }), opts.lane ?? 'user');
    } else {
      loaded = await this.fetchDoc(this.url({ view: 'thread', threadId }), opts.lane ?? 'user');
    }
    if (loaded.kind !== 'thread') throw new BeskederReadError('Not a thread');
    this.threads.set(threadId, loaded);
    return loaded;
  }

  /** Replace the cached doc of a thread (after a reply/edit answered with it). */
  putThread(threadId: string, loaded: LoadedDoc): void {
    if (loaded.kind === 'thread') this.threads.set(threadId, loaded);
  }

  putList(folderId: string, loaded: LoadedDoc): void {
    if (loaded.kind === 'list') this.lists.set(folderId, loaded);
  }

  /** Always a fresh compose page: one draft's recipients never leak into another. */
  async openCompose(sendIds?: string | null): Promise<LoadedDoc> {
    const loaded = await this.fetchDoc(this.url({ view: 'compose', sendIds: sendIds ?? null }), 'user');
    if (loaded.kind !== 'compose') throw new BeskederReadError('Not a compose page');
    return loaded;
  }

  /**
   * One postback against `loaded` (its whole form, serialized like a browser,
   * plus `fields`). Lectio's answer is returned as the flow's next doc.
   */
  async act(
    loaded: LoadedDoc,
    target: string,
    arg = '',
    fields: Record<string, string | null> = {},
    opts: { remember?: boolean } = {},
  ): Promise<LoadedDoc> {
    const action = resolveFormAction(loaded.doc, loaded.url);
    const entries = buildPostFields(loaded.doc, {
      ...fields,
      __EVENTTARGET: target,
      __EVENTARGUMENT: arg,
    });
    const doc = await withDeadline(this.deps.post(action, entries), this.deadline);
    if (isLoginDoc(doc)) throw new BeskederSessionLostError();
    const next = this.load(doc, action);
    // A list answer replaces that folder's cache (flag/read/delete). A search
    // result is not the folder, so search postbacks pass `remember: false`.
    if (next.kind === 'list' && loaded.kind === 'list' && opts.remember !== false) {
      const key = selectedFolderOf(next);
      if (key) this.lists.set(key, next);
    }
    return next;
  }

  /** Forget a folder (after a write elsewhere changed it, e.g. a send → Sendte). */
  invalidateList(folderId?: string): void {
    if (folderId) this.lists.delete(folderId);
    else this.lists.clear();
  }
}

// ── Small readers ──────────────────────────────────────────────────────

export function threadIdOfUrl(url: string): string | null {
  try {
    const parsed = new URL(url, 'https://www.lectio.dk/');
    if ((parsed.searchParams.get('type') || '').toLowerCase() !== 'visbesked') return null;
    return parsed.searchParams.get('id');
  } catch {
    return null;
  }
}

/** The list doc's selected folder (`lec-node-id` of the selected tree node), or its URL's mappeid. */
export function selectedFolderOf(loaded: LoadedDoc): string | null {
  const selected = loaded.doc.querySelector('[id$="ListGridSelectionTree"] .selectedFolder, [id$="ListGridSelectionTree"] [aria-selected="true"]');
  const node = selected?.closest('[lec-node-id]');
  const id = node?.getAttribute('lec-node-id');
  if (id) return id;
  try {
    return new URL(loaded.url, 'https://www.lectio.dk/').searchParams.get('mappeid');
  } catch {
    return null;
  }
}

function listHasThread(doc: Document, threadId: string): boolean {
  const html = doc.querySelector('[id$="_threadGV_ctl00"], [id$="threadGV"]')?.innerHTML ?? '';
  return html.includes(`_MC_$_${threadId}`) || html.includes(`VIEWTHREAD_${threadId}`);
}
