// ── Beskeder: small per-student local lists ─────────────────────────────
//
// Favourite recipients, saved drafts ("Kladder") and muted threads live only
// in this browser (lectio.dk localStorage), scoped per school + student.
// Nothing here talks to Lectio or Supabase.

import type { RecipientKind } from './beskeder-recipient-search';

export interface LocalStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStore(): LocalStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(store: LocalStore | null, key: string, fallback: T): T {
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(store: LocalStore | null, key: string, value: unknown): void {
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or blocked storage: the list just is not remembered.
  }
}

export const LOCAL_CHANGED_EVENT = 'betterlectio:beskeder-local-changed';

function notify(kind: 'favorites' | 'kladder' | 'muted'): void {
  try {
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGED_EVENT, { detail: { kind } }));
  } catch {
    // Not in a browser (tests).
  }
}

const scope = (schoolId: string, studentId: string | null | undefined) => `${schoolId}:${studentId || 'anon'}`;

// ── Favourite recipients ───────────────────────────────────────────────

export interface SavedRecipient {
  key: string;
  title: string;
  kind: RecipientKind;
}

const MAX_FAVORITES = 30;

export const favoritesKey = (schoolId: string, studentId: string | null | undefined) =>
  `bl-beskeder-favorites-v1:${scope(schoolId, studentId)}`;

function isSavedRecipient(value: unknown): value is SavedRecipient {
  const v = value as SavedRecipient | null;
  return !!v && typeof v.key === 'string' && typeof v.title === 'string' && typeof v.kind === 'string';
}

export function getFavorites(key: string, store: LocalStore | null = defaultStore()): SavedRecipient[] {
  const list = readJson<unknown[]>(store, key, []);
  return Array.isArray(list) ? list.filter(isSavedRecipient) : [];
}

/** Star / unstar. Returns the new list. */
export function toggleFavorite(key: string, recipient: SavedRecipient, store: LocalStore | null = defaultStore()): SavedRecipient[] {
  const current = getFavorites(key, store);
  const next = current.some((r) => r.key === recipient.key)
    ? current.filter((r) => r.key !== recipient.key)
    : [{ key: recipient.key, title: recipient.title, kind: recipient.kind }, ...current].slice(0, MAX_FAVORITES);
  writeJson(store, key, next);
  notify('favorites');
  return next;
}

// ── Kladder (saved drafts) ─────────────────────────────────────────────

export interface Kladde {
  id: string;
  recipients: SavedRecipient[];
  subject: string;
  body: string;
  at: number;
  /** Attachments are never stored: remind the user to attach them again. */
  hadAttachments: boolean;
}

export const KLADDE_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const MAX_KLADDER = 50;

export const kladderKey = (schoolId: string, studentId: string | null | undefined) =>
  `bl-beskeder-kladder-v1:${scope(schoolId, studentId)}`;

function isKladde(value: unknown): value is Kladde {
  const v = value as Kladde | null;
  return !!v && typeof v.id === 'string' && Array.isArray(v.recipients) && typeof v.subject === 'string'
    && typeof v.body === 'string' && typeof v.at === 'number';
}

/** Newest first, pruned after 30 days. */
export function getKladder(key: string, store: LocalStore | null = defaultStore(), now = Date.now()): Kladde[] {
  const list = readJson<unknown[]>(store, key, []);
  const all = (Array.isArray(list) ? list.filter(isKladde) : []).map((k) => ({
    ...k,
    recipients: k.recipients.filter(isSavedRecipient),
    hadAttachments: !!k.hadAttachments,
  }));
  const fresh = all.filter((k) => now - k.at <= KLADDE_MAX_AGE_MS);
  if (fresh.length !== all.length) writeJson(store, key, fresh);
  return fresh.sort((a, b) => b.at - a.at);
}

export function newKladdeId(now = Date.now()): string {
  return `k${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Insert or update (same id). */
export function saveKladde(key: string, kladde: Kladde, store: LocalStore | null = defaultStore()): Kladde[] {
  const rest = getKladder(key, store, kladde.at).filter((k) => k.id !== kladde.id);
  const next = [kladde, ...rest].slice(0, MAX_KLADDER);
  writeJson(store, key, next);
  notify('kladder');
  return next;
}

export function deleteKladde(key: string, id: string, store: LocalStore | null = defaultStore(), now = Date.now()): Kladde[] {
  const next = getKladder(key, store, now).filter((k) => k.id !== id);
  writeJson(store, key, next);
  notify('kladder');
  return next;
}

// ── Muted threads [4d0a7c4c] ───────────────────────────────────────────

export const mutedKey = (schoolId: string, studentId: string | null | undefined) =>
  `bl-beskeder-muted-v1:${scope(schoolId, studentId)}`;

export function getMutedIds(key: string, store: LocalStore | null = defaultStore()): Set<string> {
  const list = readJson<unknown[]>(store, key, []);
  return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
}

export function setMuted(key: string, threadId: string, muted: boolean, store: LocalStore | null = defaultStore()): Set<string> {
  const ids = getMutedIds(key, store);
  if (muted) ids.add(threadId);
  else ids.delete(threadId);
  writeJson(store, key, Array.from(ids).slice(-500));
  notify('muted');
  return ids;
}

/**
 * Muted threads that are currently unread, as last seen in a message list.
 * The unread badge subtracts them (Lectio's own "N ulæste" counts them).
 */
export const mutedUnreadKey = (schoolId: string) => `bl-beskeder-muted-unread-v1:${schoolId}`;

export function recordMutedUnread(
  schoolId: string,
  threads: ReadonlyArray<{ threadId: string; isUnread: boolean }>,
  muted: ReadonlySet<string>,
  store: LocalStore | null = defaultStore(),
): void {
  const key = mutedUnreadKey(schoolId);
  const known = new Set(readJson<string[]>(store, key, []));
  for (const thread of threads) {
    if (thread.isUnread && muted.has(thread.threadId)) known.add(thread.threadId);
    else known.delete(thread.threadId);
  }
  for (const id of Array.from(known)) if (!muted.has(id)) known.delete(id);
  writeJson(store, key, Array.from(known).slice(-200));
}

export function mutedUnreadCount(schoolId: string, store: LocalStore | null = defaultStore()): number {
  const list = readJson<unknown[]>(store, mutedUnreadKey(schoolId), []);
  return Array.isArray(list) ? list.filter((id) => typeof id === 'string').length : 0;
}
