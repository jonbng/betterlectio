import { describe, expect, test } from 'bun:test';
import {
  bonusAFactor,
  detectEducation,
  examResultWithBonus,
  formatDecimalDa,
  formatScaleGrade,
  gradeValue,
  levelWeight,
  lowestGradeAtLeast,
  meetsPassRequirement,
  nextBonusStep,
  parseDanishNumber,
  parseGrade,
  parseLevel,
  requiredAverage,
  roundHalfUp,
  specialItemWeight,
  weightFromTooltip,
  weightedAverage,
} from './grade-calc';

describe('parseGrade (7-trinsskala)', () => {
  test('all seven grades parse to their numeric value', () => {
    expect(['12', '10', '7', '4', '02', '00', '-3'].map(gradeValue)).toEqual([12, 10, 7, 4, 2, 0, -3]);
  });

  test('canonical labels keep the leading zero for 02/00', () => {
    expect(parseGrade('2')).toMatchObject({ kind: 'scale', value: 2, label: '02' });
    expect(parseGrade('0')).toMatchObject({ kind: 'scale', value: 0, label: '00' });
    expect(parseGrade('07')).toMatchObject({ value: 7, label: '7' });
  });

  test('-3 with unicode minus / en dash still parses', () => {
    expect(gradeValue('−3')).toBe(-3);
    expect(gradeValue('–3')).toBe(-3);
    expect(gradeValue(' -3 ')).toBe(-3);
  });

  test('13-skala conversions marked with * count as their 7-skala value', () => {
    expect(parseGrade('12*')).toEqual({ kind: 'scale', value: 12, label: '12', converted: true });
  });

  test('placeholders and empties are not grades', () => {
    for (const v of ['', ' ', '-', '–', '--', ' ', null, undefined]) {
      expect(parseGrade(v as string)).toBeNull();
    }
  });

  test('bestået / ikke bestået / deltaget are recognised but carry no value', () => {
    expect(parseGrade('Bestået')).toEqual({ kind: 'pass', passed: true, label: 'Bestået' });
    expect(parseGrade('Ikke bestået')).toEqual({ kind: 'pass', passed: false, label: 'Ikke bestået' });
    expect(parseGrade('IB')).toMatchObject({ kind: 'pass', passed: false });
    expect(parseGrade('Deltaget')).toMatchObject({ kind: 'participated' });
    expect(gradeValue('Bestået')).toBeNull();
  });

  test('unknown values (old 13-skala, ECTS letters) are rejected', () => {
    expect(parseGrade('13')).toBeNull();
    expect(parseGrade('11')).toBeNull();
    expect(parseGrade('C')).toBeNull();
    expect(parseGrade('6')).toBeNull();
  });

  test('formatScaleGrade', () => {
    expect([12, 10, 7, 4, 2, 0, -3].map(formatScaleGrade)).toEqual(['12', '10', '7', '4', '02', '00', '-3']);
  });
});

describe('numbers, weights, levels', () => {
  test('parseDanishNumber', () => {
    expect(parseDanishNumber('0,25')).toBe(0.25);
    expect(parseDanishNumber('1.5')).toBe(1.5);
    expect(parseDanishNumber(' 2 ')).toBe(2);
    expect(parseDanishNumber('-')).toBeNull();
    expect(parseDanishNumber('')).toBeNull();
    expect(parseDanishNumber('abc')).toBeNull();
  });

  test('weightFromTooltip reads Lectio cell tooltips', () => {
    expect(weightFromTooltip('XPRSFag: 5887C Mediefag Kilde: Karakter Vægt: 1')).toBe(1);
    expect(weightFromTooltip('Vægt: 0,25')).toBe(0.25);
    expect(weightFromTooltip('Kilde: Karakter')).toBeNull();
    expect(weightFromTooltip('')).toBeNull();
  });

  test('parseLevel from subject names and XPRS codes', () => {
    expect(parseLevel('Matematik A')).toBe('A');
    expect(parseLevel('Dansk A, Skriftlig')).toBe('A');
    expect(parseLevel('Engelsk B')).toBe('B');
    expect(parseLevel('Billedkunst C')).toBe('C');
    expect(parseLevel('XPRSFag: 5887C Mediefag')).toBe('C');
    expect(parseLevel('Almen sprogforståelse, skr.')).toBeNull();
    expect(parseLevel('Naturvidenskabeligt grundforløb')).toBeNull();
    expect(parseLevel('Arabisk')).toBeNull();
  });

  test('§ 66 level weights', () => {
    expect(levelWeight('A')).toBe(2);
    expect(levelWeight('B')).toBe(1.5);
    expect(levelWeight('C')).toBe(1);
    expect(levelWeight(null)).toBeNull();
  });

  test('§ 66 weights for projects and grundforløb', () => {
    expect(specialItemWeight('Studieretningsprojekt')).toBe(2);
    expect(specialItemWeight('Studieområdeprojekt')).toBe(2);
    expect(specialItemWeight('Større skriftlig opgave')).toBe(1.5);
    expect(specialItemWeight('Naturvidenskabeligt grundforløb')).toBe(0.25);
    expect(specialItemWeight('Almen sprogforståelse, skr.')).toBe(0.25);
    expect(specialItemWeight('Matematik')).toBeNull();
  });
});

describe('rounding', () => {
  test('rounds half away from zero to one decimal', () => {
    expect(roundHalfUp(7.45)).toBe(7.5);
    expect(roundHalfUp(7.44999)).toBe(7.4);
    expect(roundHalfUp(9.95)).toBe(10);
    expect(roundHalfUp(2.05)).toBe(2.1); // 2.05 is 2.04999… in binary
    expect(roundHalfUp(-0.05)).toBe(-0.1);
    expect(roundHalfUp(-0.04)).toBe(0);
    expect(roundHalfUp(2.675, 2)).toBe(2.68);
  });

  test('formatDecimalDa uses a decimal comma', () => {
    expect(formatDecimalDa(7.456)).toBe('7,5');
    expect(formatDecimalDa(7, 1)).toBe('7,0');
    expect(formatDecimalDa(7.456, 2)).toBe('7,46');
  });
});

describe('weightedAverage', () => {
  test('weights matter', () => {
    // A-level 12 (w2) + C-level 2 (w1) → (24 + 2) / 3 = 8.666…
    const avg = weightedAverage([
      { value: 12, weight: 2 },
      { value: 2, weight: 1 },
    ])!;
    expect(avg.raw).toBeCloseTo(8.6667, 4);
    expect(avg.rounded).toBe(8.7);
    expect(avg.totalWeight).toBe(3);
    expect(avg.count).toBe(2);
  });

  test('negative grades pull the average down', () => {
    const avg = weightedAverage([
      { value: -3, weight: 1 },
      { value: 0, weight: 1 },
      { value: 4, weight: 1 },
    ])!;
    expect(avg.raw).toBeCloseTo(1 / 3, 6);
    expect(avg.rounded).toBe(0.3);
  });

  test('zero / negative / NaN weights are ignored; empty → null', () => {
    expect(weightedAverage([])).toBeNull();
    expect(weightedAverage([{ value: 7, weight: 0 }])).toBeNull();
    const avg = weightedAverage([
      { value: 7, weight: 1 },
      { value: 12, weight: -1 },
      { value: 12, weight: Number.NaN },
    ])!;
    expect(avg.raw).toBe(7);
  });

  test('NV/AP at 0,25 barely moves the average', () => {
    const avg = weightedAverage([
      { value: 10, weight: 1 },
      { value: -3, weight: 0.25 },
    ])!;
    expect(avg.raw).toBeCloseTo(7.4, 6);
  });
});

describe('§ 68 Bonus A and the kvotient', () => {
  test('stx/hhx/htx: 5 A-levels → 1,03, 6+ → 1,06', () => {
    for (const edu of ['stx', 'hhx', 'htx'] as const) {
      expect(bonusAFactor(4, edu)).toBe(1);
      expect(bonusAFactor(5, edu)).toBe(1.03);
      expect(bonusAFactor(6, edu)).toBe(1.06);
      expect(bonusAFactor(8, edu)).toBe(1.06);
    }
  });

  test('hf: 2 A-levels → 1,03, 3+ → 1,06', () => {
    expect(bonusAFactor(1, 'hf')).toBe(1);
    expect(bonusAFactor(2, 'hf')).toBe(1.03);
    expect(bonusAFactor(3, 'hf')).toBe(1.06);
  });

  test('eux / unknown never guess a bonus', () => {
    expect(bonusAFactor(6, 'eux')).toBe(1);
    expect(bonusAFactor(6, 'unknown')).toBe(1);
    expect(bonusAFactor(0, 'stx')).toBe(1);
  });

  test('nextBonusStep', () => {
    expect(nextBonusStep(4, 'stx')).toEqual({ needed: 1, factor: 1.03 });
    expect(nextBonusStep(5, 'stx')).toEqual({ needed: 1, factor: 1.06 });
    expect(nextBonusStep(6, 'stx')).toBeNull();
    expect(nextBonusStep(1, 'hf')).toEqual({ needed: 1, factor: 1.03 });
    expect(nextBonusStep(3, 'eux')).toBeNull();
  });

  test('bonus applies to the one-decimal foreløbigt result and rounds again', () => {
    // 7.25 → 7.3 → 7.3 × 1.03 = 7.519 → 7.5
    expect(examResultWithBonus(7.25, 1.03)).toBe(7.5);
    // 9.96 → 10.0 × 1.06 = 10.6
    expect(examResultWithBonus(9.96, 1.06)).toBe(10.6);
    expect(examResultWithBonus(7.25, 1)).toBe(7.3);
    // There is no 1,08 factor anywhere — the hurtig-start bonus is gone.
    expect(bonusAFactor(99, 'stx')).toBeLessThan(1.08);
  });

  test('bestå-krav 2,0 can not be met by rounding', () => {
    expect(meetsPassRequirement(2)).toBe(true);
    expect(meetsPassRequirement(2.04)).toBe(true);
    expect(meetsPassRequirement(1.96)).toBe(false); // rounds to 2,0 but fails
  });
});

describe('detectEducation', () => {
  test('from diploma names', () => {
    expect(detectEducation('STX v2')).toBe('stx');
    expect(detectEducation('HHX')).toBe('hhx');
    expect(detectEducation('htx 2017')).toBe('htx');
    expect(detectEducation('HF-eksamen')).toBe('hf');
    expect(detectEducation('EUX Business')).toBe('eux');
    expect(detectEducation('')).toBe('unknown');
    expect(detectEducation(undefined)).toBe('unknown');
  });
});

describe('what do I need', () => {
  test('requiredAverage', () => {
    // fixed: 10 avg over weight 4; open weight 4; target 11 → need 12
    expect(requiredAverage(40, 4, 4, 11)).toBe(12);
    expect(requiredAverage(40, 4, 0, 11)).toBeNull();
  });

  test('lowestGradeAtLeast', () => {
    expect(lowestGradeAtLeast(7.2)).toBe(10);
    expect(lowestGradeAtLeast(7)).toBe(7);
    expect(lowestGradeAtLeast(-5)).toBe(-3);
    expect(lowestGradeAtLeast(1)).toBe(2);
    expect(lowestGradeAtLeast(12.1)).toBeNull();
  });
});
