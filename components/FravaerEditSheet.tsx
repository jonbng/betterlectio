import { useState, useEffect, useCallback, useMemo, useRef } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import {
  X,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Save,
  Clock,
  Edit3,
  ExternalLink,
  HelpCircle,
  Circle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from '@/lib/i18n';
import {
  type FravaerRecord,
  type FravaerEditFormData,
  fetchEditFormData,
  submitEditReason,
} from '@/lib/fravaer-parse';
import { getHoldHue, getHoldDisplayName } from '@/lib/hold-mapping';
import { keyEventRoot } from '@/lib/key-events';
import { draftContext, useDraft } from '@/lib/use-draft';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import {
  batchItemLabel,
  createCauseWriter,
  runSequentialBatch,
  sortByDate,
  type BatchItemResult,
  type BatchResult,
} from '@/lib/fravaer-batch';
import { absenceRecordKey } from '@/lib/fravaer-parse';
import { cn } from '@/lib/utils';

// ── Types ──────────────────────────────────────────────────────────────

interface FravaerEditSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  record: FravaerRecord | null;
  onSaved: () => void;
}

// ── Component ──────────────────────────────────────────────────────────

export function FravaerEditSheet({ open, onOpenChange, record, onSaved }: FravaerEditSheetProps) {
  const { t } = useTranslation();
  const [formData, setFormData] = useState<FravaerEditFormData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedAarsag, setSelectedAarsag] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /** editUrl `formData` was fetched for: the draft only binds to its own record. */
  const [formFor, setFormFor] = useState<string | null>(null);

  // Reason draft autosave per absence record (survives session-expiry reloads).
  // Baseline = the form as Lectio returned it, so a draft that did land (the
  // form now shows it) or one written against an older form state is dropped.
  const draftBaseline = useMemo(
    () => ({ aarsag: formData?.currentAarsag ?? '', note: formData?.currentNote ?? '' }),
    [formData],
  );
  const reasonDraft = useDraft({
    context: record?.editUrl ? draftContext('fravaer', record.editUrl) : null,
    fields: { aarsag: selectedAarsag, note },
    baseline: draftBaseline,
    enabled: open && !!formData && !loading && !error && formFor === record?.editUrl,
    onRestore: (fields) => {
      if (formData?.availableAarsager.some((opt) => opt.value === fields.aarsag)) {
        setSelectedAarsag(fields.aarsag ?? '');
      }
      setNote(fields.note ?? '');
    },
  });

  // Load form data when opened
  useEffect(() => {
    if (!open || !record?.editUrl) return;

    setFormData(null);
    setError(null);
    setLoading(true);

    fetchEditFormData(record.editUrl)
      .then(data => {
        if (data) {
          setFormData(data);
          setFormFor(record.editUrl);
          setSelectedAarsag(data.currentAarsag);
          setNote(data.currentNote);
        } else {
          setError(t('fravaerEditSheet.fetchError'));
        }
      })
      .catch(() => {
        setError(t('fravaerEditSheet.genericError'));
      })
      .finally(() => setLoading(false));
  }, [open, record?.editUrl]);

  // Escape key
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    keyEventRoot().addEventListener('keydown', handleKey);
    return () => keyEventRoot().removeEventListener('keydown', handleKey);
  }, [open, onOpenChange]);

  const handleSubmit = useCallback(async () => {
    if (!formData) return;

    setSubmitting(true);
    try {
      const outcome = await submitEditReason(formData, selectedAarsag, note);
      if (outcome === 'landed') {
        void reasonDraft.clear();
        toast.success(t('fravaerEditSheet.success'));
        onOpenChange(false);
        onSaved();
      } else if (outcome === 'unknown') {
        // May have been saved: refresh the list so the real state is shown.
        toast.warning(t('fravaerEditSheet.maybeSaved'));
        reasonDraft.markMaybeSent();
        onSaved();
      } else {
        toast.error(t('fravaerEditSheet.saveError'));
      }
    } catch {
      toast.error(t('fravaerEditSheet.submitError'));
    } finally {
      setSubmitting(false);
    }
  }, [formData, selectedAarsag, note, onOpenChange, onSaved, reasonDraft.clear, reasonDraft.markMaybeSent]);

  if (!open) return null;

  const holdHue = record?.hold ? getHoldHue(record.hold) : 200;
  const holdName = record?.hold ? getHoldDisplayName(record.hold) : '';

  const dialogContent = (
    <div className="fixed inset-0 z-220">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-[oklch(0_0_0/0.45)] backdrop-blur-[2px]"
        onClick={() => onOpenChange(false)}
        aria-hidden="true"
      />

      {/* Modal */}
      <div
        className="absolute left-1/2 top-1/2 w-[min(96vw,520px)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-popover shadow-xl"
        role="dialog"
        aria-modal="true"
        aria-label={t('fravaerEditSheet.title')}
      >
        {/* Close button */}
        <button
          className="absolute right-3 top-3 inline-flex size-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground"
          onClick={() => onOpenChange(false)}
          aria-label={t('fravaerEditSheet.ariaClose')}
        >
          <X size={18} />
        </button>

        {/* Header */}
        <div className="border-b border-border px-5 py-4">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
            <Edit3 size={18} />
            {t('fravaerEditSheet.title')}
          </h2>
          {record && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Clock size={14} />
                {record.date || record.uge}
                {record.module && ` — ${record.module}`}
              </span>
              {holdName && (
                <span
                  className="hold-pill-dynamic rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ '--hold-hue': holdHue } as any}
                >
                  {holdName}
                </span>
              )}
              {record.teacher && (
                <span>{record.teacher}</span>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="space-y-3 px-5 py-4">
          {loading && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 size={20} className="animate-spin" />
              <span>{t('fravaerEditSheet.loadingForm')}</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <AlertTriangle size={24} />
              <p className="mt-2">{error}</p>
              <button
                className="mt-3 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
                onClick={() => {
                  if (record?.editUrl) {
                    setError(null);
                    setLoading(true);
                    fetchEditFormData(record.editUrl)
                      .then(data => {
                        if (data) {
                          setFormData(data);
                          setFormFor(record.editUrl);
                          setSelectedAarsag(data.currentAarsag);
                          setNote(data.currentNote);
                        } else {
                          setError(t('fravaerEditSheet.fetchError'));
                        }
                      })
                      .catch(() => setError(t('fravaerEditSheet.genericError')))
                      .finally(() => setLoading(false));
                  }
                }}
              >
                {t('fravaerEditSheet.retry')}
              </button>
            </div>
          )}

          {formData && !loading && !error && (
            <div className="space-y-3">
              <DraftRestoredNotice draft={reasonDraft} />
              {/* Reason select */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" htmlFor="fravaer-aarsag">
                  {t('fravaerEditSheet.labelReason')}
                </label>
                <select
                  id="fravaer-aarsag"
                  className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [color-scheme:light] dark:[color-scheme:dark]"
                  value={selectedAarsag}
                  onChange={(e) => setSelectedAarsag((e.target as HTMLSelectElement).value)}
                  disabled={submitting}
                >
                  {formData.availableAarsager.map(opt => (
                    <option className="bg-popover text-popover-foreground" key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Note input */}
              <div className="mt-3 space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" htmlFor="fravaer-note">
                  {t('fravaerEditSheet.labelNote')}
                </label>
                <input
                  id="fravaer-note"
                  type="text"
                  className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                  value={note}
                  onInput={(e) => setNote((e.target as HTMLInputElement).value)}
                  placeholder={t('fravaerEditSheet.notePlaceholder')}
                  disabled={submitting}
                />
              </div>

              {/* Current reason display (if set) */}
              {record?.aarsag && (
                <div className="mt-3 rounded-md border border-border bg-muted/30 p-3 text-sm">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('fravaerEditSheet.currentReason')}</span>
                  <span className="mt-1 block font-medium text-foreground">{record.aarsag}</span>
                  {record.note && (
                    <span className="mt-1 block text-xs text-muted-foreground">{record.note}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {formData && !error && (
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            <button
              className="rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('fravaerEditSheet.cancel')}
            </button>
            <button
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              onClick={handleSubmit}
              disabled={submitting}
            >
              {submitting ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Save size={15} />
              )}
              {submitting ? t('fravaerEditSheet.saving') : t('fravaerEditSheet.save')}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  const portalTarget = document.getElementById('il-root') || document.body;
  return createPortal(dialogContent, portalTarget);
}

// ── One cause for several registrations ────────────────────────────────

interface FravaerBatchSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selected registrations (all without a cause, all with an edit link). */
  records: FravaerRecord[];
  /** Called once when a batch has finished (any outcome). */
  onFinished: (result: BatchResult<FravaerRecord>) => void;
}

type BatchStep = 'form' | 'confirm' | 'running' | 'done';
type ItemState = 'pending' | 'saving' | BatchItemResult<FravaerRecord>['outcome'];

/**
 * Same cause + optional comment for several registrations. The causes come
 * from the first registration's own form (a GET); the save runs through
 * lib/fravaer-batch.ts: one registration at a time with the single-save
 * function and its verification, stopping at the first unknown outcome.
 */
export function FravaerBatchSheet({ open, onOpenChange, records, onFinished }: FravaerBatchSheetProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<BatchStep>('form');
  const [options, setOptions] = useState<Array<{ value: string; label: string }> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cause, setCause] = useState('');
  const [note, setNote] = useState('');
  const [current, setCurrent] = useState(0);
  const [states, setStates] = useState<Record<string, ItemState>>({});
  const [result, setResult] = useState<BatchResult<FravaerRecord> | null>(null);
  const [stopRequested, setStopRequested] = useState(false);
  const stopRef = useRef(false);

  // Frozen when the sheet opens: the selection can't change under a running batch.
  const [items, setItems] = useState<FravaerRecord[]>([]);
  const running = step === 'running';

  const loadOptions = useCallback((first: FravaerRecord | undefined) => {
    if (!first?.editUrl) {
      setError(t('fravaerBatch.loadError'));
      return;
    }
    setError(null);
    setLoading(true);
    fetchEditFormData(first.editUrl)
      .then((form) => {
        const offered = form?.availableAarsager.filter((o) => o.value !== '' && o.label !== '') ?? [];
        if (offered.length === 0) setError(t('fravaerBatch.loadError'));
        else setOptions(offered);
      })
      .catch(() => setError(t('fravaerBatch.loadError')))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    if (!open) return;
    const sorted = sortByDate(records.filter((r) => !!r.editUrl));
    setItems(sorted);
    setStep('form');
    setOptions(null);
    setCause('');
    setNote('');
    setCurrent(0);
    setStates({});
    setResult(null);
    setStopRequested(false);
    stopRef.current = false;
    loadOptions(sorted[0]);
    // Only when the sheet opens; `records` is the selection at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = useCallback(() => {
    if (running) return; // never leave a batch half-way unseen
    onOpenChange(false);
  }, [running, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    keyEventRoot().addEventListener('keydown', handleKey);
    return () => keyEventRoot().removeEventListener('keydown', handleKey);
  }, [open, close]);

  // Leaving the page mid-batch would hide which registrations were saved.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const causeLabel = options?.find((o) => o.value === cause)?.label ?? cause;

  const start = useCallback(async () => {
    if (!cause || items.length === 0) return;
    setStep('running');
    setStates(Object.fromEntries(items.map((r) => [absenceRecordKey(r), 'pending' as ItemState])));
    const write = createCauseWriter({ value: cause, label: causeLabel, note: note.trim() });
    let outcome: BatchResult<FravaerRecord>;
    try {
      outcome = await runSequentialBatch(items, write, {
        onProgress: ({ index, item }) => {
          setCurrent(index);
          setStates((prev) => ({ ...prev, [absenceRecordKey(item)]: 'saving' }));
        },
        onItemDone: (r) => setStates((prev) => ({ ...prev, [absenceRecordKey(r.item)]: r.outcome })),
        shouldStop: () => stopRef.current,
      });
    } catch {
      // Another batch is running (a second tab of this page): nothing was sent here.
      outcome = { results: [], landed: [], failed: [], unknown: null, notTried: items, stoppedByUser: false };
    }
    setResult(outcome);
    onFinished(outcome);
    const allSaved = outcome.landed.length === items.length;
    if (allSaved) {
      toast.success(t('fravaerBatch.doneAll', { n: String(items.length) }));
      onOpenChange(false);
    } else {
      setStep('done');
    }
  }, [cause, causeLabel, note, items, onFinished, onOpenChange, t]);

  if (!open) return null;

  const n = String(items.length);
  const selectClass = 'h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [color-scheme:light] dark:[color-scheme:dark]';

  const dialogContent = (
    <div className="fixed inset-0 z-220">
      <div
        className="absolute inset-0 bg-[oklch(0_0_0/0.45)] backdrop-blur-[2px]"
        onClick={close}
        aria-hidden="true"
      />
      <div
        className="absolute left-1/2 top-1/2 flex max-h-[calc(100dvh-2rem)] w-[min(96vw,520px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-popover shadow-xl"
        role="dialog"
        aria-modal="true"
        aria-label={t('fravaerBatch.sheetTitle', { n })}
      >
        {!running && (
          <button
            className="absolute right-3 top-3 inline-flex size-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground"
            onClick={close}
            aria-label={t('fravaerEditSheet.ariaClose')}
          >
            <X size={18} />
          </button>
        )}

        <div className="border-b border-border px-5 py-4 pr-14">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
            <Edit3 size={18} />
            {t('fravaerBatch.sheetTitle', { n })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('fravaerBatch.sheetSubtitle')}</p>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {step === 'form' && (
            <>
              {loading && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 size={18} className="animate-spin" />
                  <span>{t('fravaerEditSheet.loadingForm')}</span>
                </div>
              )}
              {error && !loading && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <p className="flex items-center gap-2"><AlertTriangle size={16} className="shrink-0" />{error}</p>
                  <button
                    className="mt-3 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
                    onClick={() => loadOptions(items[0])}
                  >
                    {t('fravaerEditSheet.retry')}
                  </button>
                </div>
              )}
              {options && !loading && !error && (
                <>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" htmlFor="fravaer-batch-aarsag">
                      {t('fravaerEditSheet.labelReason')}
                    </label>
                    <select
                      id="fravaer-batch-aarsag"
                      className={selectClass}
                      value={cause}
                      onChange={(e) => setCause((e.target as HTMLSelectElement).value)}
                    >
                      <option className="bg-popover text-popover-foreground" value="" disabled>
                        {t('fravaerBatch.chooseCause')}
                      </option>
                      {options.map((opt) => (
                        <option className="bg-popover text-popover-foreground" key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" htmlFor="fravaer-batch-note">
                      {t('fravaerEditSheet.labelNote')}
                    </label>
                    <input
                      id="fravaer-batch-note"
                      type="text"
                      maxLength={1000}
                      className={selectClass}
                      value={note}
                      onInput={(e) => setNote((e.target as HTMLInputElement).value)}
                      placeholder={t('fravaerEditSheet.notePlaceholder')}
                    />
                  </div>
                </>
              )}
              <BatchItemList items={items} states={states} />
            </>
          )}

          {step === 'confirm' && (
            <>
              <p className="text-balance text-base font-semibold text-foreground">
                {t('fravaerBatch.confirmTitle', { cause: causeLabel, n })}
              </p>
              {note.trim() && (
                <p className="text-sm text-muted-foreground">{t('fravaerBatch.confirmNote', { note: note.trim() })}</p>
              )}
              <p className="text-sm text-muted-foreground">{t('fravaerBatch.confirmHint')}</p>
              <BatchItemList items={items} states={states} />
            </>
          )}

          {running && (
            <>
              <div aria-live="polite" className="text-sm font-medium text-foreground">
                {t('fravaerBatch.progress', { current: String(current + 1), total: n })}
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{ width: `${(Object.values(states).filter((s) => s !== 'pending' && s !== 'saving').length / Math.max(items.length, 1)) * 100}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">{t('fravaerBatch.busy')}</p>
              <BatchItemList items={items} states={states} />
            </>
          )}

          {step === 'done' && result && (
            <BatchSummary result={result} total={items.length} />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          {step === 'form' && (
            <>
              <button
                className="rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
                onClick={close}
              >
                {t('fravaerEditSheet.cancel')}
              </button>
              <button
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                disabled={!cause || !options || loading}
                onClick={() => setStep('confirm')}
              >
                {t('fravaerBatch.continue')}
              </button>
            </>
          )}
          {step === 'confirm' && (
            <>
              <button
                className="rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
                onClick={() => setStep('form')}
              >
                {t('fravaerBatch.back')}
              </button>
              <button
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
                onClick={() => void start()}
              >
                <Save size={15} />
                {t('fravaerBatch.confirmYes')}
              </button>
            </>
          )}
          {running && (
            <button
              className="rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent disabled:opacity-60"
              disabled={stopRequested || current >= items.length - 1}
              onClick={() => { stopRef.current = true; setStopRequested(true); }}
            >
              {stopRequested ? t('fravaerBatch.stopping') : t('fravaerBatch.stop')}
            </button>
          )}
          {step === 'done' && (
            <button
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
              onClick={close}
            >
              {t('fravaerBatch.close')}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const portalTarget = document.getElementById('il-root') || document.body;
  return createPortal(dialogContent, portalTarget);
}

function BatchItemList({ items, states }: { items: FravaerRecord[]; states: Record<string, ItemState> }) {
  const { t } = useTranslation();
  return (
    <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
      {items.map((record) => {
        const state = states[absenceRecordKey(record)] ?? 'pending';
        const holdName = record.hold ? getHoldDisplayName(record.hold) : '';
        return (
          <li key={absenceRecordKey(record)} className="flex items-center gap-2.5 px-3 py-2 text-sm">
            <BatchStateIcon state={state} />
            <span className="font-medium tabular-nums text-foreground">{batchItemLabel(record)}</span>
            {holdName && <span className="truncate text-muted-foreground">{holdName}</span>}
            <span className="sr-only">{t(STATE_LABEL_KEYS[stateKey(state)])}</span>
          </li>
        );
      })}
    </ul>
  );
}

const STATE_LABEL_KEYS = {
  pending: 'fravaerBatch.statePending',
  saving: 'fravaerBatch.stateSaving',
  saved: 'fravaerBatch.stateSaved',
  failed: 'fravaerBatch.stateFailed',
  unknown: 'fravaerBatch.stateUnknown',
} as const;

function stateKey(state: ItemState): 'pending' | 'saving' | 'saved' | 'failed' | 'unknown' {
  if (state === 'landed') return 'saved';
  if (state === 'not_landed' || state === 'not_sent') return 'failed';
  return state;
}

function BatchStateIcon({ state }: { state: ItemState }) {
  const key = stateKey(state);
  if (key === 'saving') return <Loader2 size={15} className="shrink-0 animate-spin text-primary" aria-hidden="true" />;
  if (key === 'saved') return <CheckCircle2 size={15} className="shrink-0 text-[oklch(0.62_0.17_145)]" aria-hidden="true" />;
  if (key === 'failed') return <AlertTriangle size={15} className="shrink-0 text-destructive" aria-hidden="true" />;
  if (key === 'unknown') return <HelpCircle size={15} className="shrink-0 text-[oklch(0.65_0.16_55)]" aria-hidden="true" />;
  return <Circle size={15} className="shrink-0 text-muted-foreground/40" aria-hidden="true" />;
}

function BatchSummary({ result, total }: { result: BatchResult<FravaerRecord>; total: number }) {
  const { t } = useTranslation();
  // Items were saved oldest first, so the results already read by date.
  const failed = result.failed;
  return (
    <div className="space-y-3">
      <p className="text-base font-semibold text-foreground">
        {t('fravaerBatch.doneSome', { saved: String(result.landed.length), total: String(total) })}
      </p>

      {result.unknown && (
        <div className="rounded-lg border border-[oklch(0.80_0.10_55)] bg-[oklch(0.97_0.03_55)] p-3 text-sm dark:border-[oklch(0.40_0.08_55)] dark:bg-[oklch(0.22_0.03_55)]">
          <p className="font-semibold text-foreground">{t('fravaerBatch.unknownTitle', { label: batchItemLabel(result.unknown) })}</p>
          <p className="mt-1 text-muted-foreground">{t('fravaerBatch.unknownBody')}</p>
          <FailureLink record={result.unknown} />
        </div>
      )}

      {failed.length > 0 && (
        <ul className="space-y-2">
          {failed.map((r) => (
            <li key={absenceRecordKey(r.item)} className={cn('rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-sm')}>
              <p className="text-foreground">
                {r.reason === 'has_other_cause'
                  ? t('fravaerBatch.failedOtherCause', { label: batchItemLabel(r.item) })
                  : r.reason === 'cause_unavailable'
                    ? t('fravaerBatch.failedNoCause', { label: batchItemLabel(r.item) })
                    : t('fravaerBatch.failedLine', { label: batchItemLabel(r.item) })}
              </p>
              <FailureLink record={r.item} />
            </li>
          ))}
        </ul>
      )}

      {result.notTried.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t(result.stoppedByUser ? 'fravaerBatch.stoppedByUser' : 'fravaerBatch.notTried', {
            n: String(result.notTried.length),
            list: result.notTried.map(batchItemLabel).join(', '),
          })}
        </p>
      )}

      {(failed.length > 0 || result.notTried.length > 0) && (
        <p className="text-xs text-muted-foreground">{t('fravaerBatch.stillSelected')}</p>
      )}
    </div>
  );
}

/** Lectio's own form for that registration (fravaer_aarsag.aspx is not redesigned). */
function FailureLink({ record }: { record: FravaerRecord }) {
  const { t } = useTranslation();
  if (!record.editUrl) return null;
  const href = new URL(record.editUrl, window.location.origin).href;
  return (
    <a
      href={href}
      className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
    >
      <ExternalLink size={12} />
      {t('fravaerBatch.openInLectio')}
    </a>
  );
}
