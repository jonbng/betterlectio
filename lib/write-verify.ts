// ── Write safety (Batch 3) ──────────────────────────────────────────────
//
// A Lectio write (message, reply, hand-in, absence reason, document action)
// whose POST timed out or came back unreadable may still have landed. We never
// re-send it blindly: we re-read Lectio's page state and look for the change.
// Everything here is pure (no network) so it can be unit-tested with
// simulated pages; the callers do the re-reading.

import { extractLectioError } from './lectio-error-popup';

/** What re-reading Lectio told us about a write. */
export type WriteOutcome =
  /** The change is visible in Lectio. */
  | 'landed'
  /** Lectio was re-read (or rejected the write) and the change is not there. */
  | 'not_landed'
  /** Lectio could not be re-read: the write may or may not have landed. */
  | 'unknown';

/**
 * Thrown when a write was sent but no trustworthy answer came back (iframe
 * timeout, browser error page). Callers must verify before offering a retry.
 */
export class WriteOutcomeUnknownError extends Error {
  readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    this.name = 'WriteOutcomeUnknownError';
    this.reason = reason;
  }
}

export function isWriteOutcomeUnknown(err: unknown): boolean {
  return err instanceof WriteOutcomeUnknownError
    || (err instanceof Error && (err.name === 'WriteOutcomeUnknownError' || err.message === 'Submission timeout'));
}

// ── Text matching ──────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#039;': "'", '&nbsp;': ' ', '&#160;': ' ',
};

/** Visible text of a small HTML fragment (no DOM needed). */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#039|#160);/g, (m) => ENTITIES[m] ?? m);
}

/** Lower-cased, whitespace-collapsed text with BB-code tags removed. */
export function normalizeWriteText(text: string): string {
  return text
    .replace(/ /g, ' ')
    .replace(/\[\/?[a-zA-Z*]+(?:=[^\]]*)?\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const SNIPPET_LENGTH = 40;

/** First non-blank line of what the user typed, normalized and capped. */
export function writeSnippet(body: string): string {
  for (const line of body.replace(/<br\s*\/?>/gi, '\n').split(/\r?\n/)) {
    const n = normalizeWriteText(htmlToText(line));
    if (n) return n.slice(0, SNIPPET_LENGTH);
  }
  return '';
}

function countContentMatches(messages: ReadonlyArray<{ content: string }>, body: string): number {
  const needle = writeSnippet(body);
  if (!needle) return 0;
  return messages.filter((m) => normalizeWriteText(htmlToText(m.content)).includes(needle)).length;
}

/**
 * Did a reply land? Compares against the messages the user saw before
 * sending, so repeating an earlier message ("ok") is not mistaken for it.
 */
export function replyLanded(
  before: ReadonlyArray<{ content: string }>,
  after: ReadonlyArray<{ content: string }>,
  body: string,
): boolean {
  if (!writeSnippet(body)) return after.length > before.length;
  return countContentMatches(after, body) > countContentMatches(before, body);
}

/**
 * Lectio's message list shows a bare "HH:mm" for threads changed today
 * ("fr 12:07" this week, "sø 06/12" older). Returns that moment today.
 */
export function todayTimeFromListDate(dateText: string, reference: Date): Date | null {
  const m = dateText.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  const d = new Date(reference);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const CLOCK_SLACK_MS = 5 * 60_000;

/**
 * Did a new message land? A "Sendte beskeder" thread with the same subject
 * that Lectio lists as changed today, no earlier than the send attempt.
 */
export function composeLanded(
  sentThreads: ReadonlyArray<{ subject: string; dateText: string }>,
  subject: string,
  sendStartedAt: Date,
): boolean {
  const wanted = normalizeWriteText(subject);
  if (!wanted) return false;
  return sentThreads.some((t) => {
    if (normalizeWriteText(t.subject) !== wanted) return false;
    const changed = todayTimeFromListDate(t.dateText, sendStartedAt);
    return !!changed && changed.getTime() >= sendStartedAt.getTime() - CLOCK_SLACK_MS;
  });
}

// ── Assignment hand-in ─────────────────────────────────────────────────

export interface HandInEntry {
  timestamp: string;
  user: string;
  isTeacher: boolean;
  comment: string;
  documentName: string;
}

function entryKey(e: HandInEntry): string {
  return [e.timestamp, e.user, e.comment.trim(), e.documentName].join('\u0001');
}

/** Entries present after but not before (multiset difference). */
export function newHandInEntries<T extends HandInEntry>(before: readonly HandInEntry[], after: readonly T[]): T[] {
  const remaining = new Map<string, number>();
  for (const e of before) remaining.set(entryKey(e), (remaining.get(entryKey(e)) ?? 0) + 1);
  const added: T[] = [];
  for (const e of after) {
    const k = entryKey(e);
    const left = remaining.get(k) ?? 0;
    if (left > 0) remaining.set(k, left - 1);
    else added.push(e);
  }
  return added;
}

function sameFileName(a: string, b: string): boolean {
  const n = (s: string) => s.normalize('NFC').trim().toLowerCase();
  return n(a) === n(b);
}

/**
 * Did a file hand-in land? Only a NEW student entry with a document counts —
 * an older entry that happens to carry a document is not proof of this upload.
 * Lectio may rewrite the filename (sanitizing, mojibake repair), so a new own
 * document entry is accepted even when the name differs (see
 * `handInMatchesName` for the exact-match check).
 */
export function handInLanded(
  before: readonly HandInEntry[],
  after: readonly HandInEntry[],
): boolean {
  return newHandInEntries(before, after).some((e) => !e.isTeacher && !!e.documentName);
}

/** True when a new own entry carries exactly this filename. */
export function handInMatchesName(
  before: readonly HandInEntry[],
  after: readonly HandInEntry[],
  uploadedFilename: string,
): boolean {
  return newHandInEntries(before, after)
    .some((e) => !e.isTeacher && sameFileName(e.documentName, uploadedFilename));
}

/** Did a comment-only entry land? Must be a new entry with that comment. */
export function commentLanded(before: readonly HandInEntry[], after: readonly HandInEntry[], comment: string): boolean {
  const wanted = normalizeWriteText(comment);
  return newHandInEntries(before, after)
    .some((e) => !e.isTeacher && normalizeWriteText(e.comment) === wanted);
}

// ── ASP.NET responses ──────────────────────────────────────────────────

/**
 * The validation/error message Lectio rendered in answer to a postback, if
 * any. An HTTP 200 alone does not mean ASP.NET accepted the form.
 */
export function findPostbackError(doc: Document): string | null {
  const lectioError = extractLectioError(doc);
  if (lectioError) return lectioError.body || lectioError.title || 'Lectio error';

  const summary = doc.querySelector('.validation-summary-errors, .field-validation-error');
  if (summary) return summary.textContent?.trim() || 'Validation error';

  // Server-side failed ASP.NET validators render visible red spans; passing
  // ones are hidden (visibility:hidden / display:none).
  for (const span of doc.querySelectorAll<HTMLElement>('span[id*="Validator"], span[id$="_rfv"], span[id$="_cv"]')) {
    const style = (span.getAttribute('style') || '').replace(/\s+/g, '').toLowerCase();
    if (style.includes('visibility:hidden') || style.includes('display:none')) continue;
    const text = span.textContent?.trim();
    if (text) return text;
  }

  const bodyText = doc.body?.textContent?.toLowerCase() ?? '';
  if (bodyText.includes('fejlhandled.aspx')) return 'Lectio error page';
  return null;
}

/** Normalize a form value the way Lectio round-trips it (CRLF, outer space). */
export function normalizeFormValue(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
}
