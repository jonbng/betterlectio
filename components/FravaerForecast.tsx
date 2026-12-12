import { useEffect, useMemo, useState } from 'preact/hooks';
import { ChevronDown, ChevronUp, Info, Minus, SlidersHorizontal, TrendingDown, TrendingUp } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getHoldDisplayName, getHoldHue } from '@/lib/hold-mapping';
import { toLocalISODate } from '@/lib/local-date';
import { absenceRecordKey, type FravaerPageData, type FravaerHoldEntry } from '@/lib/fravaer-parse';
import { getCachedAllModulregnskaber } from '@/lib/modulregnskab-fetch';
import { readLocalJSON, writeLocalJSON } from '@/lib/insights-storage';
import {
  absenceTrend,
  buildForecast,
  DEFAULT_THRESHOLDS,
  holdMatchKey,
  normalizeThresholds,
  riskRank,
  type AbsenceThresholds,
  type Forecast,
  type RiskLevel,
  type Trend,
  type TrendRecord,
} from '@/lib/fravaer-forecast';

interface Props {
  data: FravaerPageData;
  schoolId: string;
}

const THRESHOLDS_KEY = 'bl-fravaer-thresholds-v1';
const SUBJECTS_COLLAPSED = 6;

type T = ReturnType<typeof useTranslation>['t'];

// ── Formatting & colours ───────────────────────────────────────────────

function useFmt() {
  const { locale } = useTranslation();
  return {
    pct: (n: number) => `${(Math.round(n * 10) / 10).toFixed(1).replace('.', locale === 'da' ? ',' : '.')} %`,
    num: (n: number) => {
      const r = Math.round(n * 10) / 10;
      const s = Number.isInteger(r) ? String(r) : r.toFixed(1);
      return locale === 'da' ? s.replace('.', ',') : s;
    },
    line: (n: number) => (Number.isInteger(n) ? String(n) : String(n).replace('.', locale === 'da' ? ',' : '.')),
  };
}

const RISK_HUE: Record<RiskLevel, number> = { none: 145, low: 145, close: 80, warn: 50, critical: 25 };

function riskLabel(risk: RiskLevel, t: T, th: AbsenceThresholds, line: (n: number) => string): string {
  switch (risk) {
    case 'none': return t('fravaerForecast.riskNone');
    case 'low': return t('fravaerForecast.riskLow');
    case 'close': return t('fravaerForecast.riskClose', { pct: line(th.warn) });
    case 'warn': return t('fravaerForecast.riskWarn', { pct: line(th.warn) });
    case 'critical': return t('fravaerForecast.riskCritical', { pct: line(th.critical) });
  }
}

function RiskBadge({ risk, thresholds, size = 'md' }: { risk: RiskLevel; thresholds: AbsenceThresholds; size?: 'sm' | 'md' }) {
  const { t } = useTranslation();
  const { line } = useFmt();
  const hue = RISK_HUE[risk];
  return (
    <span
      className={cn(
        'il-grade-pill inline-flex shrink-0 items-center gap-1.5 rounded-full font-semibold',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-xs',
      )}
      style={{
        color: `oklch(0.42 0.12 ${hue})`,
        backgroundColor: `oklch(0.95 0.04 ${hue})`,
        '--bl-grade-fg-dark': `oklch(0.84 0.11 ${hue})`,
        '--bl-grade-bg-dark': `oklch(0.3 0.05 ${hue})`,
      } as any}
    >
      <span className="size-1.5 rounded-full" style={{ background: `oklch(0.65 0.15 ${hue})` }} />
      {riskLabel(risk, t, thresholds, line)}
    </span>
  );
}

function TrendChip({ trend, compact }: { trend: Trend; compact?: boolean }) {
  const { t } = useTranslation();
  if (trend.direction === 'unknown' && compact) return null;
  const map = {
    up: { Icon: TrendingUp, label: t('fravaerForecast.trendUp'), cls: 'text-[oklch(0.55_0.15_50)] dark:text-[oklch(0.78_0.12_50)]' },
    down: { Icon: TrendingDown, label: t('fravaerForecast.trendDown'), cls: 'text-[oklch(0.5_0.12_145)] dark:text-[oklch(0.78_0.12_145)]' },
    flat: { Icon: Minus, label: t('fravaerForecast.trendFlat'), cls: 'text-muted-foreground' },
    unknown: { Icon: Minus, label: t('fravaerForecast.trendUnknown'), cls: 'text-muted-foreground/60' },
  }[trend.direction];
  const { Icon } = map;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', map.cls)} title={map.label}>
      <Icon className="size-3.5" aria-hidden="true" />
      {compact ? <span className="sr-only">{map.label}</span> : map.label}
    </span>
  );
}

// ── Threshold bar ──────────────────────────────────────────────────────

function ThresholdBar({ forecast, thresholds }: { forecast: Forecast; thresholds: AbsenceThresholds }) {
  const { pct, line } = useFmt();
  const scaleMax = Math.max(thresholds.critical * 1.35, forecast.currentPct * 1.1, 5);
  const pos = (v: number) => `${Math.max(0, Math.min(100, (v / scaleMax) * 100))}%`;
  const hue = RISK_HUE[forecast.risk];
  return (
    <div className="relative mt-3 pb-5" aria-hidden="true">
      <div className="relative h-2.5 overflow-hidden rounded-full bg-muted/60">
        <div
          className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700"
          style={{ width: pos(forecast.currentPct), background: `oklch(0.7 0.14 ${hue})`, transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
        />
      </div>
      {forecast.bestCaseYearEndPct != null && forecast.bestCaseYearEndPct < forecast.currentPct - 0.2 && (
        <div
          className="absolute top-[-2px] h-[14px] w-[3px] -translate-x-1/2 rounded-full border border-card bg-foreground/60"
          style={{ left: pos(forecast.bestCaseYearEndPct) }}
          title={pct(forecast.bestCaseYearEndPct)}
        />
      )}
      {[thresholds.warn, thresholds.critical].map((v, i) => (
        <div key={i} className="absolute top-[-3px] flex -translate-x-1/2 flex-col items-center" style={{ left: pos(v) }}>
          <div className={cn('h-4 w-px', i === 0 ? 'bg-[oklch(0.6_0.13_50)]' : 'bg-[oklch(0.55_0.17_25)]')} />
          <span className="mt-0.5 text-[0.65rem] font-semibold tabular-nums text-muted-foreground">{line(v)} %</span>
        </div>
      ))}
    </div>
  );
}

// ── Cards ──────────────────────────────────────────────────────────────

function budgetText(forecast: Forecast, index: number, unit: 'modules' | 'hours', t: T, fmt: ReturnType<typeof useFmt>): string | null {
  const b = forecast.budgets[index];
  if (!b || b.amount == null) return null;
  const pct = fmt.line(b.threshold);
  if (b.unreachable) return t('fravaerForecast.budgetUnreachable', { pct });
  if (unit === 'hours') {
    return b.amount <= 0
      ? t('fravaerForecast.budgetHoursZero', { pct })
      : t('fravaerForecast.budgetHours', { n: fmt.num(b.amount), pct });
  }
  if (b.amount <= 0) return t('fravaerForecast.budgetZero', { pct });
  if (b.amount === 1) return t('fravaerForecast.budgetOne', { pct });
  return t('fravaerForecast.budget', { n: b.amount, pct });
}

function remainingText(forecast: Forecast, unit: 'modules' | 'hours', t: T, fmt: ReturnType<typeof useFmt>): string {
  const n = forecast.remaining != null ? fmt.num(forecast.remaining) : '';
  if (unit === 'hours') {
    if (forecast.remainingSource === 'lectio') return t('fravaerForecast.remainingHours', { n });
    if (forecast.remainingSource === 'pace') return t('fravaerForecast.remainingHoursPace', { n });
    return t('fravaerForecast.remainingNone');
  }
  switch (forecast.remainingSource) {
    case 'lectio': return t('fravaerForecast.remainingLectio', { n });
    case 'modulregnskab': return t('fravaerForecast.remainingModulregnskab', { n });
    case 'pace': return t('fravaerForecast.remainingPace', { n });
    default: return t('fravaerForecast.remainingNone');
  }
}

function ForecastCard({
  title,
  forecast,
  trend,
  thresholds,
  unit,
}: {
  title: string;
  forecast: Forecast;
  trend: Trend | null;
  thresholds: AbsenceThresholds;
  unit: 'modules' | 'hours';
}) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const first = budgetText(forecast, 0, unit, t, fmt);
  const second = forecast.risk === 'warn' || forecast.risk === 'critical' || forecast.risk === 'close'
    ? budgetText(forecast, 1, unit, t, fmt)
    : null;
  const estimated = forecast.remainingSource === 'pace';

  return (
    <div className="flex flex-col rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        <RiskBadge risk={forecast.risk} thresholds={thresholds} />
      </div>

      <div className="mt-3 flex items-baseline gap-2.5">
        <span className="whitespace-nowrap text-3xl font-extrabold tracking-tight tabular-nums text-foreground">{fmt.pct(forecast.currentPct)}</span>
        <span className="text-xs text-muted-foreground">{t('fravaerPage.assessed').toLocaleLowerCase()}</span>
        {trend && <span className="ml-auto"><TrendChip trend={trend} /></span>}
      </div>

      <ThresholdBar forecast={forecast} thresholds={thresholds} />

      <div className="space-y-1">
        {first && (
          <p className="text-sm font-medium text-foreground">
            {first}
            {estimated && <span className="ml-1 text-xs font-normal text-muted-foreground">({t('fravaerForecast.estimated')})</span>}
          </p>
        )}
        {second && <p className="text-sm text-foreground/80">{second}</p>}
      </div>

      <div className="mt-3 space-y-0.5 border-t border-border/60 pt-3 text-xs text-muted-foreground">
        {forecast.nextMissPct != null && forecast.held > 0 && (
          <p>{t('fravaerForecast.nextMiss', { pct: fmt.pct(forecast.nextMissPct) })}</p>
        )}
        {forecast.bestCaseYearEndPct != null && (
          <p>{t('fravaerForecast.bestCase', { pct: fmt.pct(forecast.bestCaseYearEndPct) })}</p>
        )}
        <p>{remainingText(forecast, unit, t, fmt)}</p>
      </div>
    </div>
  );
}

// ── Per-subject list ───────────────────────────────────────────────────

interface SubjectForecast {
  hold: FravaerHoldEntry;
  forecast: Forecast;
  trend: Trend;
}

function SubjectRow({ item, thresholds }: { item: SubjectForecast; thresholds: AbsenceThresholds }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { hold, forecast, trend } = item;
  const name = getHoldDisplayName(hold.hold);
  const idx = forecast.risk === 'warn' || forecast.risk === 'critical' ? 1 : 0;
  const b = forecast.budgets[idx];
  let budget: string | null = null;
  if (b && b.amount != null) {
    const pct = fmt.line(b.threshold);
    budget = b.unreachable
      ? t('fravaerForecast.subjectUnreachable', { pct })
      : b.amount <= 0
        ? t('fravaerForecast.subjectBudgetZero', { pct })
        : t('fravaerForecast.subjectBudget', { n: b.amount, pct });
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
      <span className="size-2.5 shrink-0 rounded-full" style={{ background: `oklch(0.65 0.16 ${getHoldHue(hold.hold)})` }} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={hold.hold}>{name}</span>
      <span className="w-14 text-right text-sm font-semibold tabular-nums text-foreground">{fmt.pct(forecast.currentPct)}</span>
      <span className="w-5"><TrendChip trend={trend} compact /></span>
      <span className="w-[11rem] text-right text-xs tabular-nums text-muted-foreground">
        {budget}
        {budget && forecast.remainingSource === 'pace' && '*'}
      </span>
      <span className="flex w-[6.5rem] justify-end"><RiskBadge risk={forecast.risk} thresholds={thresholds} size="sm" /></span>
    </li>
  );
}

// ── Threshold editor ───────────────────────────────────────────────────

function ThresholdEditor({
  thresholds,
  onChange,
}: {
  thresholds: AbsenceThresholds;
  onChange: (t: AbsenceThresholds) => void;
}) {
  const { t } = useTranslation();
  const { line } = useFmt();
  const [warn, setWarn] = useState(line(thresholds.warn));
  const [critical, setCritical] = useState(line(thresholds.critical));
  const commit = (w: string, c: string) => onChange(normalizeThresholds({ warn: w, critical: c }));
  const input =
    'h-8 w-16 rounded-md border border-border bg-background px-2 text-center text-sm font-semibold tabular-nums text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25';

  return (
    <div className="mb-4 rounded-xl border border-border bg-muted/20 px-4 py-3 animate-[bl-fade-in_200ms_var(--ease-out)_both]">
      <p className="text-xs text-muted-foreground">{t('fravaerForecast.thresholdsHint')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-foreground">
          {t('fravaerForecast.warnLine')}
          <input
            className={input}
            inputMode="decimal"
            value={warn}
            onInput={(e) => setWarn((e.target as HTMLInputElement).value)}
            onBlur={() => commit(warn, critical)}
          />
          <span className="text-muted-foreground">%</span>
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          {t('fravaerForecast.criticalLine')}
          <input
            className={input}
            inputMode="decimal"
            value={critical}
            onInput={(e) => setCritical((e.target as HTMLInputElement).value)}
            onBlur={() => commit(warn, critical)}
          />
          <span className="text-muted-foreground">%</span>
        </label>
        <button
          type="button"
          onClick={() => {
            setWarn(line(DEFAULT_THRESHOLDS.warn));
            setCritical(line(DEFAULT_THRESHOLDS.critical));
            onChange(DEFAULT_THRESHOLDS);
          }}
          className="ml-auto rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {t('fravaerForecast.resetThresholds')}
        </button>
      </div>
    </div>
  );
}

// ── Main ───────────────────────────────────────────────────────────────

export function FravaerForecast({ data, schoolId }: Props) {
  const { t } = useTranslation();
  const { line } = useFmt();
  const storageKey = `${THRESHOLDS_KEY}:${schoolId || 'unknown'}`;
  const [thresholds, setThresholds] = useState<AbsenceThresholds>(() => normalizeThresholds(readLocalJSON(storageKey)));
  const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [howOpen, setHowOpen] = useState(false);

  useEffect(() => writeLocalJSON(storageKey, thresholds), [thresholds, storageKey]);

  const todayISO = toLocalISODate(new Date());

  const trendRecords = useMemo<(TrendRecord & { holdKey: string })[]>(() => {
    const seen = new Set<string>();
    const out: (TrendRecord & { holdKey: string })[] = [];
    for (const r of [...data.records, ...data.missingReasons]) {
      const key = absenceRecordKey(r);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ dateISO: r.dateISO, fravaerPct: r.fravaerPct, fravaerType: r.fravaerType, holdKey: holdMatchKey(r.hold) });
    }
    return out;
  }, [data.records, data.missingReasons]);

  // Planned modules still to come per hold, from an already-cached modulregnskab
  // (no network — only used when Lectio's "For året" fraction is missing).
  const modulRemaining = useMemo(() => {
    const map = new Map<string, number>();
    try {
      const cached = schoolId ? getCachedAllModulregnskaber(schoolId) : null;
      for (const m of cached?.data ?? []) {
        const row = m.holdRow;
        if (!row) continue;
        const planned = (row.undervisningPlanlagt ?? 0) + (row.andenPlanlagt ?? 0);
        if (Number.isFinite(planned)) map.set(m.holdelementId, planned);
      }
    } catch {
      // cache unreadable → no fallback
    }
    return map;
  }, [schoolId]);

  const overall = useMemo(() => data.totals
    ? buildForecast(
        { assessed: data.totals.almOpgjortModuler, year: data.totals.almAarModuler, assessedPct: data.totals.almOpgjortPct, todayISO },
        thresholds,
      )
    : null, [data.totals, thresholds, todayISO]);

  const written = useMemo(() => {
    if (!data.totals) return null;
    const f = buildForecast(
      { assessed: data.totals.skrOpgjortTid, year: data.totals.skrAarTid, assessedPct: data.totals.skrOpgjortPct, todayISO },
      thresholds,
      'hours',
    );
    return f && f.held > 0 ? f : null;
  }, [data.totals, thresholds, todayISO]);

  const overallTrend = useMemo(() => absenceTrend(trendRecords, todayISO), [trendRecords, todayISO]);

  const subjects = useMemo<SubjectForecast[]>(() => {
    const list: SubjectForecast[] = [];
    for (const hold of data.holds) {
      const forecast = buildForecast(
        {
          assessed: hold.almOpgjortModuler,
          year: hold.almAarModuler,
          assessedPct: hold.almOpgjortPct,
          modulregnskabRemaining: hold.holdelementId ? modulRemaining.get(hold.holdelementId) ?? null : null,
          todayISO,
        },
        thresholds,
      );
      if (!forecast || forecast.held <= 0) continue;
      const key = holdMatchKey(hold.hold);
      const trend = absenceTrend(trendRecords.filter((r) => r.holdKey === key), todayISO);
      list.push({ hold, forecast, trend });
    }
    return list.sort((a, b) => {
      const r = riskRank(b.forecast.risk) - riskRank(a.forecast.risk);
      if (r !== 0) return r;
      return b.forecast.currentPct - a.forecast.currentPct;
    });
  }, [data.holds, thresholds, todayISO, trendRecords, modulRemaining]);

  if (!overall && subjects.length === 0) return null;

  const visibleSubjects = showAll ? subjects : subjects.slice(0, SUBJECTS_COLLAPSED);
  const anyPace = subjects.some((s) => s.forecast.remainingSource === 'pace');

  return (
    <section aria-labelledby="bl-fravaer-forecast-title" className="mb-8 animate-[bl-fade-in_350ms_var(--ease-out)_60ms_both]">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="bl-fravaer-forecast-title" className="text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t('fravaerForecast.title')}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t('fravaerForecast.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => setEditing((v) => !v)}
          aria-expanded={editing}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm font-medium text-foreground transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.97]"
        >
          <SlidersHorizontal className="size-3.5 text-muted-foreground" />
          {t('fravaerForecast.thresholds')}
          <span className="tabular-nums text-muted-foreground">{line(thresholds.warn)} % · {line(thresholds.critical)} %</span>
        </button>
      </div>

      {editing && <ThresholdEditor thresholds={thresholds} onChange={setThresholds} />}

      {(overall || written) && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {overall && (
            <ForecastCard title={t('fravaerForecast.overall')} forecast={overall} trend={overallTrend} thresholds={thresholds} unit="modules" />
          )}
          {written && (
            <ForecastCard title={t('fravaerForecast.written')} forecast={written} trend={null} thresholds={thresholds} unit="hours" />
          )}
        </div>
      )}

      {subjects.length > 0 && (
        <div className="mt-5 overflow-hidden rounded-xl border border-border bg-card">
          <div className="border-b border-border/60 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('fravaerForecast.perSubject')}
          </div>
          <ul className="divide-y divide-border/40">
            {visibleSubjects.map((s) => (
              <SubjectRow key={s.hold.hold} item={s} thresholds={thresholds} />
            ))}
          </ul>
          {(subjects.length > SUBJECTS_COLLAPSED || anyPace) && (
            <div className="flex items-center justify-between gap-2 border-t border-border/60 px-4 py-2">
              {subjects.length > SUBJECTS_COLLAPSED ? (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {showAll ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  {showAll ? t('fravaerForecast.showFewer') : t('fravaerForecast.showAll', { n: subjects.length })}
                </button>
              ) : <span />}
              {anyPace && <span className="text-xs text-muted-foreground">* {t('fravaerForecast.estimated')}</span>}
            </div>
          )}
        </div>
      )}

      <div className="mt-3">
        <button
          type="button"
          onClick={() => setHowOpen((v) => !v)}
          aria-expanded={howOpen}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Info className="size-3.5" />
          {t('fravaerForecast.howTitle')}
          <ChevronDown className={cn('size-3.5 transition-transform duration-200', howOpen && 'rotate-180')} />
        </button>
        {howOpen && (
          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted-foreground">
            {(['how1', 'how2', 'how3', 'how4', 'how5'] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <span className="mt-[0.45rem] size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                <span>{t(`fravaerForecast.${k}`)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
