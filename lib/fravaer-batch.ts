// ── One absence cause for several registrations ────────────────────────
//
// Lectio has no bulk endpoint: each registration has its own
// fravaer_aarsag.aspx form. A batch is therefore the single-registration
// write (`submitEditReason`, unchanged, with its own verification) run once
// per registration, strictly one at a time:
//
//   • never in parallel (a module-level lock refuses a second batch),
//   • never retried automatically,
//   • stopped at the first unknown outcome: a save that may or may not have
//     landed must be checked by the student before anything else is sent.
//
// The sequencing takes an injected write function so it is unit-tested
// without Lectio (lib/fravaer-batch.test.ts).

import type { WriteOutcome } from './write-verify';
import {
  absenceReasonMatches,
  fetchEditFormData,
  submitEditReason,
  type FravaerEditFormData,
  type FravaerRecord,
} from './fravaer-parse';

export type BatchItemOutcome =
  /** Saved and verified by re-reading Lectio. */
  | 'landed'
  /** Lectio answered and the cause is definitely not saved. */
  | 'not_landed'
  /** Nothing was sent for this registration (form unreadable, cause missing, …). */
  | 'not_sent'
  /** May or may not have been saved: the batch stops here. */
  | 'unknown';

export type BatchSkipReason =
  /** The registration's form could not be read. */
  | 'form_unavailable'
  /** The chosen cause is not offered for this registration. */
  | 'cause_unavailable'
  /** The registration already has another cause (set elsewhere meanwhile). */
  | 'has_other_cause';

export interface BatchWriteResult {
  outcome: BatchItemOutcome;
  reason?: BatchSkipReason;
}

export type BatchWrite<T> = (item: T, index: number) => Promise<BatchItemOutcome | BatchWriteResult>;

export interface BatchItemResult<T> {
  item: T;
  outcome: BatchItemOutcome;
  reason?: BatchSkipReason;
}

export interface BatchProgress<T> {
  /** 0-based index of the item being saved now. */
  index: number;
  total: number;
  item: T;
}

export interface BatchResult<T> {
  /** Every item that was tried, in order. */
  results: BatchItemResult<T>[];
  landed: T[];
  /** Definitely not saved (`not_landed` or `not_sent`). */
  failed: BatchItemResult<T>[];
  /** The item whose outcome is unknown; the batch stopped after it. */
  unknown: T | null;
  /** Items never tried (after an unknown outcome or a stop request). */
  notTried: T[];
  /** True when the student asked to stop before the end. */
  stoppedByUser: boolean;
}

export interface BatchOptions<T> {
  onProgress?: (progress: BatchProgress<T>) => void;
  onItemDone?: (result: BatchItemResult<T>, index: number) => void;
  /** Checked between items; true = stop before the next one. */
  shouldStop?: () => boolean;
}

export class BatchAlreadyRunningError extends Error {
  constructor() {
    super('A batch is already running');
    this.name = 'BatchAlreadyRunningError';
  }
}

let running = false;

/** True while a batch is saving. */
export function isBatchRunning(): boolean {
  return running;
}

function normalize(result: BatchItemOutcome | BatchWriteResult): BatchWriteResult {
  return typeof result === 'string' ? { outcome: result } : result;
}

/**
 * Run `write` for each item, one at a time, awaiting each before the next.
 * A thrown error counts as `unknown` (a request may have been sent).
 */
export async function runSequentialBatch<T>(
  items: readonly T[],
  write: BatchWrite<T>,
  options: BatchOptions<T> = {},
): Promise<BatchResult<T>> {
  if (running) throw new BatchAlreadyRunningError();
  running = true;
  const results: BatchItemResult<T>[] = [];
  let unknown: T | null = null;
  let stoppedByUser = false;
  let next = 0;
  try {
    for (; next < items.length; next++) {
      if (next > 0 && options.shouldStop?.()) {
        stoppedByUser = true;
        break;
      }
      const item = items[next];
      options.onProgress?.({ index: next, total: items.length, item });
      let result: BatchWriteResult;
      try {
        result = normalize(await write(item, next));
      } catch {
        result = { outcome: 'unknown' };
      }
      const itemResult: BatchItemResult<T> = { item, ...result };
      results.push(itemResult);
      options.onItemDone?.(itemResult, next);
      if (result.outcome === 'unknown') {
        unknown = item;
        next++;
        break;
      }
    }
  } finally {
    running = false;
  }
  return {
    results,
    landed: results.filter((r) => r.outcome === 'landed').map((r) => r.item),
    failed: results.filter((r) => r.outcome === 'not_landed' || r.outcome === 'not_sent'),
    unknown,
    notTried: items.slice(next),
    stoppedByUser,
  };
}

// ── The absence-cause writer ───────────────────────────────────────────

export interface CauseChoice {
  /** The option value from Lectio's cause dropdown. */
  value: string;
  /** Its visible text ("Sygdom"); used when another form has another value. */
  label: string;
  note: string;
}

export interface CauseWriterDeps {
  fetchForm: (editUrl: string) => Promise<FravaerEditFormData | null>;
  submit: (form: FravaerEditFormData, aarsag: string, note: string) => Promise<WriteOutcome>;
}

const defaultDeps: CauseWriterDeps = {
  fetchForm: fetchEditFormData,
  submit: submitEditReason,
};

function sameText(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase('da') === b.trim().toLocaleLowerCase('da');
}

/**
 * The per-registration write for a batch: read that registration's own form
 * (its ViewState, its causes), then save through the existing single-save
 * path, which verifies by re-reading the form. Nothing is sent when the form
 * can't be read, the cause isn't offered, or another cause is already there.
 */
export function createCauseWriter(
  choice: CauseChoice,
  deps: CauseWriterDeps = defaultDeps,
): BatchWrite<FravaerRecord> {
  return async (record) => {
    if (!record.editUrl) return { outcome: 'not_sent', reason: 'form_unavailable' };
    const form = await deps.fetchForm(record.editUrl);
    if (!form || form.availableAarsager.length === 0) return { outcome: 'not_sent', reason: 'form_unavailable' };

    const option = form.availableAarsager.find((o) => o.value === choice.value && o.value !== '')
      ?? form.availableAarsager.find((o) => o.value !== '' && sameText(o.label, choice.label));
    if (!option) return { outcome: 'not_sent', reason: 'cause_unavailable' };

    if (form.currentAarsag && form.currentAarsag !== option.value) {
      return { outcome: 'not_sent', reason: 'has_other_cause' };
    }
    // Already saved like this (e.g. an earlier attempt landed): nothing to send.
    if (absenceReasonMatches(form, option.value, choice.note)) {
      return { outcome: 'landed' };
    }
    return { outcome: await deps.submit(form, option.value, choice.note) };
  };
}

// ── Labels ─────────────────────────────────────────────────────────────

/** "12/12 (2. modul)" — how a registration is named in the result list. */
export function batchItemLabel(record: Pick<FravaerRecord, 'dateISO' | 'date' | 'uge' | 'module'>): string {
  let day = '';
  const iso = record.dateISO.match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (iso) {
    day = `${Number(iso[2])}/${Number(iso[1])}`;
  } else {
    day = record.date.match(/\d{1,2}\/\d{1,2}/)?.[0] ?? (record.date || record.uge || '').trim();
  }
  const module = record.module.trim();
  if (day && module) return `${day} (${module})`;
  return day || module;
}

/** Oldest first, so the result list reads like a calendar. */
export function sortByDate<T extends Pick<FravaerRecord, 'dateISO' | 'module'>>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.dateISO !== b.dateISO) return a.dateISO.localeCompare(b.dateISO);
    return a.module.localeCompare(b.module, 'da', { numeric: true });
  });
}
