// Draft autosave store. Unsent text (message replies, new messages, assignment
// comments, absence reasons, Elevfeedback) is kept in extension-private
// `browser.storage.local` (existing `storage` permission), never in lectio.dk
// localStorage and never synced to Supabase. Keys are scoped per school,
// student and context (thread id / assignment id / absence id / ...), drafts
// expire after 7 days, and a draft is only removed for good once a send is
// verified (`landed`) — a "may have been sent" draft is kept and flagged.
//
// This module is storage-agnostic so it can be tested: `createDraftStore`
// takes the storage area. `lib/use-draft.ts` wires it to the extension.

export const DRAFT_KEY_PREFIX = 'bl-draft:';
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type DraftFields = Record<string, string>;

export interface DraftScope {
  schoolId: string;
  studentId: string;
}

export interface StoredDraft {
  v: 1;
  fields: DraftFields;
  /** Hash of the fields the editor started from (server state at the time). */
  baselineHash: string;
  savedAt: number;
  /** The last send attempt may have landed (write-safety `unknown`). */
  maybeSent?: boolean;
  /** Caller-defined data used to re-check a `maybeSent` draft on restore. */
  marker?: string;
}

/** The subset of `browser.storage.local` the store needs. */
export interface DraftStorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** FNV-1a (32-bit), base36. Stable short ids for long/unsafe context strings. */
export function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** `kind:id`, hashing ids that are empty, long or contain separators. */
export function draftContext(kind: string, id: string | null | undefined): string {
  const raw = (id ?? '').trim();
  const safe = /^[\w.-]{1,64}$/.test(raw) ? raw : `h${hashString(raw)}`;
  return `${kind}:${safe}`;
}

export function draftKey(scope: DraftScope, context: string): string {
  return `${DRAFT_KEY_PREFIX}${scope.schoolId}:${scope.studentId}:${context}`;
}

function canonicalFields(fields: DraftFields): string {
  return JSON.stringify(
    Object.keys(fields)
      .sort()
      .map((key) => [key, fields[key] ?? '']),
  );
}

export function fieldsHash(fields: DraftFields): string {
  return hashString(canonicalFields(fields));
}

export function sameFields(a: DraftFields, b: DraftFields): boolean {
  return canonicalFields(a) === canonicalFields(b);
}

/** Whitespace-only text (and empty BBCode/HTML shells) is not worth keeping. */
export function isBlankFields(fields: DraftFields): boolean {
  return Object.values(fields).every((value) => isBlankText(value));
}

function isBlankText(value: string | undefined): boolean {
  if (!value) return true;
  const text = value
    .replace(/<br\s*\/?>/gi, '')
    .replace(/<\/?(?:p|div|span)[^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\[\/?(?:b|i|u|s)\]/gi, '');
  return text.trim() === '';
}

export function sanitizeDraft(value: unknown, now: number = Date.now()): StoredDraft | null {
  if (!value || typeof value !== 'object') return null;
  const draft = value as Partial<StoredDraft>;
  if (draft.v !== 1) return null;
  if (typeof draft.savedAt !== 'number' || !Number.isFinite(draft.savedAt)) return null;
  if (now - draft.savedAt > DRAFT_TTL_MS) return null;
  if (typeof draft.baselineHash !== 'string') return null;
  if (!draft.fields || typeof draft.fields !== 'object') return null;
  const fields: DraftFields = {};
  for (const [key, field] of Object.entries(draft.fields)) {
    if (typeof field === 'string') fields[key] = field;
  }
  return {
    v: 1,
    fields,
    baselineHash: draft.baselineHash,
    savedAt: draft.savedAt,
    ...(draft.maybeSent ? { maybeSent: true } : {}),
    ...(typeof draft.marker === 'string' ? { marker: draft.marker } : {}),
  };
}

export interface SaveDraftOptions {
  /** Fields the editor started from. A draft equal to it (or blank) is removed. */
  baseline: DraftFields;
  maybeSent?: boolean;
  marker?: string;
}

export interface DraftStore {
  load(scope: DraftScope, context: string): Promise<StoredDraft | null>;
  /** Returns true when a draft is stored afterwards, false when removed/failed. */
  save(scope: DraftScope, context: string, fields: DraftFields, options: SaveDraftOptions): Promise<boolean>;
  clear(scope: DraftScope, context: string): Promise<void>;
  /** Removes every expired or unreadable draft. Returns the number removed. */
  prune(): Promise<number>;
}

export function createDraftStore(
  getArea: () => DraftStorageArea | null,
  now: () => number = Date.now,
): DraftStore {
  // Serialise operations per key so a slow debounced save can never land
  // after the `clear()` that follows a verified send.
  const queues = new Map<string, Promise<unknown>>();
  const enqueue = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    queues.set(key, next);
    void next.finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    }).catch(() => undefined);
    return next;
  };

  // Every call tolerates a missing/invalidated extension context.
  const area = (): DraftStorageArea | null => {
    try {
      return getArea();
    } catch {
      return null;
    }
  };

  const remove = async (key: string) => {
    try {
      await area()?.remove(key);
    } catch {
      /* context gone */
    }
  };

  return {
    load(scope, context) {
      const key = draftKey(scope, context);
      return enqueue(key, async () => {
        const storage = area();
        if (!storage) return null;
        let raw: unknown;
        try {
          raw = (await storage.get(key))[key];
        } catch {
          return null;
        }
        if (raw === undefined) return null;
        const draft = sanitizeDraft(raw, now());
        if (!draft) await remove(key);
        return draft;
      });
    },

    save(scope, context, fields, options) {
      const key = draftKey(scope, context);
      return enqueue(key, async () => {
        if (isBlankFields(fields) || sameFields(fields, options.baseline)) {
          await remove(key);
          return false;
        }
        const draft: StoredDraft = {
          v: 1,
          fields: { ...fields },
          baselineHash: fieldsHash(options.baseline),
          savedAt: now(),
          ...(options.maybeSent ? { maybeSent: true } : {}),
          ...(options.marker !== undefined ? { marker: options.marker } : {}),
        };
        try {
          const storage = area();
          if (!storage) return false;
          await storage.set({ [key]: draft });
          return true;
        } catch {
          return false;
        }
      });
    },

    clear(scope, context) {
      const key = draftKey(scope, context);
      return enqueue(key, () => remove(key));
    },

    async prune() {
      const storage = area();
      if (!storage) return 0;
      let all: Record<string, unknown>;
      try {
        all = await storage.get(null);
      } catch {
        return 0;
      }
      const at = now();
      const stale = Object.keys(all).filter(
        (key) => key.startsWith(DRAFT_KEY_PREFIX) && !sanitizeDraft(all[key], at),
      );
      if (stale.length === 0) return 0;
      try {
        await storage.remove(stale);
      } catch {
        return 0;
      }
      return stale.length;
    },
  };
}

export type DraftRestoreDecision = 'restore' | 'drop' | 'keep';

/**
 * What to do with a loaded draft when an editor opens:
 * - `drop`: the server state changed since the draft was written, the draft
 *   matches the current state (e.g. the save did land), or the caller
 *   verified that a "may have been sent" draft was in fact sent;
 * - `keep`: the student already started typing — don't overwrite their text
 *   (the next autosave replaces the old draft);
 * - `restore`: put the draft back into the editor.
 */
export function decideDraftRestore(
  draft: StoredDraft,
  baseline: DraftFields,
  current: DraftFields,
  isAlreadySent?: (draft: StoredDraft) => boolean,
): DraftRestoreDecision {
  if (draft.baselineHash !== fieldsHash(baseline)) return 'drop';
  if (sameFields(draft.fields, baseline) || isBlankFields(draft.fields)) return 'drop';
  if (draft.maybeSent && isAlreadySent?.(draft)) return 'drop';
  if (!sameFields(current, baseline)) return 'keep';
  return 'restore';
}
