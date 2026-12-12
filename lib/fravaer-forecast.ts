// ── Fravær forecasting (pure, no DOM, no network) ──────────────────────
// Built on top of lib/fravaer-parse.ts output. Lectio's oversigt gives, per
// hold and in total, three fractions:
//   Periode   — absent / held inside the chosen period
//   Opgjort   — absent / held so far ("opgjort" = assessed up to now)
//   For året  — absent / ALL modules planned for the school year
// So the planned modules still to come = yearTotal − held. That is the
// "remaining" we forecast against; modulregnskab and a calendar-pace estimate
// are fallbacks when the year fraction is missing.

import { getIsoWeek } from './iso-week';

export interface Fraction {
  amount: number;
  total: number;
}

export function parseFraction(raw: string | null | undefined): Fraction | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)$/);
  if (!m) return null;
  const amount = Number(m[1].replace(',', '.'));
  const total = Number(m[2].replace(',', '.'));
  if (!Number.isFinite(amount) || !Number.isFinite(total)) return null;
  return { amount, total };
}

export function parsePercent(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d+(?:[.,]\d+)?)\s*%$/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

// ── Thresholds & risk ──────────────────────────────────────────────────

export interface AbsenceThresholds {
  /** First warning line (most schools: 10 %). */
  warn: number;
  /** Serious line (often 15 %: samtale / skriftlig advarsel). */
  critical: number;
}

export const DEFAULT_THRESHOLDS: AbsenceThresholds = { warn: 10, critical: 15 };

/** Clamp to 1–50 %, keep warn < critical, fall back to defaults on junk. */
export function normalizeThresholds(raw: unknown): AbsenceThresholds {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof AbsenceThresholds, unknown>>;
  const num = (v: unknown, d: number) => {
    const n = typeof v === 'string' ? Number(v.replace(',', '.')) : typeof v === 'number' ? v : NaN;
    return Number.isFinite(n) ? Math.min(50, Math.max(1, Math.round(n * 10) / 10)) : d;
  };
  let warn = num(r.warn, DEFAULT_THRESHOLDS.warn);
  let critical = num(r.critical, DEFAULT_THRESHOLDS.critical);
  if (warn > critical) [warn, critical] = [critical, warn];
  if (warn === critical) critical = Math.min(50, warn + 1);
  if (warn === critical) warn = critical - 1;
  return { warn, critical };
}

export type RiskLevel = 'none' | 'low' | 'close' | 'warn' | 'critical';

/**
 * - none: 0 %
 * - low: comfortably under the first line
 * - close: within 80 % of the first line (e.g. ≥ 8 % with a 10 % line)
 * - warn: at/over the first line
 * - critical: at/over the second line
 */
export function riskLevel(pct: number, t: AbsenceThresholds): RiskLevel {
  if (!Number.isFinite(pct) || pct <= 0) return 'none';
  if (pct >= t.critical) return 'critical';
  if (pct >= t.warn) return 'warn';
  if (pct >= t.warn * 0.8) return 'close';
  return 'low';
}

const RISK_ORDER: Record<RiskLevel, number> = { none: 0, low: 1, close: 2, warn: 3, critical: 4 };
export function worseRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}
export function riskRank(r: RiskLevel): number {
  return RISK_ORDER[r];
}

// ── Budgets ────────────────────────────────────────────────────────────

const EPS = 1e-9;

/**
 * Whole modules you can still miss so `(absent + n) / total` stays strictly
 * under `thresholdPct`. Returns 0 when already at/over. Null without a total.
 */
export function maxWholeUnitsBefore(absent: number, total: number, thresholdPct: number): number | null {
  if (!(total > 0) || !Number.isFinite(absent)) return null;
  const limit = (thresholdPct / 100) * total - absent;
  if (limit <= EPS) return 0;
  return Math.max(0, Math.ceil(limit - EPS) - 1);
}

/** Continuous budget (hours for skriftligt fravær), floored to one decimal. */
export function maxHoursBefore(absent: number, total: number, thresholdPct: number): number | null {
  if (!(total > 0) || !Number.isFinite(absent)) return null;
  const limit = (thresholdPct / 100) * total - absent;
  if (limit <= EPS) return 0;
  // Strictly under: shave a hair, then floor to 0.1.
  return Math.max(0, Math.floor((limit - 1e-6) * 10) / 10);
}

/** Percentage after missing `n` more of the next `n` held units. */
export function pctAfterMissing(absent: number, held: number, n: number): number | null {
  const denom = held + n;
  if (!(denom > 0)) return null;
  return ((absent + n) / denom) * 100;
}

// ── Calendar pace (fallback only) ──────────────────────────────────────

/**
 * Typical Danish gymnasium holiday ISO weeks: efterårsferie (42), jul (52, 1),
 * vinterferie (7) and påske (≈ 14). Exact weeks vary by municipality, so this
 * is only used for rough estimates that are labelled as such in the UI.
 */
const HOLIDAY_WEEKS = new Set([42, 52, 1, 7, 14]);

function parseISODate(iso: string): Date | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Weekdays in [from, to) that are not in a typical holiday week. */
export function teachingDaysBetween(fromISO: string, toISO: string): number {
  const from = parseISODate(fromISO);
  const to = parseISODate(toISO);
  if (!from || !to || to <= from) return 0;
  let days = 0;
  const d = new Date(from);
  // Cap the loop at ~2 years so a junk date can't spin.
  for (let i = 0; i < 800 && d < to; i++) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6 && !HOLIDAY_WEEKS.has(getIsoWeek(d).week)) days++;
    d.setDate(d.getDate() + 1);
  }
  return days;
}

/** School year containing `todayISO`: ~10 Aug → ~20 Jun. */
export function schoolYearBounds(todayISO: string): { start: string; end: string } | null {
  const today = parseISODate(todayISO);
  if (!today) return null;
  const startYear = today.getMonth() >= 7 ? today.getFullYear() : today.getFullYear() - 1;
  return { start: `${startYear}-08-10`, end: `${startYear + 1}-06-20` };
}

/**
 * Estimate the modules still to come from the pace so far:
 * held / teachingDaysElapsed × teachingDaysLeft. Null early in the year.
 */
export function estimateRemainingFromPace(held: number, todayISO: string): number | null {
  const bounds = schoolYearBounds(todayISO);
  if (!bounds || !(held > 0)) return null;
  const elapsed = teachingDaysBetween(bounds.start, todayISO);
  const left = teachingDaysBetween(todayISO, bounds.end);
  if (elapsed < 10) return null;
  return Math.round((held / elapsed) * left);
}

// ── Forecast ───────────────────────────────────────────────────────────

export type RemainingSource = 'lectio' | 'modulregnskab' | 'pace' | 'none';

export interface Budget {
  threshold: number;
  /** Units (modules or hours) you can still miss this year and stay under. */
  amount: number | null;
  /** Already at/over the line even if you never miss again. */
  unreachable: boolean;
}

export interface Forecast {
  absent: number;
  held: number;
  /** Planned for the whole year (held + remaining). */
  yearTotal: number | null;
  remaining: number | null;
  remainingSource: RemainingSource;
  /** Opgjort %, i.e. absence so far. */
  currentPct: number;
  /** Year-end % if you miss nothing more. */
  bestCaseYearEndPct: number | null;
  /** Year-end % if you keep missing at today's rate. */
  paceYearEndPct: number | null;
  risk: RiskLevel;
  budgets: Budget[];
  /** Opgjort % after missing the next single unit. */
  nextMissPct: number | null;
}

export interface ForecastInput {
  /** Opgjort fraction, e.g. "16,5/144". */
  assessed: string;
  /** For året fraction, e.g. "16,5/521". */
  year?: string;
  /** Opgjort percent as shown by Lectio — used when the fraction is missing. */
  assessedPct?: string;
  /** Planned modules still to come from a cached modulregnskab. */
  modulregnskabRemaining?: number | null;
  todayISO?: string;
}

export function buildForecast(
  input: ForecastInput,
  thresholds: AbsenceThresholds,
  unit: 'modules' | 'hours' = 'modules',
): Forecast | null {
  const assessed = parseFraction(input.assessed);
  if (!assessed) return null;
  const { amount: absent, total: held } = assessed;
  const currentPct = held > 0 ? (absent / held) * 100 : (parsePercent(input.assessedPct) ?? 0);

  let yearTotal: number | null = null;
  let remainingSource: RemainingSource = 'none';
  const year = parseFraction(input.year);
  if (year && year.total > 0 && year.total + EPS >= held) {
    yearTotal = year.total;
    remainingSource = 'lectio';
  } else if (input.modulregnskabRemaining != null && input.modulregnskabRemaining >= 0) {
    yearTotal = held + input.modulregnskabRemaining;
    remainingSource = 'modulregnskab';
  } else if (input.todayISO) {
    const est = estimateRemainingFromPace(held, input.todayISO);
    if (est != null) {
      yearTotal = held + est;
      remainingSource = 'pace';
    }
  }

  const remaining = yearTotal != null ? Math.max(0, yearTotal - held) : null;
  const budgetFn = unit === 'hours' ? maxHoursBefore : maxWholeUnitsBefore;
  const budgets: Budget[] = [thresholds.warn, thresholds.critical].map((threshold) => {
    if (yearTotal == null || !(yearTotal > 0)) return { threshold, amount: null, unreachable: false };
    const amount = budgetFn(absent, yearTotal, threshold);
    const unreachable = (absent / yearTotal) * 100 >= threshold - EPS;
    // You can't miss more than what's left of the year.
    const capped = amount != null && remaining != null ? Math.min(amount, remaining) : amount;
    return { threshold, amount: capped, unreachable };
  });

  return {
    absent,
    held,
    yearTotal,
    remaining,
    remainingSource,
    currentPct,
    bestCaseYearEndPct: yearTotal ? (absent / yearTotal) * 100 : null,
    paceYearEndPct: yearTotal && held > 0 && remaining != null
      ? ((absent + (absent / held) * remaining) / yearTotal) * 100
      : null,
    risk: riskLevel(currentPct, thresholds),
    budgets,
    nextMissPct: unit === 'modules' ? pctAfterMissing(absent, held, 1) : null,
  };
}

// ── Trend ──────────────────────────────────────────────────────────────

export interface TrendRecord {
  dateISO: string;
  hold?: string;
  fravaerPct: number;
  fravaerType: 'fravaer' | 'godskrevet';
}

export type TrendDirection = 'up' | 'down' | 'flat' | 'unknown';

export interface Trend {
  direction: TrendDirection;
  /** Modules missed in the recent window. */
  recent: number;
  /** Expected modules for a window of the same length, from the earlier part. */
  baseline: number;
}

function addDaysISO(iso: string, days: number): string {
  const d = parseISODate(iso)!;
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Is absence picking up? Compares modules missed in the last `windowDays`
 * with the earlier rate since `startISO` (default: school-year start), both
 * normalised per teaching day so holidays don't fake a drop. Godskrevet
 * registrations don't count. Needs ≥ 20 earlier teaching days, else 'unknown'.
 */
export function absenceTrend(
  records: readonly TrendRecord[],
  todayISO: string,
  opts: { windowDays?: number; startISO?: string } = {},
): Trend {
  const windowDays = opts.windowDays ?? 28;
  const start = opts.startISO ?? schoolYearBounds(todayISO)?.start;
  if (!start || !parseISODate(todayISO)) return { direction: 'unknown', recent: 0, baseline: 0 };
  const tomorrow = addDaysISO(todayISO, 1);
  const windowStart = addDaysISO(tomorrow, -windowDays);

  let recent = 0;
  let earlier = 0;
  for (const r of records) {
    if (r.fravaerType === 'godskrevet' || !r.dateISO) continue;
    const amount = Math.max(0, Math.min(100, r.fravaerPct || 0)) / 100;
    if (r.dateISO >= windowStart && r.dateISO < tomorrow) recent += amount;
    else if (r.dateISO >= start && r.dateISO < windowStart) earlier += amount;
  }

  const earlierDays = teachingDaysBetween(start, windowStart);
  const recentDays = teachingDaysBetween(windowStart, tomorrow);
  if (earlierDays < 20 || recentDays < 5) return { direction: 'unknown', recent, baseline: 0 };
  const baseline = (earlier / earlierDays) * recentDays;

  let direction: TrendDirection = 'flat';
  if (recent > baseline * 1.3 && recent - baseline >= 1) direction = 'up';
  else if (recent < baseline * 0.7 && baseline - recent >= 1) direction = 'down';
  return { direction, recent, baseline };
}

/** Lowercased, whitespace-collapsed hold for matching records ↔ holds. */
export function holdMatchKey(hold: string): string {
  return hold.replace(/\s+/g, ' ').trim().toLowerCase();
}
