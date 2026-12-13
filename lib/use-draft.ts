// Preact hook around `lib/drafts.ts`: debounced autosave of unsent text per
// school + student + context, restore with a "Kladde gendannet" notice, and a
// cross-world "dirty" signal for `entrypoints/session-renew.content.ts`.
//
// Usage (keep component changes small; see BeskederThreadView for a full one):
//   const draft = useDraft({
//     context: draftContext('thread', threadId),
//     fields: { body },
//     baseline: EMPTY,                // what the editor starts from
//     onRestore: (f) => { setBody(f.body); remountEditor(); },
//   });
//   // verified send (`landed`):            await draft.clear()
//   // write-safety `unknown` (maybe sent): draft.markMaybeSent(marker?)
//   // render: <DraftRestoredNotice draft={draft} />

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { getLoggedInUserId } from '@/lib/profile-cache';
import {
  createDraftStore,
  decideDraftRestore,
  sameFields,
  type DraftFields,
  type DraftScope,
  type DraftStorageArea,
  type StoredDraft,
} from '@/lib/drafts';

export { draftContext } from '@/lib/drafts';

const DEFAULT_DEBOUNCE_MS = 600;

/** Shared DOM contract with the MAIN-world session-renew script. */
export const DRAFT_DIRTY_ATTR = 'data-bl-draft-dirty';
export const DRAFT_FLUSH_EVENT = 'betterlectio:drafts-flush';
export const DRAFT_FLUSH_REQUEST_ATTR = 'data-bl-drafts-flush-request';
export const DRAFT_FLUSHED_ATTR = 'data-bl-drafts-flushed';

export const draftStore = createDraftStore(
  () => (browser?.storage?.local as unknown as DraftStorageArea | undefined) ?? null,
);

// ── Page-wide registry (dirty signal + flush) ───────────────────────────

interface RegistryEntry {
  dirty: boolean;
  flush: () => Promise<void>;
}

const registry = new Map<symbol, RegistryEntry>();
let listenersInstalled = false;
let pruned = false;

function publishDirty(): void {
  try {
    const dirty = Array.from(registry.values()).some((entry) => entry.dirty);
    const root = document.documentElement;
    if (dirty) root.setAttribute(DRAFT_DIRTY_ATTR, '1');
    else root.removeAttribute(DRAFT_DIRTY_ATTR);
  } catch {
    /* no DOM */
  }
}

async function flushAll(): Promise<void> {
  await Promise.all(Array.from(registry.values()).map((entry) => entry.flush().catch(() => undefined)));
}

function installPageListeners(): void {
  if (listenersInstalled || typeof document === 'undefined') return;
  listenersInstalled = true;
  // session-renew (MAIN world) asks us to persist everything before it
  // reloads; DOM events and attributes are shared between worlds.
  document.addEventListener(DRAFT_FLUSH_EVENT, () => {
    const root = document.documentElement;
    const token = root.getAttribute(DRAFT_FLUSH_REQUEST_ATTR) ?? '';
    void flushAll().finally(() => root.setAttribute(DRAFT_FLUSHED_ATTR, token));
  });
  window.addEventListener('pagehide', () => {
    void flushAll();
  });
}

const PRUNE_DELAY_MS = 15_000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PRUNED_AT_KEY = 'bl-drafts-pruned-at';

/** Expired drafts of other contexts: swept at most daily, off the page-load path. */
async function pruneExpiredDraftsDaily(): Promise<void> {
  try {
    const area = browser.storage.local;
    const last = (await area.get(PRUNED_AT_KEY))[PRUNED_AT_KEY];
    if (typeof last === 'number' && Date.now() - last < PRUNE_INTERVAL_MS) return;
    await area.set({ [PRUNED_AT_KEY]: Date.now() });
    await draftStore.prune();
  } catch {
    /* context gone */
  }
}

function resolveScope(): DraftScope | null {
  try {
    const schoolId = window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1];
    const studentId = getLoggedInUserId();
    // No student id = no per-student isolation, so no drafts at all.
    if (!schoolId || !studentId) return null;
    return { schoolId, studentId };
  } catch {
    return null;
  }
}

// ── Hook ────────────────────────────────────────────────────────────────

export interface UseDraftOptions<F extends DraftFields> {
  /** `kind:id` (see `draftContext`). `null` disables drafting. */
  context: string | null;
  /** Current editor values. */
  fields: F;
  /**
   * What the editor shows before the student types (server state, prefilled
   * text, or empty). A draft equal to it is not a draft; a stored draft is
   * only restored while the server state still matches the one it started from.
   */
  baseline: F;
  /** Default true. Turn off while the editor isn't shown / baseline isn't loaded. */
  enabled?: boolean;
  /**
   * Put values into the editor: a restored draft (with its stored record, so
   * a "may have been sent" draft can re-arm the caller's pre-send re-check),
   * or the baseline after `discard()` (`draft` = null).
   */
  onRestore: (fields: F, draft: StoredDraft | null) => void;
  /** For a "may have been sent" draft: return true if it verifiably landed. */
  isAlreadySent?: (draft: StoredDraft) => boolean;
  debounceMs?: number;
}

export interface DraftNotice {
  maybeSent: boolean;
}

export interface DraftHandle {
  /** Set after a restore until dismissed, discarded, cleared or edited away. */
  notice: DraftNotice | null;
  dismissNotice: () => void;
  /** Throw the restored draft away and put the baseline back. */
  discard: () => void;
  /** Call after a VERIFIED send (`landed`). */
  clear: () => Promise<void>;
  /** Call on write-safety `unknown`: keep the draft and flag it. */
  markMaybeSent: (marker?: string) => void;
  /** Persist pending changes now. */
  flush: () => Promise<void>;
}

interface Session {
  scope: DraftScope;
  context: string;
  baseline: DraftFields;
  loaded: boolean;
  maybeSent: boolean;
  marker?: string;
  timer: ReturnType<typeof setTimeout> | null;
  /** Latest committed fields for THIS context (never another context's). */
  latest: DraftFields;
  /** Fields of the last write we issued (avoid duplicate writes). */
  lastWritten: DraftFields | null;
}

export function useDraft<F extends DraftFields>(options: UseDraftOptions<F>): DraftHandle {
  const { context, fields, baseline, enabled = true, debounceMs = DEFAULT_DEBOUNCE_MS } = options;
  const [notice, setNotice] = useState<DraftNotice | null>(null);
  const scope = useMemo(resolveScope, []);
  const active = !!(enabled && context && scope);

  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const onRestoreRef = useRef(options.onRestore);
  onRestoreRef.current = options.onRestore;
  const isAlreadySentRef = useRef(options.isAlreadySent);
  isAlreadySentRef.current = options.isAlreadySent;

  const sessionRef = useRef<Session | null>(null);
  const idRef = useRef<symbol>(Symbol('draft'));

  const setDirty = useCallback((dirty: boolean) => {
    const entry = registry.get(idRef.current);
    if (entry && entry.dirty !== dirty) {
      entry.dirty = dirty;
      publishDirty();
    }
  }, []);

  const writeNow = useCallback((session: Session): Promise<void> => {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    if (!session.loaded) return Promise.resolve();
    const current = { ...session.latest };
    if (session.lastWritten && sameFields(session.lastWritten, current)) return Promise.resolve();
    session.lastWritten = current;
    return draftStore
      .save(session.scope, session.context, current, {
        baseline: session.baseline,
        maybeSent: session.maybeSent,
        marker: session.marker,
      })
      .then(() => undefined);
  }, []);

  const flush = useCallback((): Promise<void> => {
    const session = sessionRef.current;
    return session ? writeNow(session) : Promise.resolve();
  }, [writeNow]);

  // Registry membership for the component's lifetime.
  useEffect(() => {
    installPageListeners();
    const id = idRef.current;
    registry.set(id, { dirty: false, flush: () => flush() });
    if (!pruned) {
      pruned = true;
      window.setTimeout(() => void pruneExpiredDraftsDaily(), PRUNE_DELAY_MS);
    }
    return () => {
      registry.delete(id);
      publishDirty();
    };
  }, [flush]);

  // Open a session per (context, enabled): load and maybe restore.
  useEffect(() => {
    if (!active || !scope || !context) return;
    const session: Session = {
      scope,
      context,
      baseline: { ...baselineRef.current },
      loaded: false,
      maybeSent: false,
      timer: null,
      latest: { ...fieldsRef.current },
      lastWritten: null,
    };
    sessionRef.current = session;
    setNotice(null);
    let cancelled = false;

    void draftStore.load(scope, context).then((draft) => {
      if (cancelled) return;
      if (draft) {
        const decision = decideDraftRestore(
          draft,
          session.baseline,
          fieldsRef.current,
          isAlreadySentRef.current,
        );
        if (decision === 'drop') {
          void draftStore.clear(scope, context);
        } else if (decision === 'restore') {
          session.maybeSent = !!draft.maybeSent;
          session.marker = draft.marker;
          session.lastWritten = { ...draft.fields };
          onRestoreRef.current(draft.fields as F, draft);
          setNotice({ maybeSent: !!draft.maybeSent });
        } else {
          // 'keep': the student is already typing; keep the flag so a
          // "may have been sent" warning isn't silently lost.
          session.maybeSent = !!draft.maybeSent;
          session.marker = draft.marker;
        }
      }
      session.loaded = true;
      session.latest = { ...fieldsRef.current };
      const dirty = !sameFields(fieldsRef.current, session.baseline);
      setDirty(dirty);
      if (dirty) void writeNow(session);
    });

    return () => {
      cancelled = true;
      // Leaving the context (sheet closed, other thread): persist right away.
      void writeNow(session);
      if (sessionRef.current === session) sessionRef.current = null;
      setDirty(false);
    };
  }, [active, scope, context, writeNow, setDirty]);

  // Debounced autosave on every change.
  const fieldsKey = JSON.stringify(fields);
  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.latest = { ...fieldsRef.current };
    if (!session.loaded) return;
    const dirty = !sameFields(session.latest, session.baseline);
    setDirty(dirty);
    if (!dirty) setNotice(null);
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      session.timer = null;
      void writeNow(session);
    }, debounceMs);
  }, [fieldsKey, debounceMs, writeNow, setDirty]);

  const clear = useCallback(async () => {
    setNotice(null);
    const session = sessionRef.current;
    if (!session) {
      if (scope && context) await draftStore.clear(scope, context);
      return;
    }
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.maybeSent = false;
    session.marker = undefined;
    // The sent text counts as written: closing the editor without resetting
    // it must not store it again (a later reset to the baseline is a no-op).
    session.lastWritten = { ...session.latest };
    setDirty(false);
    await draftStore.clear(session.scope, session.context);
  }, [scope, context, setDirty]);

  const markMaybeSent = useCallback((marker?: string) => {
    const session = sessionRef.current;
    if (!session) return;
    session.maybeSent = true;
    session.marker = marker;
    session.lastWritten = null; // force a write carrying the flag
    void writeNow(session);
  }, [writeNow]);

  const discard = useCallback(() => {
    setNotice(null);
    const session = sessionRef.current;
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.maybeSent = false;
    session.marker = undefined;
    session.lastWritten = { ...session.baseline };
    setDirty(false);
    void draftStore.clear(session.scope, session.context);
    onRestoreRef.current({ ...session.baseline } as F, null);
  }, [setDirty]);

  const dismissNotice = useCallback(() => setNotice(null), []);

  return { notice, dismissNotice, discard, clear, markMaybeSent, flush };
}
