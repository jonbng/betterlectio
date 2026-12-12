// ── Grade calculation core (pure, no DOM) ──────────────────────────────
// Danish 7-trinsskala parsing, weighted averages and the official
// "eksamensresultat" rules for the gymnasiale uddannelser.
//
// Sources (checked Dec 2026):
// - BEK nr. 3 af 05/01/2026 om gymnasiale prøver m.v.
//     § 66: weights — A-niveau 2, B-niveau 1,5, C-niveau 1, SRP/SOP/EOP 2,
//           SSO + eksamensprojekt (hf) 1,5, NF-faggruppe (hf) 1,5,
//           KS-faggruppe (hf) 2, erhvervscase (hhx) 1,5. Stk. 2: a subject that
//           ends with more than one grade splits its weight equally.
//           Stk. 4: the internal test in the grundforløb's flerfaglige forløb
//           (NV / AP) counts with weight 0,25.
//     § 67: "Foreløbigt eksamensresultat" = weighted average of every grade on
//           the diploma, incl. afsluttende standpunktskarakterer (årskarakterer).
//     § 68: "Eksamensresultat" = foreløbigt × 1,03 with five A-level subjects,
//           × 1,06 with six or more (stx/hhx/htx). For 2-årig hf: two A-levels
//           → 1,03, three or more → 1,06. Everyone else: no bonus.
// - BEK nr. 262 af 20/03/2007 (karakterskala): averages use one decimal, and
//   the bestå-krav (2,0) cannot be met by rounding up.
// - The "1,08 hurtig-start bonus" was abolished by political agreement in
//   December 2018; it no longer applies to any application, so we never use it.

export const SEVEN_STEP_SCALE = [12, 10, 7, 4, 2, 0, -3] as const;
export type ScaleGrade = (typeof SEVEN_STEP_SCALE)[number];

export type ParsedGrade =
  | { kind: 'scale'; value: ScaleGrade; label: string; converted: boolean }
  | { kind: 'pass'; passed: boolean; label: string }
  | { kind: 'participated'; label: string };

const SCALE_LABELS: Record<string, ScaleGrade> = {
  '12': 12,
  '10': 10,
  '7': 7,
  '07': 7,
  '4': 4,
  '04': 4,
  '02': 2,
  '2': 2,
  '00': 0,
  '0': 0,
  '-3': -3,
};

/** Canonical display label for a 7-trinsskala value ("02", "00", "-3"). */
export function formatScaleGrade(value: number): string {
  switch (value) {
    case 2: return '02';
    case 0: return '00';
    case -3: return '-3';
    default: return String(value);
  }
}

/**
 * Parse a raw grade cell. Returns `null` for empty cells and placeholders
 * ("-", "–", "--"), and for anything we don't recognise (13-skala leftovers,
 * ECTS letters) so it never silently pollutes an average.
 */
export function parseGrade(raw: string | null | undefined): ParsedGrade | null {
  if (raw == null) return null;
  const text = String(raw)
    .replace(/ /g, ' ')
    .replace(/[−–‒]/g, '-') // unicode minus / dashes → "-"
    .trim();
  if (!text || /^-+$/.test(text)) return null;

  // "12*" = converted from the 13-skala; still a valid 7-trinsskala value.
  const converted = text.includes('*');
  const core = text.replace(/\*/g, '').replace(/\s+/g, '');
  if (core in SCALE_LABELS) {
    const value = SCALE_LABELS[core];
    return { kind: 'scale', value, label: formatScaleGrade(value), converted };
  }

  const lower = text.toLowerCase();
  if (/^(ikke\s+bestået|ib|ikke\s+godkendt)$/.test(lower)) {
    return { kind: 'pass', passed: false, label: text };
  }
  if (/^(bestået|b|godkendt|g)$/.test(lower)) {
    return { kind: 'pass', passed: true, label: text };
  }
  if (/^(deltaget|delt\.?)$/.test(lower)) {
    return { kind: 'participated', label: text };
  }
  return null;
}

/** Numeric 7-trinsskala value, or null for pass/fail, empty and unknown cells. */
export function gradeValue(raw: string | null | undefined): ScaleGrade | null {
  const parsed = parseGrade(raw);
  return parsed?.kind === 'scale' ? parsed.value : null;
}

/** Parse a Danish decimal ("0,25", "1.5", " 2 "). Returns null when not a number. */
export function parseDanishNumber(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const text = String(raw).replace(/ /g, ' ').trim().replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Lectio grade tooltips look like `XPRSFag: 5887C Mediefag Kilde: Karakter Vægt: 1`. */
export function weightFromTooltip(tooltip: string | null | undefined): number | null {
  if (!tooltip) return null;
  const m = tooltip.match(/Vægt:\s*(\d+(?:[.,]\d+)?)/i);
  if (!m) return null;
  return parseDanishNumber(m[1]);
}

export type Level = 'A' | 'B' | 'C';

/**
 * Level of a subject from its Lectio name ("Matematik A", "Dansk A, Skriftlig",
 * "Engelsk B - mundtlig") or an XPRS code in a tooltip ("XPRSFag: 5887C").
 */
export function parseLevel(text: string | null | undefined): Level | null {
  if (!text) return null;
  const xprs = text.match(/XPRSFag:\s*\d+([ABC])\b/);
  if (xprs) return xprs[1] as Level;
  // Standalone A/B/C token, not part of a word like "Mat" or a hold code like "1g6".
  const m = text.match(/(?:^|[\s,(])([ABC])(?=$|[\s,).-])/);
  return m ? (m[1] as Level) : null;
}

/** § 66 weight per subject level. */
export function levelWeight(level: Level | null): number | null {
  switch (level) {
    case 'A': return 2;
    case 'B': return 1.5;
    case 'C': return 1;
    default: return null;
  }
}

/**
 * Weight for diploma lines that have no level (§ 66 nr. 4–11 + stk. 4).
 * Returns null when the name isn't a known project/faggruppe.
 */
export function specialItemWeight(name: string): number | null {
  const n = name.toLowerCase();
  if (/studieretningsprojekt|\bsrp\b/.test(n)) return 2;
  if (/studieområdeprojekt|\bsop\b/.test(n)) return 2;
  if (/erhvervsområdeprojekt|\beop\b/.test(n)) return 2;
  if (/større skriftlig opgave|\bsso\b/.test(n)) return 1.5;
  if (/eksamensprojekt/.test(n)) return 1.5;
  if (/erhvervscase/.test(n)) return 1.5;
  if (/naturvidenskabelig faggruppe/.test(n)) return 1.5;
  if (/kultur- og samfundsfag|\bks\b/.test(n)) return 2;
  if (/naturvidenskabeligt grundforløb|almen sprogforståelse|\bnv\b|\bap\b/.test(n)) return 0.25;
  return null;
}

/**
 * Round half away from zero ("almindelig afrunding"), robust to binary float
 * noise: 7.45 → 7.5, 7.449999 → 7.4, -0.05 → -0.1.
 */
export function roundHalfUp(value: number, decimals = 1): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  const scaled = Math.abs(value) * factor;
  // Snap values within 1e-9 of a .5 boundary up, so 2.675 doesn't become 2.67.
  const rounded = Math.floor(scaled + 0.5 + 1e-9);
  const result = (Math.sign(value) * rounded) / factor;
  return Object.is(result, -0) ? 0 : result;
}

/** "7,4" — Danish decimal comma with a fixed number of decimals. */
export function formatDecimalDa(value: number, decimals = 1): string {
  return roundHalfUp(value, decimals).toFixed(decimals).replace('.', ',');
}

export interface WeightedGrade {
  value: number;
  weight: number;
}

export interface WeightedAverage {
  /** Exact weighted mean (no rounding). */
  raw: number;
  /** Rounded to one decimal, the way the diploma shows it. */
  rounded: number;
  totalWeight: number;
  weightedSum: number;
  count: number;
}

/** Weighted mean; ignores items with non-positive / non-finite weights. */
export function weightedAverage(items: readonly WeightedGrade[]): WeightedAverage | null {
  let weightedSum = 0;
  let totalWeight = 0;
  let count = 0;
  for (const item of items) {
    if (!Number.isFinite(item.value) || !Number.isFinite(item.weight) || item.weight <= 0) continue;
    weightedSum += item.value * item.weight;
    totalWeight += item.weight;
    count++;
  }
  if (count === 0 || totalWeight <= 0) return null;
  const raw = weightedSum / totalWeight;
  return { raw, rounded: roundHalfUp(raw, 1), totalWeight, weightedSum, count };
}

export type Education = 'stx' | 'hhx' | 'htx' | 'hf' | 'eux' | 'unknown';

/** Guess the education from a diploma "Bevistype" name ("STX v2", "HF-eksamen"). */
export function detectEducation(text: string | null | undefined): Education {
  const t = (text || '').toLowerCase();
  if (/\beux\b/.test(t)) return 'eux';
  if (/\bhhx\b|merkantil/.test(t)) return 'hhx';
  if (/\bhtx\b|teknisk/.test(t)) return 'htx';
  if (/\bhf\b|hf-|forberedelseseksamen/.test(t)) return 'hf';
  if (/\bstx\b|almen studentereksamen/.test(t)) return 'stx';
  return 'unknown';
}

/**
 * § 68 "Bonus A" multiplier. stx/hhx/htx: 5 A-levels → 1,03, ≥ 6 → 1,06.
 * 2-årig hf (with a fagpakke incl. overbygning): 2 → 1,03, ≥ 3 → 1,06.
 * eux depends on the individual erhvervsuddannelse, and 'unknown' can't be
 * decided, so both return 1 (no bonus) rather than guessing.
 */
export function bonusAFactor(aLevelCount: number, education: Education): number {
  if (!Number.isFinite(aLevelCount) || aLevelCount <= 0) return 1;
  if (education === 'stx' || education === 'hhx' || education === 'htx') {
    if (aLevelCount >= 6) return 1.06;
    if (aLevelCount >= 5) return 1.03;
    return 1;
  }
  if (education === 'hf') {
    if (aLevelCount >= 3) return 1.06;
    if (aLevelCount >= 2) return 1.03;
    return 1;
  }
  return 1;
}

/** A-levels needed for the next bonus step, or null if already maxed / n.a. */
export function nextBonusStep(aLevelCount: number, education: Education): { needed: number; factor: number } | null {
  const steps: Array<[number, number]> =
    education === 'hf'
      ? [[2, 1.03], [3, 1.06]]
      : education === 'stx' || education === 'hhx' || education === 'htx'
        ? [[5, 1.03], [6, 1.06]]
        : [];
  for (const [count, factor] of steps) {
    if (aLevelCount < count) return { needed: count - aLevelCount, factor };
  }
  return null;
}

/**
 * Eksamensresultat (= the kvotient KOT uses for kvote 1): the one-decimal
 * foreløbigt result times the Bonus A factor, rounded to one decimal again.
 */
export function examResultWithBonus(preliminaryRaw: number, factor: number): number {
  const preliminary = roundHalfUp(preliminaryRaw, 1);
  if (factor === 1) return preliminary;
  return roundHalfUp(preliminary * factor, 1);
}

/** Bestå-krav: weighted average ≥ 2,0 on the exact (unrounded) value. */
export function meetsPassRequirement(averageRaw: number): boolean {
  return averageRaw >= 2 - 1e-9;
}

/**
 * Average needed on `openWeight` worth of not-yet-final grades to land on
 * `target` overall. Returns null when there's nothing open. The result can be
 * above 12 (unreachable) or below -3 (guaranteed) — callers decide wording.
 */
export function requiredAverage(
  fixedWeightedSum: number,
  fixedWeight: number,
  openWeight: number,
  target: number,
): number | null {
  if (!(openWeight > 0)) return null;
  return (target * (fixedWeight + openWeight) - fixedWeightedSum) / openWeight;
}

/** Smallest 7-trinsskala grade ≥ `average`, or null if above 12. */
export function lowestGradeAtLeast(average: number): ScaleGrade | null {
  const ascending = [...SEVEN_STEP_SCALE].reverse();
  for (const g of ascending) {
    if (g >= average - 1e-9) return g;
  }
  return null;
}
