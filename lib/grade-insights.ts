// ── Grade insights: projection + what-if (pure, no DOM) ────────────────
// Turns the parsed grade report (KarakterGV rows + "Linjer på bevis") into the
// list of grades that would end up on the eksamensbevis, then summarises it
// with the rules in grade-calc.ts. Everything here is client-side only.

import {
  bonusAFactor,
  detectEducation,
  examResultWithBonus,
  gradeValue,
  levelWeight,
  meetsPassRequirement,
  nextBonusStep,
  parseDanishNumber,
  parseGrade,
  parseLevel,
  requiredAverage,
  specialItemWeight,
  weightFromTooltip,
  weightedAverage,
  type Education,
  type Level,
  type WeightedAverage,
} from './grade-calc';

// Structural copies of the KaraktererPage types, so lib/ never imports a component.
export interface InsightGradeCell {
  grade: string;
  tooltip: string;
}
export interface InsightGradeRow {
  hold: string;
  fag: string;
  grades: Record<string, InsightGradeCell | undefined>;
}
export interface InsightColumn {
  key: string;
  label: string;
}
export interface InsightDiplomaLine {
  fag: string;
  aarsVaegt: string;
  aarsKarakter: string;
  eksVaegt: string;
  eksKarakter: string;
}

export type ItemSlot = 'aars' | 'eksamen' | 'intern';
/**
 * Where a grade comes from:
 * - `final`: årskarakter / eksamen / intern prøve — will be on the bevis as-is
 * - `standpunkt`: latest standpunkt standing in for a not-yet-given årskarakter
 * - `diploma`: a line from "Linjer på bevis" not present in the grade table
 * - `hypothetical`: added by the student in what-if mode
 */
export type ItemSource = 'final' | 'standpunkt' | 'diploma' | 'hypothetical';

export interface ProjectionItem {
  /** Stable id used as the what-if override key. */
  id: string;
  subject: string;
  level: Level | null;
  /** "Skriftlig" / "Mundtlig" / "" */
  variant: string;
  hold: string;
  slot: ItemSlot;
  source: ItemSource;
  /** Grade column the value came from (e.g. "2.standpunkt"), for labels. */
  column: string;
  /** Canonical 7-trinsskala label ("02") — or the raw text for pass/fail. */
  grade: string;
  /** Numeric value, null for pass/fail ("Bestået") — those don't count. */
  value: number | null;
  weight: number;
  weightSource: 'lectio' | 'rule';
  /** Set by applyWhatIf when the student changed this grade. */
  overridden?: boolean;
  /** Original grade before a what-if override. */
  originalGrade?: string;
}

const STANDPUNKT_KEYS = ['3.standpunkt', '2.standpunkt', '1.standpunkt'];

/** "Dansk A, Skriftlig" → { subject: "Dansk", level: "A", variant: "Skriftlig" } */
export function splitSubject(fag: string): { subject: string; level: Level | null; variant: string } {
  const clean = fag.replace(/\s+/g, ' ').trim();
  const variantMatch = clean.match(/,\s*(skriftlig|mundtlig|skr\.?|mdt\.?)\s*$/i);
  let variant = '';
  if (variantMatch) {
    variant = /^s/i.test(variantMatch[1]) ? 'Skriftlig' : 'Mundtlig';
  }
  const base = variantMatch ? clean.slice(0, variantMatch.index).trim() : clean;
  const level = parseLevel(base);
  const subject = level ? base.replace(new RegExp(`\\s+${level}(?=$|[\\s,).-])`), '').trim() : base;
  return { subject, level, variant };
}

/** Identity used to match the same subject between the grade table and the bevis. */
export function subjectKey(fag: string): string {
  const { subject, level, variant } = splitSubject(fag);
  return `${subject.toLowerCase()}|${level ?? ''}|${variant.toLowerCase()}`;
}

function ruleWeight(subject: string, level: Level | null, siblings: number, slot: ItemSlot): number {
  if (slot === 'intern') {
    return specialItemWeight(subject) ?? 0.25;
  }
  const base = levelWeight(level) ?? specialItemWeight(subject) ?? 1;
  // § 66 stk. 2: a subject with more than one grade (skriftlig + mundtlig)
  // splits its weight equally between them.
  return base / Math.max(1, siblings);
}

function makeItem(
  row: InsightGradeRow,
  slot: ItemSlot,
  source: ItemSource,
  column: string,
  cell: InsightGradeCell,
  siblings: number,
): ProjectionItem | null {
  const parsed = parseGrade(cell.grade);
  if (!parsed) return null;
  const { subject, level, variant } = splitSubject(row.fag);
  const lectioWeight = weightFromTooltip(cell.tooltip);
  const tooltipLevel = parseLevel(cell.tooltip);
  const effectiveLevel = level ?? tooltipLevel;
  return {
    id: `${row.hold}|${row.fag}|${slot}`,
    subject,
    level: effectiveLevel,
    variant,
    hold: row.hold,
    slot,
    source,
    column,
    grade: parsed.label,
    value: parsed.kind === 'scale' ? parsed.value : null,
    weight: lectioWeight != null && lectioWeight > 0
      ? lectioWeight
      : ruleWeight(subject, effectiveLevel, siblings, slot),
    weightSource: lectioWeight != null && lectioWeight > 0 ? 'lectio' : 'rule',
  };
}

/**
 * Build the projected bevis from the live grade table plus any bevis lines the
 * table doesn't cover. Rules:
 * - Årskarakter slot: årskarakter → afsluttende → latest standpunkt (estimate).
 * - Exam slot: the eksamen column counts only when the row is finished (has an
 *   årskarakter) or the header is unambiguously "Eksamenskarakter". Lectio
 *   sometimes labels it "Eksamens-/årsprøvekarakter", and årsprøver in
 *   continuing subjects are never on the bevis.
 * - Intern prøve counts (NV/AP etc., weight 0,25 unless Lectio says otherwise).
 * - Weights: Lectio's own "Vægt:" from the cell tooltip; otherwise § 66 by
 *   level, split between skriftlig/mundtlig siblings.
 */
export function buildProjection(
  rows: readonly InsightGradeRow[],
  columns: readonly InsightColumn[],
  diplomaLines: readonly InsightDiplomaLine[] = [],
): ProjectionItem[] {
  const items: ProjectionItem[] = [];
  const examColumn = columns.find((c) => c.key === 'eksamenskarakter');
  const examIsAmbiguous = !!examColumn && /årsprøve/i.test(examColumn.label);

  // Count skriftlig/mundtlig siblings per subject for the § 66 stk. 2 split.
  const siblingCount = new Map<string, number>();
  for (const row of rows) {
    const { subject, level } = splitSubject(row.fag);
    const k = `${row.hold}|${subject}|${level ?? ''}`;
    siblingCount.set(k, (siblingCount.get(k) ?? 0) + 1);
  }

  const seen = new Set<string>();
  for (const row of rows) {
    const { subject, level } = splitSubject(row.fag);
    const siblings = siblingCount.get(`${row.hold}|${subject}|${level ?? ''}`) ?? 1;
    const g = row.grades;
    const has = (k: string) => !!g[k] && parseGrade(g[k]!.grade) != null;

    let finished = false;
    if (has('årskarakter')) {
      const it = makeItem(row, 'aars', 'final', 'årskarakter', g['årskarakter']!, siblings);
      if (it) { items.push(it); finished = true; }
    } else if (has('afsluttende')) {
      const it = makeItem(row, 'aars', 'final', 'afsluttende', g['afsluttende']!, siblings);
      if (it) { items.push(it); finished = true; }
    } else {
      const key = STANDPUNKT_KEYS.find(has);
      if (key) {
        const it = makeItem(row, 'aars', 'standpunkt', key, g[key]!, siblings);
        if (it) items.push(it);
      }
    }

    if (has('eksamenskarakter') && (finished || !examIsAmbiguous)) {
      const it = makeItem(row, 'eksamen', 'final', 'eksamenskarakter', g['eksamenskarakter']!, siblings);
      if (it) items.push(it);
    }

    if (has('intern prøve')) {
      const it = makeItem(row, 'intern', 'final', 'intern prøve', g['intern prøve']!, siblings);
      if (it) items.push(it);
    }

    seen.add(subjectKey(row.fag));
    // A bevis line without a variant ("Samfundsfag C") also matches table rows
    // that have one ("Samfundsfag C, Mundtlig").
    const { subject: s, level: l } = splitSubject(row.fag);
    seen.add(`${s.toLowerCase()}|${l ?? ''}|`);
  }

  diplomaLines.forEach((line, index) => {
    const { subject, level, variant } = splitSubject(line.fag);
    if (seen.has(subjectKey(line.fag)) || seen.has(`${subject.toLowerCase()}|${level ?? ''}|`)) return;
    const push = (slot: ItemSlot, gradeRaw: string, weightRaw: string) => {
      const parsed = parseGrade(gradeRaw);
      if (!parsed) return;
      const w = parseDanishNumber(weightRaw);
      items.push({
        id: `bevis|${index}|${line.fag}|${slot}`,
        subject,
        level,
        variant,
        hold: '',
        slot,
        source: 'diploma',
        column: slot === 'aars' ? 'årskarakter' : 'eksamenskarakter',
        grade: parsed.label,
        value: parsed.kind === 'scale' ? parsed.value : null,
        weight: w != null && w > 0 ? w : ruleWeight(subject, level, 1, slot),
        weightSource: w != null && w > 0 ? 'lectio' : 'rule',
      });
    };
    push('aars', line.aarsKarakter, line.aarsVaegt);
    push('eksamen', line.eksKarakter, line.eksVaegt);
  });

  return items;
}

// ── What-if ────────────────────────────────────────────────────────────

export interface HypotheticalGrade {
  id: string;
  subject: string;
  level: Level | null;
  slot: ItemSlot;
  grade: string;
  /** Optional explicit weight; defaults to the § 66 level weight. */
  weight?: number;
}

export interface WhatIfState {
  /** item id → replacement grade label, or EXCLUDE to leave it out. */
  overrides: Record<string, string>;
  added: HypotheticalGrade[];
}

export const EXCLUDE = '__exclude__';
export const EMPTY_WHAT_IF: WhatIfState = { overrides: {}, added: [] };

export function hypotheticalWeight(h: Pick<HypotheticalGrade, 'subject' | 'level' | 'weight'>): number {
  if (h.weight != null && Number.isFinite(h.weight) && h.weight > 0) return h.weight;
  return levelWeight(h.level) ?? specialItemWeight(h.subject) ?? 1;
}

export function applyWhatIf(items: readonly ProjectionItem[], state: WhatIfState): ProjectionItem[] {
  const out: ProjectionItem[] = [];
  for (const item of items) {
    const override = state.overrides[item.id];
    if (override === undefined) {
      out.push(item);
      continue;
    }
    if (override === EXCLUDE) continue;
    const parsed = parseGrade(override);
    if (!parsed) {
      out.push(item);
      continue;
    }
    out.push({
      ...item,
      grade: parsed.label,
      value: parsed.kind === 'scale' ? parsed.value : null,
      overridden: parsed.label !== item.grade,
      originalGrade: item.grade,
    });
  }
  for (const h of state.added) {
    const value = gradeValue(h.grade);
    if (value == null || !h.subject.trim()) continue;
    out.push({
      id: h.id,
      subject: h.subject.trim(),
      level: h.level,
      variant: '',
      hold: '',
      slot: h.slot,
      source: 'hypothetical',
      column: '',
      grade: parseGrade(h.grade)!.label,
      value,
      weight: hypotheticalWeight(h),
      weightSource: 'rule',
    });
  }
  return out;
}

/** Drop overrides for items that no longer exist and malformed additions. */
export function sanitizeWhatIf(raw: unknown, validIds: ReadonlySet<string>): WhatIfState {
  if (!raw || typeof raw !== 'object') return { overrides: {}, added: [] };
  const r = raw as Partial<WhatIfState>;
  const overrides: Record<string, string> = {};
  if (r.overrides && typeof r.overrides === 'object') {
    for (const [id, value] of Object.entries(r.overrides)) {
      if (typeof value !== 'string' || !validIds.has(id)) continue;
      if (value === EXCLUDE || parseGrade(value)) overrides[id] = value;
    }
  }
  const added: HypotheticalGrade[] = [];
  if (Array.isArray(r.added)) {
    for (const h of r.added.slice(0, 40)) {
      if (!h || typeof h !== 'object') continue;
      const { id, subject, level, slot, grade, weight } = h as HypotheticalGrade;
      if (typeof id !== 'string' || typeof subject !== 'string' || typeof grade !== 'string') continue;
      if (gradeValue(grade) == null) continue;
      added.push({
        id,
        subject: subject.slice(0, 60),
        level: level === 'A' || level === 'B' || level === 'C' ? level : null,
        slot: slot === 'eksamen' || slot === 'intern' ? slot : 'aars',
        grade,
        weight: typeof weight === 'number' && weight > 0 && weight <= 4 ? weight : undefined,
      });
    }
  }
  return { overrides, added };
}

// ── Summary ────────────────────────────────────────────────────────────

export interface GradeSummary {
  overall: WeightedAverage | null;
  byLevel: Record<Level | 'other', WeightedAverage | null>;
  /** Only grades that are final (årskarakter/eksamen/intern/bevis). */
  finalOnly: WeightedAverage | null;
  /** Only exam grades (prøvekarakterer). */
  examOnly: WeightedAverage | null;
  education: Education;
  aLevelCount: number;
  bonusFactor: number;
  nextBonus: { needed: number; factor: number } | null;
  /** Estimated "Eksamensresultat" = kvotient for kvote 1 (one decimal). */
  kvotient: number | null;
  passes: boolean | null;
  countedItems: number;
  estimatedItems: number;
  passFailItems: number;
}

function toWeighted(items: readonly ProjectionItem[]) {
  return items
    .filter((i) => i.value != null)
    .map((i) => ({ value: i.value as number, weight: i.weight }));
}

/** Distinct A-level subjects (by name), the way § 68 counts "fag på A-niveau". */
export function countALevels(items: readonly ProjectionItem[]): number {
  const names = new Set<string>();
  for (const i of items) {
    if (i.level === 'A') names.add(i.subject.toLowerCase());
  }
  return names.size;
}

export function summarize(items: readonly ProjectionItem[], education: Education): GradeSummary {
  const overall = weightedAverage(toWeighted(items));
  const byLevel: GradeSummary['byLevel'] = {
    A: weightedAverage(toWeighted(items.filter((i) => i.level === 'A'))),
    B: weightedAverage(toWeighted(items.filter((i) => i.level === 'B'))),
    C: weightedAverage(toWeighted(items.filter((i) => i.level === 'C'))),
    other: weightedAverage(toWeighted(items.filter((i) => i.level == null))),
  };
  const finalOnly = weightedAverage(toWeighted(items.filter((i) => i.source !== 'standpunkt' && i.source !== 'hypothetical')));
  const examOnly = weightedAverage(toWeighted(items.filter((i) => i.slot === 'eksamen')));
  const aLevelCount = countALevels(items);
  const bonusFactor = bonusAFactor(aLevelCount, education);
  return {
    overall,
    byLevel,
    finalOnly,
    examOnly,
    education,
    aLevelCount,
    bonusFactor,
    nextBonus: nextBonusStep(aLevelCount, education),
    kvotient: overall ? examResultWithBonus(overall.raw, bonusFactor) : null,
    passes: overall ? meetsPassRequirement(overall.raw) : null,
    countedItems: items.filter((i) => i.value != null).length,
    estimatedItems: items.filter((i) => i.value != null && (i.source === 'standpunkt' || i.source === 'hypothetical')).length,
    passFailItems: items.filter((i) => i.value == null).length,
  };
}

/**
 * Average the student needs across all not-yet-final grades (standpunkt
 * estimates) to end at `targetKvotient` incl. Bonus A. Null when nothing is open.
 */
export function requiredOnOpenGrades(
  items: readonly ProjectionItem[],
  targetKvotient: number,
  bonusFactor: number,
): number | null {
  let fixedSum = 0;
  let fixedWeight = 0;
  let openWeight = 0;
  for (const i of items) {
    if (i.value == null || !(i.weight > 0)) continue;
    if (i.source === 'standpunkt' && !i.overridden) {
      openWeight += i.weight;
    } else {
      fixedSum += i.value * i.weight;
      fixedWeight += i.weight;
    }
  }
  // Undo the bonus: the foreløbige result must be at least target / factor.
  // (Rounding to one decimal happens afterwards, so this is a safe lower bound.)
  const target = targetKvotient / (bonusFactor || 1);
  return requiredAverage(fixedSum, fixedWeight, openWeight, target);
}

/** Education from the diploma names; first recognised one wins. */
export function educationFromDiplomas(names: readonly string[]): Education {
  for (const n of names) {
    const e = detectEducation(n);
    if (e !== 'unknown') return e;
  }
  return 'unknown';
}

// ── Lectio's official number wins ──────────────────────────────────────

/** Lectio's own "Eksamensresultat" line, parsed to numbers. */
export interface OfficialExamResult {
  /** "Eksamensresultat ekskl. bonus". */
  ekskl: number;
  /** "inkl. evt. bonus", when Lectio shows a different number. */
  inkl: number | null;
}

/** Why our own figure differs from Lectio's (what it adds on top). */
export type EstimateReason = 'standpunkt' | 'whatif';

export interface ResultView {
  /** The big number. Lectio's official result whenever it reports one. */
  headline: number;
  headlineSource: 'lectio' | 'estimate';
  /**
   * Our projection shown underneath an official headline, only when it
   * actually includes something Lectio doesn't (standpunkt guesses or what-if
   * changes). Null when it would merely restate (or contradict) Lectio.
   */
  estimate: number | null;
  estimateReason: EstimateReason | null;
  /** Kvote-1 kvotient; `kvotientIsEstimate` when it includes guesses. */
  kvotient: number | null;
  kvotientIsEstimate: boolean;
}

/**
 * Reconcile our projection with Lectio's official Eksamensresultat. Lectio's
 * number only counts grades that are already final (the "Linjer på bevis");
 * ours also counts the latest standpunkt for unfinished subjects. So:
 * - Lectio reports a result → it is the headline. Our figure is shown only as
 *   a labelled estimate when it adds standpunkt guesses or what-if changes;
 *   with everything final it would just duplicate Lectio (or, if our rule
 *   weights differ, contradict it), so it is hidden.
 * - No official result → our projection is the headline (an estimate).
 * - Kvotient: with no guesses we derive it from Lectio's number (Lectio's own
 *   "inkl. bonus" when shown), otherwise it's our estimate.
 */
export function reconcileWithOfficial(
  summary: GradeSummary,
  official: OfficialExamResult | null,
  whatIfActive: boolean,
): ResultView | null {
  const ours = summary.overall ? summary.overall.rounded : null;
  const reason: EstimateReason | null = whatIfActive
    ? 'whatif'
    : summary.estimatedItems > 0
      ? 'standpunkt'
      : null;

  if (official && Number.isFinite(official.ekskl)) {
    const estimate = reason && ours != null ? ours : null;
    const kvotientFromLectio = reason == null;
    return {
      headline: official.ekskl,
      headlineSource: 'lectio',
      estimate,
      estimateReason: estimate != null ? reason : null,
      kvotient: kvotientFromLectio
        ? official.inkl ?? examResultWithBonus(official.ekskl, summary.bonusFactor)
        : summary.kvotient,
      kvotientIsEstimate: !kvotientFromLectio,
    };
  }

  if (ours == null) return null;
  return {
    headline: ours,
    headlineSource: 'estimate',
    estimate: null,
    estimateReason: null,
    kvotient: summary.kvotient,
    kvotientIsEstimate: reason != null,
  };
}

/** Parse Lectio's "Eksamensresultat ekskl. bonus: 6,9 … inkl. evt. bonus: 7,2". */
export function parseOfficialExamResult(text: string | null | undefined): OfficialExamResult | null {
  if (!text) return null;
  const num = (s: string | undefined) => (s ? parseDanishNumber(s.replace(/[,.]$/, '')) : null);
  const ekskl = num(text.match(/ekskl[^:]*:\s*(-?[\d,.]+)/i)?.[1]);
  const inkl = num(text.match(/inkl[^:]*:\s*(-?[\d,.]+)/i)?.[1]);
  if (ekskl == null && inkl == null) {
    const only = num(text.match(/(-?\d+(?:[,.]\d+)?)/)?.[1]);
    return only != null ? { ekskl: only, inkl: null } : null;
  }
  const base = (ekskl ?? inkl)!;
  return { ekskl: base, inkl: inkl != null && inkl !== base ? inkl : null };
}
