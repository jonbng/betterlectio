// ── Beskeder outbox: the double-send guard (spec 7.1) ───────────────────
//
// Before the POST of a reply or a new message we write an entry to
// localStorage (per school + student). It survives reloads and closed tabs, so
// a send whose answer never arrived is remembered: the next Send of the same
// content first re-reads Lectio (the thread, or Sendte beskeder) instead of
// posting a duplicate. Nothing here ever posts or retries on its own.
//
// Only a normalized subject and a short hash of the body are stored, never
// the message text itself.

import { normalizeWriteText } from './write-verify';

export type OutboxKind = 'reply' | 'new';
export type OutboxState = 'sending' | 'unknown' | 'sent';

export interface OutboxEntry {
  id: string;
  kind: OutboxKind;
  /** Reply: the Lectio thread id. */
  threadId?: string | null;
  subjectNorm: string;
  bodyHash: string;
  startedAt: number;
  state: OutboxState;
  /** When the entry became `sent` or `unknown`. */
  settledAt?: number;
  /** Reply: messages in the thread before the send (for the landed check). */
  beforeCount?: number;
  /** `unknown` entries are verified once automatically on the next visit. */
  autoVerified?: boolean;
}

export interface OutboxStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A `sending` entry older than this is treated as `unknown` on load. */
export const SENDING_STALE_MS = 60_000;
/** A confirmed send is remembered this long, then pruned. */
export const SENT_KEEP_MS = 10 * 60_000;
/** Within this window an unverifiable send asks before sending again. */
export const ASK_WINDOW_MS = 2 * 60_000;
/** Unknown entries are dropped after a day (the user has seen the warning). */
export const UNKNOWN_KEEP_MS = 24 * 60 * 60_000;
const MAX_ENTRIES = 30;

export function outboxKey(schoolId: string, studentId: string | null | undefined): string {
  return `bl-beskeder-outbox:${schoolId}:${studentId || 'anon'}`;
}

/** "Re: Re:  Hej " → "hej". */
export function normalizeSubject(subject: string): string {
  return subject
    .replace(/^(\s*(re|sv|fw|vs)\s*:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** FNV-1a over the normalized body text (BBCode and whitespace ignored). */
export function hashBody(body: string): string {
  const text = normalizeWriteText(body);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

function isEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string'
    && (v.kind === 'reply' || v.kind === 'new')
    && typeof v.subjectNorm === 'string'
    && typeof v.bodyHash === 'string'
    && typeof v.startedAt === 'number'
    && (v.state === 'sending' || v.state === 'unknown' || v.state === 'sent');
}

function read(store: OutboxStore, key: string): OutboxEntry[] {
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

function write(store: OutboxStore, key: string, entries: OutboxEntry[]): void {
  try {
    if (entries.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // Without storage the in-memory UI guards still apply.
  }
}

/**
 * Normalize on load: stale `sending` → `unknown`, old `sent`/`unknown` pruned.
 * Returns the entries now in the store.
 */
export function loadOutbox(store: OutboxStore, key: string, now: number = Date.now()): OutboxEntry[] {
  const before = read(store, key);
  let changed = false;
  const next: OutboxEntry[] = [];
  for (const entry of before) {
    if (entry.state === 'sending' && now - entry.startedAt > SENDING_STALE_MS) {
      next.push({ ...entry, state: 'unknown', settledAt: now });
      changed = true;
      continue;
    }
    if (entry.state === 'sent' && now - (entry.settledAt ?? entry.startedAt) > SENT_KEEP_MS) {
      changed = true;
      continue;
    }
    if (entry.state === 'unknown' && now - (entry.settledAt ?? entry.startedAt) > UNKNOWN_KEEP_MS) {
      changed = true;
      continue;
    }
    next.push(entry);
  }
  if (changed) write(store, key, next);
  return next;
}

export interface OutboxContent {
  kind: OutboxKind;
  threadId?: string | null;
  subject: string;
  body: string;
}

function matches(entry: OutboxEntry, content: OutboxContent): boolean {
  if (entry.kind !== content.kind) return false;
  if (entry.bodyHash !== hashBody(content.body)) return false;
  if (content.kind === 'reply') {
    return !!entry.threadId && entry.threadId === (content.threadId ?? null);
  }
  return entry.subjectNorm === normalizeSubject(content.subject);
}

/** The newest `sending`/`unknown` entry for the same content, if any. */
export function findPending(entries: readonly OutboxEntry[], content: OutboxContent): OutboxEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if ((entry.state === 'sending' || entry.state === 'unknown') && matches(entry, content)) return entry;
  }
  return null;
}

/** The newest entry already confirmed `sent` for the same content, if any. */
export function findSent(entries: readonly OutboxEntry[], content: OutboxContent): OutboxEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.state === 'sent' && matches(entry, content)) return entry;
  }
  return null;
}

let counter = 0;

/** Record a send that is about to be posted. */
export function beginSend(
  store: OutboxStore,
  key: string,
  content: OutboxContent & { beforeCount?: number },
  now: number = Date.now(),
): OutboxEntry {
  counter += 1;
  const entry: OutboxEntry = {
    id: `${now.toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind: content.kind,
    threadId: content.threadId ?? null,
    subjectNorm: normalizeSubject(content.subject),
    bodyHash: hashBody(content.body),
    startedAt: now,
    state: 'sending',
    beforeCount: content.beforeCount,
  };
  // A new attempt replaces older pending entries of the same content.
  const rest = read(store, key).filter((e) => !(e.state !== 'sent' && matches(e, content)));
  write(store, key, [...rest, entry]);
  return entry;
}

export type SettleOutcome = 'sent' | 'unknown' | 'failed';

/** Confirmed (`sent`), unconfirmed (`unknown`) or confirmed not sent (`failed`: removed). */
export function settleSend(
  store: OutboxStore,
  key: string,
  id: string,
  outcome: SettleOutcome,
  now: number = Date.now(),
): void {
  const entries = read(store, key);
  const next: OutboxEntry[] = [];
  for (const entry of entries) {
    if (entry.id !== id) {
      next.push(entry);
      continue;
    }
    if (outcome === 'failed') continue;
    next.push({ ...entry, state: outcome, settledAt: now });
  }
  write(store, key, next);
}

/** Mark that an `unknown` entry got its one automatic verification. */
export function markAutoVerified(store: OutboxStore, key: string, id: string): void {
  const entries = read(store, key);
  write(store, key, entries.map((e) => (e.id === id ? { ...e, autoVerified: true } : e)));
}

/**
 * What a Send must do first.
 * - `send`: nothing pending for this content.
 * - `verify`: a send of this content is `sending`/`unknown`; re-read Lectio first.
 * - `already_sent`: the same content was confirmed sent minutes ago.
 */
export type PreSendDecision =
  | { action: 'send' }
  | { action: 'verify'; entry: OutboxEntry }
  | { action: 'already_sent'; entry: OutboxEntry };

export function decideBeforeSend(entries: readonly OutboxEntry[], content: OutboxContent): PreSendDecision {
  const pending = findPending(entries, content);
  if (pending) return { action: 'verify', entry: pending };
  const sent = findSent(entries, content);
  if (sent) return { action: 'already_sent', entry: sent };
  return { action: 'send' };
}

/**
 * After the verification re-read:
 * - landed → `already_sent` (mark the entry sent);
 * - not there and the entry is young, or Lectio could not be read → `ask`
 *   ("Vi er ikke sikre…" with [Tjek igen] [Send alligevel]);
 * - not there and old enough → `send`.
 */
export type VerifyDecision = 'already_sent' | 'ask' | 'send';

export function decideAfterVerify(
  entry: OutboxEntry,
  verified: 'landed' | 'not_landed' | 'unknown',
  now: number = Date.now(),
): VerifyDecision {
  if (verified === 'landed') return 'already_sent';
  if (verified === 'unknown') return 'ask';
  return now - entry.startedAt < ASK_WINDOW_MS ? 'ask' : 'send';
}

/** `unknown` entries that still need their one automatic check this visit. */
export function entriesToAutoVerify(entries: readonly OutboxEntry[]): OutboxEntry[] {
  return entries.filter((e) => e.state === 'unknown' && !e.autoVerified);
}

// ── In-memory send gate (UI guards) ────────────────────────────────────

/** Clicks within this window of the previous attempt are ignored. */
export const CLICK_DEBOUNCE_MS = 1_000;

/**
 * One write per tab, clicks ignored within 1 s, nothing while a send is
 * settling. `tryAcquire` returns a release function or null.
 */
export class SendGate {
  private busy = false;
  private lastAttempt = -Infinity;

  constructor(private readonly clock: () => number = Date.now) {}

  get locked(): boolean {
    return this.busy;
  }

  tryAcquire(): (() => void) | null {
    const now = this.clock();
    if (this.busy) return null;
    if (now - this.lastAttempt < CLICK_DEBOUNCE_MS) return null;
    this.lastAttempt = now;
    this.busy = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.busy = false;
    };
  }
}

/** The tab-wide gate shared by every composer (one write in flight per tab). */
export const tabSendGate = new SendGate();
