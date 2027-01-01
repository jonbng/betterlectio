// ── Beskeder: one client-side app on beskeder2.aspx (spec v3) ───────────
//
// Mounted once on any beskeder2.aspx state. List, thread and compose are
// Lectio documents fetched through the data layer (`lib/beskeder-session.ts`)
// and shown without reloading; the address bar follows with pushState to
// Lectio's own canonical URLs, so reload / new tab / deep link land in the
// same state through Lectio itself. With the `beskeder-spa` kill switch the
// same panes navigate one Lectio page load per state instead.

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FileText, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { parseFoldersFromDOM, parseThreadsFromDOM, parseToolbarFromDOM, type BeskedFolder, type BeskedThread } from '@/lib/beskeder-parser';
import { parseThreadFromDOM } from '@/lib/beskeder-thread-parser';
import {
  BeskederSession,
  BeskederSessionLostError,
  selectedFolderOf,
  threadIdOfUrl,
  type LoadedDoc,
} from '@/lib/beskeder-session';
import { routeFromUrl, landingFolder, openInLectio, NEWEST_FOLDER_ID, SENT_FOLDER_ID, type BeskederRoute } from '@/lib/beskeder-route';
import { readBeskederKills } from '@/lib/beskeder-killswitch';
import { consumeComposeSource, rememberComposeSource, trackComposeOpened, trackFolderSwitch, composeUrl, folderUrl, type ComposeOpenSource } from '@/lib/beskeder-compose-nav';
import { readListControls, readFolderLabel } from '@/lib/beskeder-views';
import { carryPatches, carrySelection, pickListDocForWrite, selectionFields, type RowPatch } from '@/lib/beskeder-list-state';
import { outboxKey, loadOutbox, entriesToAutoVerify, markAutoVerified, settleSend, tabSendGate } from '@/lib/beskeder-outbox';
import { verifyNewMessage, type WriteContext } from '@/lib/beskeder-writes';
import {
  deleteKladde, getKladder, getMutedIds, kladderKey, mutedKey, recordMutedUnread, setMuted, LOCAL_CHANGED_EVENT, type Kladde,
} from '@/lib/beskeder-local';
import { getUnreadCount, getCachedUnreadCount, broadcastUnreadCount } from '@/lib/unread-messages';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { hashString } from '@/lib/drafts';
import { foldDanish } from '@/lib/beskeder-recipient-search';
import { htmlToText } from '@/lib/write-verify';
import { formatListDate } from '@/lib/beskeder-helpers';
import { splitRecipientTitle } from '@/lib/beskeder-recipient-search';
import { useSchoolStudents } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { ChatShell, SidebarToggle } from './ChatShell';
import { installSidebarCollapse, setAppSidebarOpen, watchSidebarDismiss } from '@/lib/beskeder-sidebar-collapse';
import { FolderMenu, FolderRail, findById, findSelected } from './FolderNav';
import { EmptyConversation, NewMessageButton, ThreadListPane } from './ThreadList';
import { ThreadPane } from './ThreadPane';
import { ComposePane } from './ComposePane';
import { PaneNotice, useRetryWhenOnline } from './PaneNotice';
import { isLectioLoggedOut } from '@/lib/lectio-fetch';
import { PollBackoff, backoffAfterPollError, browserOnline, lectioUnreachableCopy } from '@/lib/lectio-unreachable-copy';
import { recallThreadList, rememberThreadList } from './snapshot';

/** A kladde opened while page-per-state navigation is on survives the GET of the compose page. */
const KLADDE_HANDOFF_KEY = 'bl-open-kladde';
/** A toast to show after a page-per-state navigation (e.g. "Beskeden er sendt."). */
const FLASH_KEY = 'bl-beskeder-flash';
const LIST_POLL_MS = 45_000;

export interface BeskederAppProps {
  schoolId: string;
  initialDoc: Document;
  initialUrl: string;
  /** False with the `beskeder-spa` kill switch: one Lectio page load per state. */
  spa: boolean;
  /** behavior.messagesAutoRedirect: a query-less landing shows Nyeste. */
  autoRedirect: boolean;
}

type LoadError = 'load' | 'session' | 'offline';
type Load<T> = { doc: T | null; loading: boolean; error: LoadError | null };

function session(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}

/** The ticked threads are not all on the doc a bulk action would post. */
class ListSelectionChangedError extends Error {
  constructor() {
    super('List selection changed');
    this.name = 'ListSelectionChangedError';
  }
}

function errorKind(err: unknown): LoadError {
  if (err instanceof BeskederSessionLostError || isLectioLoggedOut(err)) return 'session';
  // Offline: "Du er offline" and one retry on the online event. Lectio not
  // answering (timeout, 5xx) keeps the "Lectio svarer ikke" copy.
  return lectioUnreachableCopy(err, browserOnline()) === 'offline' ? 'offline' : 'load';
}

export function BeskederApp({ schoolId, initialDoc, initialUrl, spa, autoRedirect }: BeskederAppProps) {
  const { t } = useTranslation();
  const studentId = getLoggedInUserId() || getCachedProfile()?.studentId || null;
  const kills = useMemo(() => readBeskederKills(), []);
  const lectio = useMemo(() => new BeskederSession(schoolId, window.location.origin), [schoolId]);
  const ctx: WriteContext = useMemo(() => ({
    session: lectio,
    schoolId,
    outbox: { store: window.localStorage, key: outboxKey(schoolId, studentId) },
  }), [lectio, schoolId, studentId]);
  const initial = useMemo(() => lectio.adopt(initialDoc, initialUrl), [lectio, initialDoc, initialUrl]);
  const { studentsMap } = useSchoolStudents(schoolId);
  const snapshot = useMemo(() => (initial.kind === 'list' ? null : recallThreadList(schoolId, threadIdOfUrl(initialUrl))), [initial, schoolId, initialUrl]);

  const initialRoute: BeskederRoute = useMemo(() => {
    const fromUrl = routeFromUrl(initialUrl);
    if (initial.kind === 'thread' && fromUrl.view !== 'thread') {
      return { view: 'thread', threadId: threadIdOfUrl(initialUrl) ?? `s${hashString(parseThreadFromDOM(initialDoc).threadSubject)}` };
    }
    if (initial.kind === 'compose' && fromUrl.view !== 'compose') return { view: 'compose', sendIds: null };
    if (initial.kind === 'list' && fromUrl.view !== 'list') return { view: 'list', folderId: selectedFolderOf(initial) };
    return fromUrl;
  }, [initial, initialUrl, initialDoc]);

  const [route, setRoute] = useState<BeskederRoute>(initialRoute);
  const routeRef = useRef(route);
  routeRef.current = route;
  const [folderId, setFolderId] = useState<string>(() => (initial.kind === 'list'
    ? selectedFolderOf(initial) ?? NEWEST_FOLDER_ID
    : findSelected(snapshot?.folders as BeskedFolder[] ?? [])?.id ?? NEWEST_FOLDER_ID));
  const [list, setList] = useState<Load<LoadedDoc>>(() => (initial.kind === 'list'
    ? { doc: initial, loading: false, error: null }
    : { doc: null, loading: spa, error: null }));
  const [folderError, setFolderError] = useState(false);
  const [listPane, setListPane] = useState<'folder' | 'kladder'>('folder');
  const [search, setSearch] = useState<{ query: string; doc: LoadedDoc } | null>(null);
  const [patches, setPatches] = useState<Map<string, RowPatch>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [listBusy, setListBusy] = useState<string | null>(null);
  const [listActionError, setListActionError] = useState<string | null>(null);
  const [thread, setThread] = useState<Load<LoadedDoc> & { id: string } | null>(() => (initial.kind === 'thread' && initialRoute.view === 'thread'
    ? { id: initialRoute.threadId, doc: initial, loading: false, error: null }
    : null));
  const composeKey = useRef(0);
  const [compose, setCompose] = useState<Load<LoadedDoc> & { key: number; kladde: Kladde | null } | null>(() => {
    if (initial.kind !== 'compose') return null;
    let kladde: Kladde | null = null;
    try {
      const id = session()?.getItem(KLADDE_HANDOFF_KEY);
      session()?.removeItem(KLADDE_HANDOFF_KEY);
      if (id) kladde = getKladder(kladderKey(schoolId, studentId)).find((k) => k.id === id) ?? null;
    } catch { /* no handoff */ }
    return { key: ++composeKey.current, doc: initial, loading: false, error: null, kladde };
  });
  const [kladder, setKladder] = useState(() => getKladder(kladderKey(schoolId, studentId)));
  const [mutedIds, setMutedIds] = useState(() => getMutedIds(mutedKey(schoolId, studentId)));
  const [unreadTotal, setUnreadTotal] = useState<number | null>(() => getCachedUnreadCount(schoolId));
  const [verifying, setVerifying] = useState(false);
  const folderGen = useRef(0);
  // After a timeout or a 5xx the poll pauses 60 s, 120 s, 240 s, then 300 s;
  // a good answer, a manual load or the online event start over.
  const listBackoff = useRef(new PollBackoff());
  const threadGen = useRef(0);
  /** Each thread's list-row unread flag when it was last opened from the list (unknown otherwise). */
  const openedUnread = useRef(new Map<string, boolean>());
  /** Bumped when a list action starts: a poll sent before it is dropped. */
  const listActionGen = useRef(0);
  /** List actions waiting for Lectio's answer (their optimistic patches stay). */
  const listActionsInFlight = useRef(0);

  // ── Derived list data ────────────────────────────────────────────────
  const shownListDoc = search?.doc ?? list.doc;
  const parsedThreads = useMemo(() => (shownListDoc ? parseThreadsFromDOM(shownListDoc.doc) : (snapshot?.threads as BeskedThread[] | undefined) ?? []), [shownListDoc, snapshot]);
  const threads = useMemo(() => parsedThreads
    .map((th) => {
      const patch = patches.get(th.threadId);
      return patch ? { ...th, ...patch } : th;
    })
    .filter((th) => !(th as { removed?: boolean }).removed), [parsedThreads, patches]);
  const folders = useMemo<BeskedFolder[]>(() => {
    const fromList = list.doc ? parseFoldersFromDOM(list.doc.doc) : [];
    if (fromList.length) return fromList;
    const fromPage = parseFoldersFromDOM(initial.doc);
    return fromPage.length ? fromPage : (snapshot?.folders as BeskedFolder[] | undefined) ?? [];
  }, [list.doc, initial, snapshot]);
  const toolbar = useMemo(() => (list.doc ? parseToolbarFromDOM(list.doc.doc) : null), [list.doc]);
  const folderName = (list.doc ? readFolderLabel(list.doc.doc) : '') || findById(folders, folderId)?.name || snapshot?.currentFolderName || t('beskeder.page.title');

  // A new doc of the same folder/search (poll, action answer, refetch) keeps
  // the ticked threads still in it; another folder or search starts over.
  const listKey = search ? `search:${search.query}` : `folder:${folderId}`;
  const prevListKey = useRef(listKey);
  useEffect(() => {
    const sameList = prevListKey.current === listKey;
    prevListKey.current = listKey;
    setSelected((cur) => carrySelection(cur, sameList, parsedThreads));
    setPatches((cur) => carryPatches(cur, sameList, parsedThreads, listActionsInFlight.current > 0));
  }, [shownListDoc, listKey]);

  // Snapshot for first paint elsewhere; muted-unread for the badge.
  useEffect(() => {
    if (!list.doc) return;
    const parsed = parseThreadsFromDOM(list.doc.doc);
    rememberThreadList(schoolId, { threads: parsed, folders: parseFoldersFromDOM(list.doc.doc), currentFolderName: readFolderLabel(list.doc.doc) || folderName });
    recordMutedUnread(schoolId, parsed, mutedIds);
  }, [list.doc, schoolId, mutedIds]);

  const syncUnread = useCallback((next: number | ((n: number) => number)) => {
    setUnreadTotal((current) => {
      const value = Math.max(0, typeof next === 'function' ? next(current ?? 0) : next);
      broadcastUnreadCount(schoolId, value);
      return value;
    });
  }, [schoolId]);
  useEffect(() => {
    let cancelled = false;
    getUnreadCount(schoolId).then((count) => { if (!cancelled) syncUnread(count); });
    return () => { cancelled = true; };
  }, [schoolId, syncUnread]);

  useEffect(() => {
    const onLocal = (e: Event) => {
      const kind = (e as CustomEvent<{ kind: string }>).detail?.kind;
      if (kind === 'kladder') setKladder(getKladder(kladderKey(schoolId, studentId)));
      if (kind === 'muted') setMutedIds(getMutedIds(mutedKey(schoolId, studentId)));
    };
    window.addEventListener(LOCAL_CHANGED_EVENT, onLocal);
    return () => window.removeEventListener(LOCAL_CHANGED_EVENT, onLocal);
  }, [schoolId, studentId]);

  // Narrow windows: the app sidebar collapses while the app is mounted (menu button brings it back).
  useEffect(() => {
    const uninstall = installSidebarCollapse();
    const unwatch = watchSidebarDismiss();
    return () => { unwatch(); uninstall(); };
  }, []);
  useEffect(() => { setAppSidebarOpen(false); }, [route]);

  // ── Navigation ───────────────────────────────────────────────────────
  const push = useCallback((next: BeskederRoute, replace = false) => {
    setRoute(next);
    if (!spa) return;
    const url = lectio.url(next);
    try {
      if (replace) window.history.replaceState({ bl: 'beskeder' }, '', url);
      else if (url !== window.location.href) window.history.pushState({ bl: 'beskeder' }, '', url);
    } catch { /* history unavailable */ }
  }, [spa, lectio]);

  const loadFolder = useCallback((id: string, opts: { force?: boolean; quiet?: boolean } = {}) => {
    const gen = ++folderGen.current;
    const cached = opts.force ? null : lectio.peekList(id);
    setFolderError(false);
    setList((cur) => ({ doc: cached ?? (cur.doc && selectedFolderOf(cur.doc) === id ? cur.doc : cached), loading: true, error: null }));
    if (!opts.quiet) listBackoff.current.reset();
    return lectio.getList(id, { force: opts.force, lane: opts.quiet ? 'page' : 'user' }).then((doc) => {
      listBackoff.current.reset();
      if (gen !== folderGen.current) return;
      setList({ doc, loading: false, error: null });
      if (!opts.quiet) trackFolderSwitch('get', true);
    }).catch((err) => {
      if (gen !== folderGen.current) return;
      setList((cur) => ({ doc: cur.doc, loading: false, error: errorKind(err) }));
      setFolderError(true);
      if (!opts.quiet) trackFolderSwitch('get', false);
    });
  }, [lectio]);

  const openFolder = useCallback((id: string, opts: { replace?: boolean; force?: boolean } = {}) => {
    if (!spa) { trackFolderSwitch('get', true); window.location.href = folderUrl(window.location.origin, schoolId, id); return; }
    setListPane('folder');
    setSearch(null);
    setListActionError(null);
    setFolderId(id);
    push({ view: 'list', folderId: id }, opts.replace);
    void loadFolder(id, { force: opts.force });
  }, [spa, schoolId, push, loadFolder]);

  const openThread = useCallback((row: BeskedThread | { threadId: string; isUnread?: boolean }) => {
    const id = row.threadId;
    if (!spa) { window.location.href = lectio.url({ view: 'thread', threadId: id }); return; }
    // As it was before we mark it read: the thread pane opens on the first unread message.
    if (typeof row.isUnread === 'boolean') openedUnread.current.set(id, row.isUnread);
    else openedUnread.current.delete(id);
    if (row.isUnread) {
      setPatches((p) => new Map(p).set(id, { ...p.get(id), isUnread: false, isRead: true }));
      syncUnread((n) => n - 1);
    }
    push({ view: 'thread', threadId: id });
    const gen = ++threadGen.current;
    const cached = lectio.peekThread(id);
    setThread({ id, doc: cached, loading: !cached, error: null });
    lectio.getThread(id, { fromList: shownListDoc }).then((doc) => {
      if (gen === threadGen.current) setThread({ id, doc, loading: false, error: null });
    }).catch((err) => {
      if (gen === threadGen.current) setThread((cur) => (cur && cur.id === id ? { ...cur, loading: false, error: errorKind(err) } : cur));
    });
  }, [spa, lectio, push, shownListDoc, syncUnread]);

  const openCompose = useCallback((source: ComposeOpenSource, sendIds: string | null = null, kladde: Kladde | null = null) => {
    // Sending is switched off remotely: go to Lectio's own page before anything is
    // typed, since its form starts empty. A saved draft still opens here, so its
    // text can be copied.
    if (kills['beskeder-send'] && !kladde) {
      openInLectio(lectio.url({ view: 'compose', sendIds }));
      return;
    }
    if (!spa) {
      if (kladde) { try { session()?.setItem(KLADDE_HANDOFF_KEY, kladde.id); } catch { /* ignore */ } }
      rememberComposeSource(source);
      window.location.href = composeUrl(window.location.origin, schoolId, sendIds);
      return;
    }
    trackComposeOpened(source);
    push({ view: 'compose', sendIds });
    const key = ++composeKey.current;
    setCompose({ key, doc: null, loading: true, error: null, kladde });
    lectio.openCompose(sendIds).then((doc) => {
      setCompose((cur) => (cur && cur.key === key ? { ...cur, doc, loading: false } : cur));
    }).catch((err) => {
      setCompose((cur) => (cur && cur.key === key ? { ...cur, loading: false, error: errorKind(err) } : cur));
    });
  }, [spa, schoolId, push, lectio, kills]);

  /** Lectio answered a thread postback with a prefilled compose page. */
  const showComposeDoc = useCallback((doc: LoadedDoc) => {
    trackComposeOpened('thread');
    const key = ++composeKey.current;
    setCompose({ key, doc, loading: false, error: null, kladde: null });
    push({ view: 'compose', sendIds: null });
  }, [push]);

  const backToList = useCallback(() => {
    if (!spa) { openFolder(folderId); return; }
    push({ view: 'list', folderId });
    if (!list.doc) void loadFolder(folderId, { quiet: true });
  }, [spa, openFolder, folderId, push, list.doc, loadFolder]);

  const nativeHere = useCallback(() => openInLectio(window.location.href), []);
  /**
   * "Log ind igen" after Lectio answered with its login page: one plain GET of
   * the state on screen, so Lectio's own login brings the student back here.
   */
  const logInAgain = useCallback(() => { window.location.href = lectio.url(routeRef.current); }, [lectio]);

  // popstate: re-render from the cache (GETs only, never a postback).
  useEffect(() => {
    if (!spa) return;
    const onPop = () => {
      const next = routeFromUrl(window.location.href);
      setRoute(next);
      if (next.view === 'list') {
        const id = next.folderId ?? folderId;
        setListPane('folder');
        setSearch(null);
        setFolderId(id);
        void loadFolder(id, { quiet: true });
      } else if (next.view === 'thread') {
        const cached = lectio.peekThread(next.threadId);
        const gen = ++threadGen.current;
        openedUnread.current.delete(next.threadId);
        setThread({ id: next.threadId, doc: cached, loading: !cached, error: null });
        if (!cached) {
          lectio.getThread(next.threadId).then((doc) => {
            if (gen === threadGen.current) setThread({ id: next.threadId, doc, loading: false, error: null });
          }).catch((err) => {
            if (gen === threadGen.current) setThread({ id: next.threadId, doc: null, loading: false, error: errorKind(err) });
          });
        }
      } else if (next.view === 'compose') {
        if (!compose?.doc) openCompose('compose', next.sendIds);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [spa, folderId, loadFolder, lectio, compose, openCompose]);

  // ── First load ───────────────────────────────────────────────────────
  useEffect(() => {
    // Flash from a page-per-state navigation.
    try {
      const flash = session()?.getItem(FLASH_KEY);
      if (flash) { session()?.removeItem(FLASH_KEY); toast(flash); }
    } catch { /* ignore */ }
    if (initial.kind === 'compose') {
      const source = consumeComposeSource(window.location.search);
      if (source) trackComposeOpened(source);
    }
    if (initial.kind === 'list') {
      const landing = landingFolder(routeFromUrl(initialUrl), autoRedirect);
      if (landing && spa) {
        if (selectedFolderOf(initial) === landing) push({ view: 'list', folderId: landing }, true);
        else openFolder(landing, { replace: true });
      }
    } else if (spa) {
      // Thread or compose: keep the list live next to it.
      void loadFolder(folderId, { quiet: true });
    }
    // Sends whose outcome is unknown (tab closed mid-send): one quiet check.
    const pending = entriesToAutoVerify(loadOutbox(ctx.outbox.store, ctx.outbox.key));
    if (pending.length) {
      setVerifying(true);
      void (async () => {
        for (const entry of pending) {
          markAutoVerified(ctx.outbox.store, ctx.outbox.key, entry.id);
          if (entry.kind === 'new') {
            const outcome = await verifyNewMessage(ctx, entry.subjectNorm, entry.startedAt);
            if (outcome === 'landed') settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent');
          } else if (entry.threadId && typeof entry.beforeCount === 'number') {
            try {
              const doc = await lectio.getThread(entry.threadId, { force: true, lane: 'page' });
              const messages = parseThreadFromDOM(doc.doc).messages;
              if (messages.length > entry.beforeCount && messages[messages.length - 1]?.isOwnMessage) {
                settleSend(ctx.outbox.store, ctx.outbox.key, entry.id, 'sent');
              }
            } catch { /* stays unknown: the next Send of it verifies */ }
          }
        }
        setVerifying(false);
      })();
    }
  }, []);

  // Poll the open folder (GET) while the list is what the user looks at.
  // The gate is read through a ref so busy/route changes never restart the
  // 45 s interval.
  const pollGate = useRef({ search, listPane, listBusy, view: route.view });
  pollGate.current = { search, listPane, listBusy, view: route.view };
  useEffect(() => {
    const reset = () => listBackoff.current.reset();
    window.addEventListener('online', reset);
    return () => window.removeEventListener('online', reset);
  }, []);
  useEffect(() => {
    if (!spa) return;
    const timer = window.setInterval(() => {
      // Only while the list is what the user looks at: never during a write,
      // and never next to a thread or compose (a composer may hold unsent text).
      const gate = pollGate.current;
      if (document.visibilityState !== 'visible' || gate.search || gate.listPane !== 'folder' || gate.listBusy) return;
      if (gate.view !== 'list' || tabSendGate.locked) return;
      // Offline nothing can answer; backing off after Lectio did not answer.
      // canPoll() is also false while the previous poll is still in flight
      // (it can take the whole 45 s plus queue time): no second poll behind it.
      const backoff = listBackoff.current;
      if (!browserOnline() || !backoff.canPoll()) return;
      const folderAt = folderGen.current;
      const actionAt = listActionGen.current;
      const ticket = backoff.begin();
      void lectio.getList(folderId, { force: true, lane: 'background' }).then((doc) => {
        backoff.reset();
        // Another folder opened, or a list action started meanwhile: its answer
        // is newer than this poll.
        if (folderAt !== folderGen.current || actionAt !== listActionGen.current) return;
        setList((cur) => (cur.loading ? cur : { doc, loading: false, error: null }));
      }).catch((err) => {
        // Keep what we have; a failure shared with an overlapping load counts once.
        backoffAfterPollError(backoff, err, undefined, ticket);
      }).finally(() => backoff.end());
    }, LIST_POLL_MS);
    return () => window.clearInterval(timer);
  }, [spa, lectio, folderId]);

  // ── List actions (postbacks on the list doc the user is looking at) ──
  /**
   * The doc a list action posts from: the one on screen, or, when it was used
   * up by opening a thread, a fresh GET of the folder (a used-up search is
   * searched again). A fresh doc is shown at once.
   */
  const listDocForWrite = useCallback(async (): Promise<{ doc: LoadedDoc; fromSearch: boolean } | null> => {
    try {
      const base = await pickListDocForWrite(lectio, { folderDoc: list.doc, search, folderId });
      if (base.fresh) {
        if (base.fromSearch && search) setSearch({ query: search.query, doc: base.doc });
        else setList({ doc: base.doc, loading: false, error: null });
      }
      return base;
    } catch (err) {
      if (err instanceof BeskederSessionLostError) throw err;
      return null;
    }
  }, [search, list.doc, lectio, folderId]);
  const lastActionFromSearch = useRef(false);

  const applyListAnswer = useCallback((answer: LoadedDoc) => {
    if (answer.kind !== 'list') return;
    if (search && lastActionFromSearch.current) setSearch({ ...search, doc: answer });
    else if (search) {
      // The search doc was used up: the action ran on the folder; keep the
      // search view (rows are patched optimistically) and refresh the folder.
      lectio.putList(folderId, answer);
      setList({ doc: answer, loading: false, error: null });
    } else {
      lectio.putList(folderId, answer);
      setList({ doc: answer, loading: false, error: null });
    }
  }, [search, lectio, folderId]);

  /**
   * One list postback. `selection` (thread ids) becomes checkbox fields on
   * the doc actually posted: Lectio names the boxes by row position, so names
   * read from another doc would tick other threads. If any selected thread
   * has no row there, nothing is posted.
   */
  const runListAction = useCallback(async (
    key: string,
    target: string,
    arg: string,
    fields: Record<string, string | null> = {},
    revert?: () => void,
    selection?: readonly string[],
  ): Promise<LoadedDoc | null> => {
    listActionGen.current += 1;
    listActionsInFlight.current += 1;
    setListBusy(key);
    setListActionError(null);
    try {
      const base = await listDocForWrite();
      if (!base) throw new Error('no list');
      let posted = fields;
      if (selection?.length) {
        const boxes = selectionFields(base.doc.doc, selection);
        if (!boxes) throw new ListSelectionChangedError();
        posted = { ...boxes, ...fields };
      }
      lastActionFromSearch.current = base.fromSearch;
      const answer = await lectio.act(base.doc, target, arg, posted, { remember: !base.fromSearch });
      if (answer.kind !== 'list') throw new Error('not a list');
      return answer;
    } catch (err) {
      revert?.();
      setListActionError(err instanceof BeskederSessionLostError ? t('beskeder.v3.loggedOut')
        : err instanceof ListSelectionChangedError ? t('beskeder.v3.selectionChanged')
          : t('beskeder.v3.actionFailed'));
      return null;
    } finally {
      listActionsInFlight.current -= 1;
      setListBusy(null);
    }
  }, [listDocForWrite, lectio, t]);

  const patchRow = useCallback((id: string, patch: Partial<BeskedThread> & { removed?: boolean }) => {
    setPatches((p) => new Map(p).set(id, { ...p.get(id), ...patch }));
  }, []);

  const onFlag = useCallback(async (id: string) => {
    const row = threads.find((th) => th.threadId === id);
    const was = !!row?.isFlagged;
    patchRow(id, { isFlagged: !was });
    const answer = await runListAction(`flag-${id}`, '__Page', `${was ? 'UN' : ''}FLAGMESSAGE_${id}`, {}, () => patchRow(id, { isFlagged: was }));
    if (answer) applyListAnswer(answer);
  }, [threads, patchRow, runListAction, applyListAnswer]);

  const onRead = useCallback(async (id: string, currentlyRead: boolean) => {
    patchRow(id, { isRead: !currentlyRead, isUnread: currentlyRead });
    syncUnread((n) => n + (currentlyRead ? 1 : -1));
    const answer = await runListAction(`read-${id}`, '__Page', `${currentlyRead ? 'UN' : ''}READMESSAGE_${id}`, {}, () => {
      patchRow(id, { isRead: currentlyRead, isUnread: !currentlyRead });
      syncUnread((n) => n - (currentlyRead ? 1 : -1));
    });
    if (answer) applyListAnswer(answer);
  }, [patchRow, syncUnread, runListAction, applyListAnswer]);

  const onDelete = useCallback(async (id: string, isDeleted: boolean) => {
    const row = threads.find((th) => th.threadId === id);
    if (!isDeleted) patchRow(id, { removed: true });
    if (row?.isUnread) syncUnread((n) => n + (isDeleted ? 1 : -1));
    const answer = await runListAction(`delete-${id}`, '__Page', `${isDeleted ? 'UN' : ''}HIDEMESSAGE_${id}`, {}, () => {
      patchRow(id, { removed: false });
      if (row?.isUnread) syncUnread((n) => n - (isDeleted ? 1 : -1));
    });
    if (answer) applyListAnswer(answer);
  }, [threads, patchRow, syncUnread, runListAction, applyListAnswer]);

  const onMarkAllRead = useCallback(async () => {
    const controls = shownListDoc ? readListControls(shownListDoc.doc) : null;
    const pb = controls?.markAllRead ?? { target: 's$m$Content$Content$MarkReadButton', arg: '' };
    const unreadInView = threads.filter((th) => th.isUnread).length;
    const answer = await runListAction('markAllRead', pb.target, pb.arg, {}, undefined, Array.from(selected));
    if (answer) {
      applyListAnswer(answer);
      setSelected(new Set());
      if (unreadInView) syncUnread((n) => n - unreadInView);
    }
  }, [shownListDoc, threads, selected, runListAction, applyListAnswer, syncUnread]);

  const onBulk = useCallback(async (value: string) => {
    const controls = shownListDoc ? readListControls(shownListDoc.doc) : null;
    const bulk = controls?.bulk ?? { target: 's$m$Content$Content$MarkChkDD', field: 's$m$Content$Content$MarkChkDD' };
    const answer = await runListAction('bulk', bulk.target, '', { [bulk.field]: value }, undefined, Array.from(selected));
    if (answer) {
      applyListAnswer(answer);
      setSelected(new Set());
    }
  }, [shownListDoc, selected, runListAction, applyListAnswer]);

  const onServerSearch = useCallback(async (query: string) => {
    const q = query.trim();
    if (!q) return;
    const base = list.doc;
    const controls = base ? readListControls(base.doc) : null;
    const target = controls?.search?.target ?? 's$m$Content$Content$SPSearchBtn';
    const field = controls?.search?.field ?? 's$m$Content$Content$SPSearchText$tb';
    listActionGen.current += 1;
    setListBusy('search');
    setListActionError(null);
    try {
      const doc = base && !base.consumed ? base : await lectio.getList(folderId, { force: true });
      // A search result is not the folder: keep it out of the folder cache.
      const answer = await lectio.act(doc, target, '', { [field]: q }, { remember: false });
      if (answer.kind !== 'list') throw new Error('not a list');
      setSearch({ query: q, doc: answer });
      setListPane('folder');
      if (route.view !== 'list') push({ view: 'list', folderId });
    } catch (err) {
      setListActionError(err instanceof BeskederSessionLostError ? t('beskeder.v3.loggedOut') : t('beskeder.v3.actionFailed'));
    } finally {
      setListBusy(null);
    }
  }, [list.doc, lectio, folderId, route.view, push, t]);

  const onShowDeleted = useCallback(async () => {
    const controls = list.doc ? readListControls(list.doc.doc) : null;
    if (!controls?.showDeleted) { openFolder('-60'); return; }
    const answer = await runListAction('showDeleted', controls.showDeleted.target, controls.showDeleted.arg);
    if (answer) { setSearch(null); setList({ doc: answer, loading: false, error: null }); }
  }, [list.doc, runListAction, openFolder]);

  const onToggleSelect = useCallback((row: BeskedThread) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(row.threadId)) next.delete(row.threadId);
      else next.add(row.threadId);
      return next;
    });
  }, []);
  const onSelectAll = useCallback(() => {
    setSelected((cur) => (cur.size === threads.length ? new Set() : new Set(threads.map((th) => th.threadId))));
  }, [threads]);

  // ── Thread pane callbacks ────────────────────────────────────────────
  const threadRow = thread ? threads.find((th) => th.threadId === thread.id) ?? null : null;
  /**
   * A thread pane reports a newer doc for ITS thread. Writes and refreshes can
   * settle after the student has opened another thread, so the doc is cached
   * under the thread it belongs to and shown only if that thread is still open.
   */
  const onThreadDoc = useCallback((threadId: string, doc: LoadedDoc) => {
    lectio.putThread(threadId, doc);
    setThread((cur) => (cur && cur.id === threadId ? { ...cur, doc, loading: false, error: null } : cur));
  }, [lectio]);
  const onMarkUnreadThread = useCallback(async () => {
    if (!thread) return;
    const id = thread.id;
    const answer = await runListAction(`read-${id}`, '__Page', `UNREADMESSAGE_${id}`);
    if (answer) {
      applyListAnswer(answer);
      syncUnread((n) => n + 1);
      backToList();
    }
  }, [thread, runListAction, applyListAnswer, syncUnread, backToList]);
  const onDeletedThread = useCallback(() => {
    if (!thread) return;
    const id = thread.id;
    patchRow(id, { removed: true });
    lectio.invalidateList(folderId);
    // The delete may settle after the student opened another thread: leave that one open.
    const now = routeRef.current;
    if (now.view === 'thread' && now.threadId === id) backToList();
    void loadFolder(folderId, { force: true, quiet: true });
  }, [thread, patchRow, lectio, folderId, backToList, loadFolder]);
  const onToggleMute = useCallback(() => {
    if (!thread) return;
    const muted = !mutedIds.has(thread.id);
    setMutedIds(setMuted(mutedKey(schoolId, studentId), thread.id, muted));
    toast(muted ? t('beskeder.v3.mutedToast') : t('beskeder.v3.unmutedToast'));
  }, [thread, mutedIds, schoolId, studentId, t]);
  const retryThread = useCallback(() => {
    if (!thread) return;
    const id = thread.id;
    const gen = ++threadGen.current;
    setThread({ id, doc: null, loading: true, error: null });
    lectio.getThread(id, { force: true })
      .then((doc) => { if (gen === threadGen.current) setThread({ id, doc, loading: false, error: null }); })
      .catch((err) => { if (gen === threadGen.current) setThread({ id, doc: null, loading: false, error: errorKind(err) }); });
  }, [thread, lectio]);

  // ── Compose callbacks ────────────────────────────────────────────────
  const onSent = useCallback((outcome: 'sent' | 'already_sent') => {
    const message = outcome === 'sent' ? t('beskeder.v3.sent') : t('beskeder.v3.alreadySent');
    setCompose(null);
    lectio.invalidateList(SENT_FOLDER_ID);
    if (!spa) {
      try { session()?.setItem(FLASH_KEY, message); } catch { /* ignore */ }
      window.location.href = folderUrl(window.location.origin, schoolId, SENT_FOLDER_ID);
      return;
    }
    toast(message);
    openFolder(SENT_FOLDER_ID, { force: true });
  }, [lectio, spa, schoolId, openFolder, t]);

  const bodyText = useCallback((threadId: string) => {
    const doc = lectio.peekThread(threadId);
    if (!doc) return '';
    return foldDanish(parseThreadFromDOM(doc.doc).messages.map((m) => htmlToText(m.content)).join(' '));
  }, [lectio, thread]);

  // ── Render ───────────────────────────────────────────────────────────
  const mode = route.view === 'thread' ? 'thread' : route.view === 'compose' ? 'compose' : 'list';
  const activeThreadId = route.view === 'thread' ? route.threadId : null;
  const retryFolder = useCallback(() => { void loadFolder(folderId, { force: true }); }, [loadFolder, folderId]);
  // The banner over a list we still show: one quiet retry when the connection is back.
  useRetryWhenOnline(folderError && !!shownListDoc && list.error === 'offline', retryFolder);
  const loadState: 'loading' | 'error' | 'ready' = list.loading && !shownListDoc ? 'loading' : list.error && !shownListDoc ? 'error' : 'ready';
  const railFolderId = listPane === 'kladder' || search ? null : folderId;
  const openKladder = useCallback(() => {
    setListPane('kladder');
    setSearch(null);
    if (route.view !== 'list') push({ view: 'list', folderId });
  }, [route.view, push, folderId]);

  const listSlot = listPane === 'kladder' ? (
    <KladderListPane
      kladder={kladder}
      onOpen={(k) => openCompose('draft', null, k)}
      onDelete={(k) => { setKladder(deleteKladde(kladderKey(schoolId, studentId), k.id)); toast(t('beskeder.v3.kladdeDeleted')); }}
      onCompose={() => openCompose('list')}
      folders={folders}
      onSelectFolder={openFolder}
      kladderCount={kladder.length}
      onOpenKladder={openKladder}
    />
  ) : (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Only with something to say: an empty wrapper pushed the header down. */}
      {((folderError && shownListDoc) || verifying) && (
        <div className="px-3 pt-3">
          {folderError && shownListDoc ? (
            list.error === 'offline' ? (
              <PaneNotice
                tone="warning"
                actions={[{ label: t('beskeder.v3.retry'), onClick: retryFolder, primary: true }]}
              >
                <span data-bl-offline-notice="">{t('beskeder.v3.offlineNotice')}</span>
              </PaneNotice>
            ) : (
              <PaneNotice
                tone="error"
                actions={[
                  list.error === 'session'
                    ? { label: t('beskeder.v3.logInAgain'), onClick: logInAgain, primary: true }
                    : { label: t('beskeder.v3.retry'), onClick: retryFolder, primary: true },
                  { label: t('beskeder.v3.openInLectio'), onClick: () => openInLectio(folderUrl(window.location.origin, schoolId, folderId)), external: true },
                ]}
              >
                {list.error === 'session' ? t('beskeder.v3.loggedOut') : t('beskeder.v3.folderError')}
              </PaneNotice>
            )
          ) : verifying ? (
            <PaneNotice tone="info">{t('beskeder.v3.verifyPending')}</PaneNotice>
          ) : null}
        </div>
      )}
      <ThreadListPane
        schoolId={schoolId}
        threads={threads}
        studentsMap={studentsMap}
        folders={folders}
        currentFolderName={search ? t('beskeder.v3.searchResultFor', { query: search.query }) : folderName}
        onSelectFolder={openFolder}
        onCompose={() => openCompose('list')}
        activeThreadId={activeThreadId}
        unreadTotal={unreadTotal}
        folderBusy={list.loading || listBusy === 'search' || listBusy === 'bulk' || listBusy === 'markAllRead' || listBusy === 'showDeleted'}
        selectedFolderId={railFolderId}
        mutedIds={mutedIds}
        bodyText={bodyText}
        loadState={loadState}
        loadError={list.error}
        onLogIn={logInAgain}
        sentFolder={folderId === SENT_FOLDER_ID && !search}
        onRetry={retryFolder}
        onOpenInLectio={() => openInLectio(folderUrl(window.location.origin, schoolId, folderId))}
        searchResult={search ? { query: search.query, onClear: () => setSearch(null) } : null}
        onShowDeleted={onShowDeleted}
        kladderCount={kladder.length}
        kladderActive={false}
        onOpenKladder={openKladder}
        live={{
          selected,
          onToggleSelect,
          onSelectAll,
          onOpen: openThread,
          onFlag: (id) => { void onFlag(id); },
          onRead: (id, isRead) => { void onRead(id, isRead); },
          onDelete: (id, isDeleted) => { void onDelete(id, isDeleted); },
          bulkActions: toolbar?.bulkActions ?? [],
          onBulk: (value) => { void onBulk(value); },
          onMarkAllRead: () => { void onMarkAllRead(); },
          onServerSearch: (q) => { void onServerSearch(q); },
          initialQuery: '',
          actionLoading: listBusy,
          error: listActionError,
        }}
      />
    </div>
  );

  let main;
  if (route.view === 'thread' && thread) {
    main = (
      <ThreadPane
        schoolId={schoolId}
        threadId={thread.id}
        loaded={thread.doc}
        loading={thread.loading}
        error={thread.error}
        ctx={ctx}
        kills={kills}
        listFlagged={threadRow ? threadRow.isFlagged : null}
        openedUnread={openedUnread.current.get(thread.id) ?? null}
        muted={mutedIds.has(thread.id)}
        folderName={folderName}
        onBack={backToList}
        onCompose={(source, sendIds) => openCompose(source, sendIds ?? null)}
        onComposeDoc={showComposeDoc}
        onThreadDoc={onThreadDoc}
        onFlagChanged={(flagged) => patchRow(thread.id, { isFlagged: flagged })}
        onMarkUnread={() => { void onMarkUnreadThread(); }}
        onDeleted={onDeletedThread}
        onToggleMute={onToggleMute}
        onRetry={retryThread}
        onLogIn={logInAgain}
        onOpenInLectio={() => openInLectio(lectio.url({ view: 'thread', threadId: thread.id }))}
      />
    );
  } else if (route.view === 'compose' && compose) {
    main = (
      <ComposePane
        key={compose.key}
        schoolId={schoolId}
        studentId={studentId}
        loaded={compose.doc}
        loading={compose.loading}
        // ComposePane knows 'load' | 'session'; its LoadErrorState sees the browser is offline itself.
        error={compose.error === 'offline' ? 'load' : compose.error}
        ctx={ctx}
        kills={kills}
        kladde={compose.kladde}
        folderName={folderName}
        onBack={backToList}
        onSent={onSent}
        onRetry={() => openCompose('compose', route.sendIds, compose.kladde)}
        onLogIn={logInAgain}
        onOpenInLectio={() => openInLectio(lectio.url({ view: 'compose', sendIds: route.sendIds }))}
      />
    );
  } else {
    const paneKind = listPane === 'kladder' ? (kladder.length === 0 ? 'empty' : 'ready')
      : loadState === 'loading' ? 'loading'
        : loadState === 'error' ? (list.error === 'session' ? 'session' : 'error')
          : !search && threads.length === 0 ? 'empty' : 'ready';
    main = <EmptyConversation kind={paneKind} />;
  }

  return (
    <ChatShell
      mode={mode}
      rail={(
        <FolderRail
          folders={folders}
          onSelect={openFolder}
          onCompose={() => openCompose('rail')}
          selectedId={railFolderId}
          kladderCount={kladder.length}
          kladderActive={listPane === 'kladder'}
          onOpenKladder={openKladder}
        />
      )}
      list={listSlot}
      main={main}
    />
  );
}

// ── Kladder (local drafts) ────────────────────────────────────────────

function KladderListPane({
  kladder, onOpen, onDelete, onCompose, folders, onSelectFolder, kladderCount, onOpenKladder,
}: {
  kladder: Kladde[];
  onOpen: (k: Kladde) => void;
  onDelete: (k: Kladde) => void;
  onCompose: () => void;
  folders: BeskedFolder[];
  onSelectFolder: (id: string) => void;
  kladderCount: number;
  onOpenKladder: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bl-kladder-list>
      <div className="space-y-1 border-b border-border px-4 pb-3 pt-4">
        <div className="flex items-start gap-2">
          <SidebarToggle />
          <div className="min-w-0 flex-1">
            <div className="@min-[1100px]:hidden">
              <FolderMenuCompat folders={folders} onSelect={onSelectFolder} kladderCount={kladderCount} onOpenKladder={onOpenKladder} />
            </div>
            <h1 className="hidden truncate text-2xl font-bold tracking-[-0.01em] text-foreground @min-[1100px]:block">{t('beskeder.v3.kladder')}</h1>
            <p className="mt-0.5 text-base text-muted-foreground">{t('beskeder.v3.kladderHint')}</p>
          </div>
          <NewMessageButton onClick={onCompose} label={t('beskeder.page.newMessage')} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {kladder.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <span className="mb-3 inline-flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground"><FileText size={26} /></span>
            <p className="text-lg font-semibold text-foreground">{t('beskeder.v3.kladderEmptyTitle')}</p>
            <p className="mt-1 max-w-64 text-base text-muted-foreground">{t('beskeder.v3.kladderEmpty')}</p>
          </div>
        ) : (
          <ul className="space-y-px">
            {kladder.map((k) => (
              <li key={k.id} className="group/row relative">
                <button type="button" onClick={() => onOpen(k)} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-muted/70">
                  <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><FileText size={16} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate text-lg font-medium text-foreground">{k.subject.trim() || t('beskeder.v3.kladdeUntitled')}</span>
                      <span className="shrink-0 text-base tabular-nums text-muted-foreground">{formatListDate('', new Date(k.at))}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-base text-muted-foreground">
                      {k.recipients.length ? k.recipients.map((r) => splitRecipientTitle(r.title).name).join(', ') : t('beskeder.v3.kladdeNoRecipients')}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(k)}
                  aria-label={t('beskeder.v3.kladdeDelete')}
                  title={t('beskeder.v3.kladdeDelete')}
                  className="absolute right-2 top-2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover/row:opacity-100 focus-visible:opacity-100"
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}


function FolderMenuCompat({ folders, onSelect, kladderCount, onOpenKladder }: {
  folders: BeskedFolder[]; onSelect: (id: string) => void; kladderCount: number; onOpenKladder: () => void;
}) {
  const { t } = useTranslation();
  return (
    <FolderMenu
      folders={folders}
      currentFolderName={t('beskeder.v3.kladder')}
      onSelect={onSelect}
      selectedId={null}
      kladderCount={kladderCount}
      kladderActive
      onOpenKladder={onOpenKladder}
    />
  );
}
