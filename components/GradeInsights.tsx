import { useEffect, useMemo, useState } from 'preact/hooks';
import { Calculator, ChevronDown, Info, Plus, RotateCcw, Sparkles, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getCachedProfile } from '@/lib/profile-cache';
import { readLocalJSON, scopedKey, writeLocalJSON } from '@/lib/insights-storage';
import {
  formatScaleGrade,
  lowestGradeAtLeast,
  roundHalfUp,
  SEVEN_STEP_SCALE,
  type Education,
  type Level,
  type WeightedAverage,
} from '@/lib/grade-calc';
import {
  applyWhatIf,
  buildProjection,
  EMPTY_WHAT_IF,
  educationFromDiplomas,
  EXCLUDE,
  hypotheticalWeight,
  reconcileWithOfficial,
  requiredOnOpenGrades,
  sanitizeWhatIf,
  summarize,
  type HypotheticalGrade,
  type InsightColumn,
  type InsightDiplomaLine,
  type InsightGradeRow,
  type ItemSlot,
  type OfficialExamResult,
  type ProjectionItem,
  type ResultView,
  type WhatIfState,
} from '@/lib/grade-insights';

// ── Props (structural, matches KaraktererData) ─────────────────────────

export interface GradeInsightsProps {
  data: {
    columns: InsightColumn[];
    grades: InsightGradeRow[];
    diplomaTypes: { name: string; lines: InsightDiplomaLine[] }[];
  };
  schoolId: string;
  /** Lectio's own Eksamensresultat, when the page reports one. Always wins. */
  official?: OfficialExamResult | null;
}

const WHAT_IF_KEY = 'bl-grade-whatif-v1';
const PREFS_KEY = 'bl-grade-insights-prefs-v1';

interface Prefs {
  education?: Education;
  target?: number;
}

type T = ReturnType<typeof useTranslation>['t'];

// ── Formatting ─────────────────────────────────────────────────────────

function useNumberFormat() {
  const { locale } = useTranslation();
  return (n: number, decimals = 1) => {
    const s = roundHalfUp(n, decimals).toFixed(decimals);
    return locale === 'da' ? s.replace('.', ',') : s;
  };
}

/** Calm hue for an average: same palette as the grade pills on this page. */
function averageHue(avg: number): number {
  if (avg >= 11) return 145;
  if (avg >= 8.5) return 160;
  if (avg >= 5.5) return 210;
  if (avg >= 3) return 250;
  if (avg >= 1) return 50;
  return 25;
}

function slotLabel(item: ProjectionItem, t: T): string {
  if (item.source === 'hypothetical') return t('gradeInsights.typeHypothetical');
  if (item.source === 'diploma') return t('gradeInsights.typeDiploma');
  if (item.source === 'standpunkt') {
    return t('gradeInsights.typeStandpunkt', { col: item.column.replace('.standpunkt', '. stdpkt') });
  }
  if (item.slot === 'eksamen') return t('gradeInsights.typeEksamen');
  if (item.slot === 'intern') return t('gradeInsights.typeIntern');
  return t('gradeInsights.typeAars');
}

/** 1 → "1", 1.5 → "1,5", 0.25 → "0,25" (no trailing zeros). */
function fmtWeight(w: number, fmt: (n: number, d?: number) => string): string {
  for (const d of [0, 1, 2]) {
    if (Math.abs(roundHalfUp(w, d) - w) < 1e-9) return fmt(w, d);
  }
  return fmt(w, 2);
}

const EDUCATIONS: Education[] = ['stx', 'hhx', 'htx', 'hf', 'eux'];
const SCALE_LABELS = SEVEN_STEP_SCALE.map(formatScaleGrade);

// ── Component ──────────────────────────────────────────────────────────

export function GradeInsights({ data, schoolId, official = null }: GradeInsightsProps) {
  const { t } = useTranslation();
  const fmt = useNumberFormat();

  const studentId = useMemo(() => {
    try {
      return getCachedProfile()?.studentId ?? null;
    } catch {
      return null;
    }
  }, []);
  const whatIfKey = scopedKey(WHAT_IF_KEY, schoolId, studentId);
  const prefsKey = scopedKey(PREFS_KEY, schoolId, studentId);

  const projection = useMemo(
    () => buildProjection(data.grades, data.columns, data.diplomaTypes.flatMap((d) => d.lines)),
    [data],
  );
  const validIds = useMemo(() => new Set(projection.map((i) => i.id)), [projection]);

  const [whatIf, setWhatIf] = useState<WhatIfState>(() => sanitizeWhatIf(readLocalJSON(whatIfKey), validIds));
  const [prefs, setPrefs] = useState<Prefs>(() => readLocalJSON<Prefs>(prefsKey) ?? {});
  const [open, setOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);

  useEffect(() => {
    const isEmpty = Object.keys(whatIf.overrides).length === 0 && whatIf.added.length === 0;
    writeLocalJSON(whatIfKey, isEmpty ? null : whatIf);
  }, [whatIf, whatIfKey]);
  useEffect(() => writeLocalJSON(prefsKey, prefs), [prefs, prefsKey]);

  const detected = educationFromDiplomas(data.diplomaTypes.map((d) => d.name));
  const education: Education = prefs.education ?? (detected !== 'unknown' ? detected : 'stx');

  const changeCount = Object.keys(whatIf.overrides).length + whatIf.added.length;
  const whatIfActive = changeCount > 0;
  const items = useMemo(() => applyWhatIf(projection, whatIf), [projection, whatIf]);
  const base = useMemo(() => summarize(projection, education), [projection, education]);
  const current = useMemo(() => summarize(items, education), [items, education]);
  const view = useMemo(() => reconcileWithOfficial(current, official, whatIfActive), [current, official, whatIfActive]);

  if (projection.length === 0 && whatIf.added.length === 0) return null;

  const setOverride = (id: string, value: string | null) => {
    setWhatIf((prev) => {
      const overrides = { ...prev.overrides };
      if (value === null) delete overrides[id];
      else overrides[id] = value;
      return { ...prev, overrides };
    });
  };

  return (
    <section
      aria-labelledby="bl-grade-insights-title"
      className="rounded-xl border border-border bg-card animate-[bl-fade-in_350ms_var(--ease-out)_60ms_both]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
        <div className="min-w-0">
          <h2 id="bl-grade-insights-title" className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Calculator className="size-4 text-primary" />
            {t('gradeInsights.title')}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t('gradeInsights.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          {whatIfActive && !open && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
              {changeCount === 1 ? t('gradeInsights.whatIfActiveOne') : t('gradeInsights.whatIfActive', { n: changeCount })}
            </span>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="bl-grade-whatif"
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97]',
              open
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-border bg-background text-foreground hover:bg-accent',
            )}
          >
            {open ? <X className="size-3.5" /> : <Sparkles className="size-3.5" />}
            {open ? t('gradeInsights.whatIfClose') : t('gradeInsights.whatIf')}
          </button>
        </div>
      </div>

      {/* Stats */}
      {current.overall && view ? (
        <div className="grid gap-px overflow-hidden px-5 pb-4 pt-4 sm:grid-cols-[1.15fr_1fr_1fr] sm:gap-5">
          <ExpectedBlock summary={current} base={base} view={view} whatIfActive={whatIfActive} fmt={fmt} />
          <LevelsBlock byLevel={current.byLevel} fmt={fmt} />
          <KvotientBlock
            summary={current}
            base={base}
            view={view}
            whatIfActive={whatIfActive}
            education={education}
            detected={detected}
            onEducation={(e) => setPrefs((p) => ({ ...p, education: e }))}
            fmt={fmt}
          />
        </div>
      ) : (
        <p className="px-5 pb-4 pt-3 text-sm text-muted-foreground">{t('gradeInsights.noData')}</p>
      )}

      {current.overall && (
        <TargetRow
          items={items}
          bonusFactor={current.bonusFactor}
          target={prefs.target}
          onTarget={(v) => setPrefs((p) => ({ ...p, target: v }))}
          fmt={fmt}
        />
      )}

      {/* What-if */}
      {open && (
        <WhatIfPanel
          projection={projection}
          whatIf={whatIf}
          onOverride={setOverride}
          onAdd={(h) => setWhatIf((prev) => ({ ...prev, added: [...prev.added, h] }))}
          onRemoveAdded={(id) => setWhatIf((prev) => ({ ...prev, added: prev.added.filter((h) => h.id !== id) }))}
          onReset={() => setWhatIf(EMPTY_WHAT_IF)}
          fmt={fmt}
        />
      )}

      {/* How we calculate */}
      <div className="border-t border-border/60">
        <button
          type="button"
          onClick={() => setHowOpen((v) => !v)}
          aria-expanded={howOpen}
          className="flex w-full items-center gap-1.5 px-5 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Info className="size-3.5" />
          {t('gradeInsights.howTitle')}
          <ChevronDown className={cn('ml-auto size-3.5 transition-transform duration-200', howOpen && 'rotate-180')} />
        </button>
        {howOpen && (
          <ul className="space-y-1.5 px-5 pb-4 text-xs leading-relaxed text-muted-foreground">
            {(['how1', 'how2', 'how3', 'how4', 'how5', 'how6'] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <span className="mt-[0.45rem] size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                <span>{t(`gradeInsights.${k}`)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ── Blocks ─────────────────────────────────────────────────────────────

type Fmt = (n: number, decimals?: number) => string;
type Summary = ReturnType<typeof summarize>;

function Delta({ from, to, fmt }: { from: number; to: number; fmt: Fmt }) {
  const diff = roundHalfUp(to, 1) - roundHalfUp(from, 1);
  if (Math.abs(diff) < 0.05) return null;
  const up = diff > 0;
  return (
    <span
      className={cn(
        'rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums',
        up
          ? 'bg-[oklch(0.94_0.05_145)] text-[oklch(0.42_0.12_145)] dark:bg-[oklch(0.28_0.05_145)] dark:text-[oklch(0.82_0.12_145)]'
          : 'bg-[oklch(0.95_0.03_25)] text-[oklch(0.48_0.15_25)] dark:bg-[oklch(0.28_0.05_25)] dark:text-[oklch(0.8_0.12_25)]',
      )}
    >
      {up ? '+' : '−'}
      {fmt(Math.abs(diff))}
    </span>
  );
}

function ExpectedBlock({
  summary,
  base,
  view,
  whatIfActive,
  fmt,
}: {
  summary: Summary;
  base: Summary;
  view: ResultView;
  whatIfActive: boolean;
  fmt: Fmt;
}) {
  const { t } = useTranslation();
  const fromLectio = view.headlineSource === 'lectio';
  const avg = summary.overall!;
  const hue = averageHue(view.headline);
  return (
    <div className="flex flex-col">
      <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {fromLectio ? t('gradeInsights.official') : t('gradeInsights.expected')}
        {fromLectio && (
          <span className="rounded bg-primary/10 px-1.5 py-px text-[10px] font-semibold normal-case tracking-normal text-primary">
            {t('gradeInsights.fromLectio')}
          </span>
        )}
      </span>
      <div className="mt-1 flex items-baseline gap-2">
        <span
          className="il-grade-pill text-4xl font-black leading-none tracking-tight tabular-nums"
          style={{
            color: `oklch(0.42 0.12 ${hue})`,
            '--bl-grade-fg-dark': `oklch(0.84 0.1 ${hue})`,
            '--bl-grade-bg-dark': 'transparent',
          } as any}
          title={fromLectio ? undefined : fmt(avg.raw, 2)}
        >
          {fmt(view.headline)}
        </span>
        {!fromLectio && <span className="text-sm tabular-nums text-muted-foreground">({fmt(avg.raw, 2)})</span>}
        {!fromLectio && whatIfActive && base.overall && <Delta from={base.overall.raw} to={avg.raw} fmt={fmt} />}
      </div>
      {fromLectio ? (
        view.estimate != null && (
          <>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground/80">
              {view.estimateReason === 'whatif'
                ? t('gradeInsights.estimateWhatIf', { avg: fmt(avg.raw) })
                : summary.estimatedItems === 1
                  ? t('gradeInsights.estimateStandpunktOne', { avg: fmt(avg.raw) })
                  : t('gradeInsights.estimateStandpunkt', { n: summary.estimatedItems, avg: fmt(avg.raw) })}
              {whatIfActive && base.overall && <Delta from={base.overall.raw} to={avg.raw} fmt={fmt} />}
            </span>
            {summary.estimatedItems > 0 && (
              <span className="mt-0.5 text-xs leading-snug text-muted-foreground">{t('gradeInsights.estimateStandpunktHint')}</span>
            )}
          </>
        )
      ) : (
        <span className="mt-1.5 text-xs text-muted-foreground">
          {summary.estimatedItems > 0
            ? summary.estimatedItems === 1
              ? t('gradeInsights.includesEstimatesOne')
              : t('gradeInsights.includesEstimates', { n: summary.estimatedItems })
            : t('gradeInsights.allFinal')}
          {summary.estimatedItems > 0 && summary.finalOnly && (
            <> · {t('gradeInsights.finalOnly', { avg: fmt(summary.finalOnly.raw) })}</>
          )}
        </span>
      )}
      {summary.passes === false && (
        <span className="mt-1 text-xs font-medium text-[oklch(0.5_0.16_25)] dark:text-[oklch(0.75_0.13_25)]">
          {t('gradeInsights.belowPass')}
        </span>
      )}
      {summary.passFailItems > 0 && (
        <span className="mt-1 text-xs text-muted-foreground/80">
          {t('gradeInsights.passFailNote', { n: summary.passFailItems })}
        </span>
      )}
    </div>
  );
}

function LevelsBlock({ byLevel, fmt }: { byLevel: Summary['byLevel']; fmt: Fmt }) {
  const { t } = useTranslation();
  const rows: { key: Level | 'other'; label: string; avg: WeightedAverage | null; title?: string }[] = [
    { key: 'A', label: t('gradeInsights.levelA'), avg: byLevel.A },
    { key: 'B', label: t('gradeInsights.levelB'), avg: byLevel.B },
    { key: 'C', label: t('gradeInsights.levelC'), avg: byLevel.C },
    { key: 'other', label: t('gradeInsights.other'), avg: byLevel.other, title: t('gradeInsights.otherHint') },
  ];
  const shown = rows.filter((r) => r.avg);
  return (
    <div className="mt-4 flex flex-col border-t border-border/60 pt-4 sm:mt-0 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('gradeInsights.byLevel')}</span>
      <div className="mt-2 space-y-1.5">
        {shown.map((r) => {
          const pct = Math.max(0, Math.min(100, ((r.avg!.raw + 3) / 15) * 100));
          const hue = averageHue(r.avg!.raw);
          return (
            <div key={r.key} className="flex items-center gap-2.5" title={r.title}>
              <span className={cn('w-14 shrink-0 text-xs font-medium text-muted-foreground', r.key !== 'other' && 'font-semibold text-foreground')}>
                {r.label}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted/60">
                <div
                  className="h-full rounded-full transition-[width] duration-500"
                  style={{ width: `${pct}%`, background: `oklch(0.68 0.12 ${hue})`, transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
                />
              </div>
              <span className="w-9 shrink-0 text-right text-sm font-semibold tabular-nums text-foreground">{fmt(r.avg!.raw)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function KvotientBlock({
  summary,
  base,
  view,
  whatIfActive,
  education,
  detected,
  onEducation,
  fmt,
}: {
  summary: Summary;
  base: Summary;
  view: ResultView;
  whatIfActive: boolean;
  education: Education;
  detected: Education;
  onEducation: (e: Education) => void;
  fmt: Fmt;
}) {
  const { t } = useTranslation();
  const factor = summary.bonusFactor;
  return (
    <div className="mt-4 flex flex-col border-t border-border/60 pt-4 sm:mt-0 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('gradeInsights.kvotient')}</span>
        <select
          aria-label={t('gradeInsights.education')}
          value={education}
          onChange={(e) => onEducation((e.target as HTMLSelectElement).value as Education)}
          className="h-6 rounded-md border border-border bg-background px-1.5 text-xs font-medium uppercase text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/25 [color-scheme:light] dark:[color-scheme:dark]"
        >
          {EDUCATIONS.map((e) => (
            <option key={e} value={e} className="bg-popover text-popover-foreground">
              {e}{e === detected ? ' ✓' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-3xl font-extrabold leading-none tracking-tight tabular-nums text-foreground">
          {view.kvotient != null ? fmt(view.kvotient) : '–'}
        </span>
        <span className="text-xs text-muted-foreground">
          {view.kvotientIsEstimate ? t('gradeInsights.kvotientHint') : t('gradeInsights.kvotientFromLectio')}
        </span>
        {whatIfActive && base.kvotient != null && summary.kvotient != null && (
          <Delta from={base.kvotient} to={summary.kvotient} fmt={fmt} />
        )}
      </div>
      <span className="mt-1.5 text-xs text-muted-foreground">
        {factor > 1
          ? t('gradeInsights.bonusApplied', { factor: fmt(factor, 2), n: summary.aLevelCount })
          : t('gradeInsights.noBonus', { n: summary.aLevelCount })}
      </span>
      {summary.nextBonus && (
        <span className="text-xs text-muted-foreground/80">
          {summary.nextBonus.needed === 1
            ? t('gradeInsights.nextBonusOne', { factor: fmt(summary.nextBonus.factor, 2) })
            : t('gradeInsights.nextBonusMany', { needed: summary.nextBonus.needed, factor: fmt(summary.nextBonus.factor, 2) })}
        </span>
      )}
    </div>
  );
}

function TargetRow({
  items,
  bonusFactor,
  target,
  onTarget,
  fmt,
}: {
  items: ProjectionItem[];
  bonusFactor: number;
  target: number | undefined;
  onTarget: (v: number | undefined) => void;
  fmt: Fmt;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(target != null ? fmt(target) : '');
  const parsed = Number(draft.replace(',', '.'));
  const valid = draft.trim() !== '' && Number.isFinite(parsed) && parsed >= -3 && parsed <= 13;
  const need = valid ? requiredOnOpenGrades(items, parsed, bonusFactor) : null;

  let message: string | null = null;
  if (valid) {
    if (need === null) message = t('gradeInsights.targetNoOpen');
    else if (need > 12 + 1e-9) message = t('gradeInsights.targetImpossible', { target: fmt(parsed) });
    else if (need <= -3) message = t('gradeInsights.targetSafe', { target: fmt(parsed) });
    else {
      const hi = lowestGradeAtLeast(need);
      const lo = [...SEVEN_STEP_SCALE].find((g) => g <= need + 1e-9);
      message = hi != null && lo != null && hi !== lo
        ? t('gradeInsights.targetNeed', { need: fmt(need), lo: formatScaleGrade(lo), hi: formatScaleGrade(hi) })
        : t('gradeInsights.targetNeedHigh', { need: fmt(need) });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 px-5 py-3 text-sm">
      <label htmlFor="bl-grade-target" className="text-sm text-muted-foreground">
        {t('gradeInsights.targetLabel')}
      </label>
      <input
        id="bl-grade-target"
        inputMode="decimal"
        placeholder="9,0"
        value={draft}
        onInput={(e) => {
          const v = (e.target as HTMLInputElement).value;
          setDraft(v);
          const n = Number(v.replace(',', '.'));
          onTarget(v.trim() !== '' && Number.isFinite(n) ? n : undefined);
        }}
        className="h-8 w-16 rounded-md border border-border bg-background px-2 text-center text-sm font-semibold tabular-nums text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
      />
      {message && <span className="text-sm text-foreground/90">{message}</span>}
    </div>
  );
}

// ── What-if panel ──────────────────────────────────────────────────────

function GradeSelect({
  value,
  onChange,
  allowExclude,
  label,
  highlighted,
}: {
  value: string;
  onChange: (v: string) => void;
  allowExclude?: boolean;
  label: string;
  highlighted?: boolean;
}) {
  const { t } = useTranslation();
  const known = SCALE_LABELS.includes(value) || value === EXCLUDE;
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange((e.target as HTMLSelectElement).value)}
      className={cn(
        'h-8 w-[5.5rem] rounded-md border bg-background px-2 text-sm font-semibold tabular-nums outline-none transition focus-visible:ring-2 focus-visible:ring-ring/25 [color-scheme:light] dark:[color-scheme:dark]',
        highlighted ? 'border-primary/50 text-primary' : 'border-border text-foreground',
      )}
    >
      {!known && <option value={value}>{value}</option>}
      {SCALE_LABELS.map((g) => (
        <option key={g} value={g} className="bg-popover text-popover-foreground">{g}</option>
      ))}
      {allowExclude && (
        <option value={EXCLUDE} className="bg-popover text-popover-foreground">{t('gradeInsights.exclude')}</option>
      )}
    </select>
  );
}

function WhatIfPanel({
  projection,
  whatIf,
  onOverride,
  onAdd,
  onRemoveAdded,
  onReset,
  fmt,
}: {
  projection: ProjectionItem[];
  whatIf: WhatIfState;
  onOverride: (id: string, value: string | null) => void;
  onAdd: (h: HypotheticalGrade) => void;
  onRemoveAdded: (id: string) => void;
  onReset: () => void;
  fmt: Fmt;
}) {
  const { t } = useTranslation();
  const hasChanges = Object.keys(whatIf.overrides).length > 0 || whatIf.added.length > 0;

  return (
    <div id="bl-grade-whatif" className="border-t border-border/60 bg-muted/20 px-5 py-4 animate-[bl-fade-in_250ms_var(--ease-out)_both]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{t('gradeInsights.whatIfTitle')}</h3>
          <p className="mt-0.5 max-w-prose text-xs text-muted-foreground">{t('gradeInsights.whatIfHint')}</p>
        </div>
        {hasChanges && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-[0.97]"
          >
            <RotateCcw className="size-3.5" />
            {t('gradeInsights.resetAll')}
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2 font-medium">{t('gradeInsights.colSubject')}</th>
              <th className="px-3 py-2 font-medium">{t('gradeInsights.colType')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('gradeInsights.colWeight')}</th>
              <th className="px-3 py-2 font-medium">{t('gradeInsights.colGrade')}</th>
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {projection.map((item) => {
              const override = whatIf.overrides[item.id];
              const changed = override !== undefined && override !== item.grade;
              const excluded = override === EXCLUDE;
              return (
                <tr key={item.id} className={cn('border-b border-border/40 last:border-0', changed && 'bg-primary/[0.04]')}>
                  <td className={cn('px-3 py-1.5', excluded && 'opacity-50 line-through')}>
                    <span className="font-medium text-foreground">{item.subject}</span>
                    {item.level && <span className="ml-1 text-xs font-semibold text-muted-foreground">{item.level}</span>}
                    {item.variant && <span className="ml-1.5 text-xs text-muted-foreground">{item.variant === 'Skriftlig' ? t('karaktererPage.writtenShort') : t('karaktererPage.oralShort')}</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-muted-foreground">{slotLabel(item, t)}</td>
                  <td className="px-3 py-1.5 text-right text-xs tabular-nums text-muted-foreground">{fmtWeight(item.weight, fmt)}</td>
                  <td className="px-3 py-1.5">
                    {item.value == null && override === undefined ? (
                      <span className="text-xs text-muted-foreground">{item.grade}</span>
                    ) : (
                      <GradeSelect
                        label={`${item.subject} ${slotLabel(item, t)}`}
                        value={override ?? item.grade}
                        highlighted={changed}
                        allowExclude
                        onChange={(v) => onOverride(item.id, v === item.grade ? null : v)}
                      />
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    {override !== undefined && (
                      <button
                        type="button"
                        onClick={() => onOverride(item.id, null)}
                        title={t('gradeInsights.resetRow')}
                        aria-label={t('gradeInsights.resetRow')}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-[0.92]"
                      >
                        <RotateCcw className="size-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {whatIf.added.map((h) => (
              <tr key={h.id} className="border-b border-border/40 bg-primary/[0.04] last:border-0">
                <td className="px-3 py-1.5">
                  <span className="font-medium text-foreground">{h.subject}</span>
                  {h.level && <span className="ml-1 text-xs font-semibold text-muted-foreground">{h.level}</span>}
                </td>
                <td className="px-3 py-1.5 text-xs text-muted-foreground">{t('gradeInsights.typeHypothetical')}</td>
                <td className="px-3 py-1.5 text-right text-xs tabular-nums text-muted-foreground">
                  {fmtWeight(hypotheticalWeight(h), fmt)}
                </td>
                <td className="px-3 py-1.5 font-semibold tabular-nums text-primary">{h.grade}</td>
                <td className="px-2 py-1.5 text-right">
                  <button
                    type="button"
                    onClick={() => onRemoveAdded(h.id)}
                    title={t('gradeInsights.remove')}
                    aria-label={t('gradeInsights.remove')}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-[0.92]"
                  >
                    <X className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <AddGradeForm onAdd={onAdd} />
    </div>
  );
}

function AddGradeForm({ onAdd }: { onAdd: (h: HypotheticalGrade) => void }) {
  const { t } = useTranslation();
  const [subject, setSubject] = useState('');
  const [level, setLevel] = useState<Level | ''>('B');
  const [grade, setGrade] = useState('7');
  const slot: ItemSlot = 'aars';

  const submit = (e: Event) => {
    e.preventDefault();
    if (!subject.trim()) return;
    onAdd({
      id: `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      subject: subject.trim().slice(0, 60),
      level: level || null,
      slot,
      grade,
    });
    setSubject('');
  };

  const inputClass =
    'h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [color-scheme:light] dark:[color-scheme:dark]';

  return (
    <form onSubmit={submit} className="mt-3 flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('gradeInsights.addGrade')}</span>
      <input
        aria-label={t('gradeInsights.colSubject')}
        placeholder={t('gradeInsights.addSubjectPlaceholder')}
        value={subject}
        maxLength={60}
        onInput={(e) => setSubject((e.target as HTMLInputElement).value)}
        className={cn(inputClass, 'w-44')}
      />
      <select
        aria-label={t('gradeInsights.level')}
        value={level}
        onChange={(e) => setLevel((e.target as HTMLSelectElement).value as Level | '')}
        className={cn(inputClass, 'w-20')}
      >
        <option value="A" className="bg-popover">A</option>
        <option value="B" className="bg-popover">B</option>
        <option value="C" className="bg-popover">C</option>
        <option value="" className="bg-popover">{t('gradeInsights.noLevel')}</option>
      </select>
      <GradeSelect label={t('gradeInsights.colGrade')} value={grade} onChange={setGrade} />
      <button
        type="submit"
        disabled={!subject.trim()}
        className="inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-[background-color,transform,opacity] duration-150 hover:bg-primary/90 active:scale-[0.97] disabled:opacity-40"
      >
        <Plus className="size-3.5" />
        {t('gradeInsights.add')}
      </button>
    </form>
  );
}
