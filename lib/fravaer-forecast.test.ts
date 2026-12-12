import { describe, expect, test } from 'bun:test';
import {
  absenceTrend,
  buildForecast,
  DEFAULT_THRESHOLDS,
  estimateRemainingFromPace,
  maxHoursBefore,
  maxWholeUnitsBefore,
  normalizeThresholds,
  parseFraction,
  parsePercent,
  pctAfterMissing,
  riskLevel,
  schoolYearBounds,
  teachingDaysBetween,
  worseRisk,
  type TrendRecord,
} from './fravaer-forecast';

const T = DEFAULT_THRESHOLDS;

describe('parsing', () => {
  test('fractions with Danish decimals', () => {
    expect(parseFraction('16,5/144')).toEqual({ amount: 16.5, total: 144 });
    expect(parseFraction(' 3 / 40 ')).toEqual({ amount: 3, total: 40 });
    expect(parseFraction('7,5/12,5')).toEqual({ amount: 7.5, total: 12.5 });
    expect(parseFraction('8,0%')).toBeNull();
    expect(parseFraction('')).toBeNull();
  });

  test('percent never accepts a fraction', () => {
    expect(parsePercent('11,5%')).toBe(11.5);
    expect(parsePercent('0%')).toBe(0);
    expect(parsePercent('7/50')).toBeNull();
  });
});

describe('thresholds', () => {
  test('defaults to 10 / 15', () => {
    expect(normalizeThresholds(undefined)).toEqual({ warn: 10, critical: 15 });
    expect(normalizeThresholds({ warn: 'x', critical: null })).toEqual({ warn: 10, critical: 15 });
  });

  test('clamps, swaps and separates', () => {
    expect(normalizeThresholds({ warn: 20, critical: 12 })).toEqual({ warn: 12, critical: 20 });
    expect(normalizeThresholds({ warn: 0, critical: 999 })).toEqual({ warn: 1, critical: 50 });
    expect(normalizeThresholds({ warn: '7,5', critical: 7.5 })).toEqual({ warn: 7.5, critical: 8.5 });
    expect(normalizeThresholds({ warn: 50, critical: 50 })).toEqual({ warn: 49, critical: 50 });
  });

  test('risk levels', () => {
    expect(riskLevel(0, T)).toBe('none');
    expect(riskLevel(3, T)).toBe('low');
    expect(riskLevel(7.99, T)).toBe('low');
    expect(riskLevel(8, T)).toBe('close');
    expect(riskLevel(10, T)).toBe('warn');
    expect(riskLevel(14.9, T)).toBe('warn');
    expect(riskLevel(15, T)).toBe('critical');
    expect(riskLevel(Number.NaN, T)).toBe('none');
    expect(worseRisk('low', 'warn')).toBe('warn');
    expect(worseRisk('critical', 'close')).toBe('critical');
  });
});

describe('budgets', () => {
  test('whole modules stay strictly under the line', () => {
    // 5 of 100 → 10 % line allows 4 more (9 %), the 5th would hit 10 %.
    expect(maxWholeUnitsBefore(5, 100, 10)).toBe(4);
    // partial modules: 4,5 of 100 → 5 more = 9,5 %
    expect(maxWholeUnitsBefore(4.5, 100, 10)).toBe(5);
    expect(maxWholeUnitsBefore(0, 521, 10)).toBe(52);
  });

  test('already at/over → 0; no total → null', () => {
    expect(maxWholeUnitsBefore(10, 100, 10)).toBe(0);
    expect(maxWholeUnitsBefore(30, 100, 10)).toBe(0);
    expect(maxWholeUnitsBefore(1, 0, 10)).toBeNull();
  });

  test('hours budget floors to one decimal and stays under', () => {
    expect(maxHoursBefore(10, 120, 10)).toBe(1.9); // limit 2,0 → strictly under
    expect(maxHoursBefore(10.05, 120, 10)).toBe(1.9);
    expect(maxHoursBefore(12, 120, 10)).toBe(0);
    expect(maxHoursBefore(0, 0, 10)).toBeNull();
  });

  test('pctAfterMissing', () => {
    expect(pctAfterMissing(5, 99, 1)).toBeCloseTo(6, 6);
    expect(pctAfterMissing(0, 0, 0)).toBeNull();
  });
});

describe('buildForecast', () => {
  test('uses Lectio\'s year total for remaining modules', () => {
    const f = buildForecast({ assessed: '16,5/144', year: '16,5/521' }, T)!;
    expect(f.remainingSource).toBe('lectio');
    expect(f.remaining).toBe(377);
    expect(f.currentPct).toBeCloseTo(11.4583, 3);
    expect(f.risk).toBe('warn');
    expect(f.bestCaseYearEndPct).toBeCloseTo(3.167, 2);
    // 10 % of 521 = 52,1 → 52,1 - 16,5 = 35,6 → 35 whole modules
    expect(f.budgets).toEqual([
      { threshold: 10, amount: 35, unreachable: false },
      { threshold: 15, amount: 61, unreachable: false },
    ]);
    expect(f.nextMissPct).toBeCloseTo((17.5 / 145) * 100, 6);
    expect(f.paceYearEndPct).toBeCloseTo(f.currentPct, 6);
  });

  test('unreachable when even perfect attendance ends above the line', () => {
    const f = buildForecast({ assessed: '60/300', year: '60/400' }, T)!;
    expect(f.budgets[0]).toEqual({ threshold: 10, amount: 0, unreachable: true });
    expect(f.budgets[1]).toEqual({ threshold: 15, amount: 0, unreachable: true });
    expect(f.risk).toBe('critical');
  });

  test('budget is capped at the modules left', () => {
    const f = buildForecast({ assessed: '0/398', year: '0/400' }, T)!;
    expect(f.budgets[0].amount).toBe(2);
  });

  test('falls back to modulregnskab, then pace, then nothing', () => {
    const viaModul = buildForecast({ assessed: '2/40', year: '', modulregnskabRemaining: 60 }, T)!;
    expect(viaModul.remainingSource).toBe('modulregnskab');
    expect(viaModul.yearTotal).toBe(100);
    expect(viaModul.budgets[0].amount).toBe(7);

    const viaPace = buildForecast({ assessed: '2/40', todayISO: '2026-12-11' }, T)!;
    expect(viaPace.remainingSource).toBe('pace');
    expect(viaPace.remaining).toBeGreaterThan(40);

    const none = buildForecast({ assessed: '2/40' }, T)!;
    expect(none.remainingSource).toBe('none');
    expect(none.budgets.every((b) => b.amount === null)).toBe(true);
    expect(none.currentPct).toBe(5);
  });

  test('a year total smaller than held is treated as missing', () => {
    const f = buildForecast({ assessed: '2/40', year: '2/30' }, T)!;
    expect(f.remainingSource).toBe('none');
  });

  test('written absence in hours', () => {
    const f = buildForecast({ assessed: '5/40', year: '5/120' }, T, 'hours')!;
    expect(f.budgets[0].amount).toBe(6.9);
    expect(f.nextMissPct).toBeNull();
    expect(f.risk).toBe('warn');
  });

  test('no assessed fraction → null; zero held → percent fallback', () => {
    expect(buildForecast({ assessed: '' }, T)).toBeNull();
    const f = buildForecast({ assessed: '0/0', assessedPct: '0%' }, T)!;
    expect(f.currentPct).toBe(0);
    expect(f.risk).toBe('none');
  });
});

describe('calendar helpers', () => {
  test('school year bounds', () => {
    expect(schoolYearBounds('2026-12-12')).toEqual({ start: '2026-08-10', end: '2027-06-20' });
    expect(schoolYearBounds('2027-03-01')).toEqual({ start: '2026-08-10', end: '2027-06-20' });
    expect(schoolYearBounds('nope')).toBeNull();
  });

  test('teaching days skip weekends and holiday weeks', () => {
    // Mon 2026-10-05 → Mon 2026-10-19: week 41 counts, week 42 (efterårsferie) doesn't.
    expect(teachingDaysBetween('2026-10-05', '2026-10-19')).toBe(5);
    expect(teachingDaysBetween('2026-10-10', '2026-10-05')).toBe(0);
  });

  test('pace estimate is null early in the year', () => {
    expect(estimateRemainingFromPace(10, '2026-08-12')).toBeNull();
    expect(estimateRemainingFromPace(0, '2026-12-12')).toBeNull();
  });
});

describe('absenceTrend', () => {
  const rec = (dateISO: string, pct = 100, type: TrendRecord['fravaerType'] = 'fravaer'): TrendRecord => ({
    dateISO,
    fravaerPct: pct,
    fravaerType: type,
  });

  test('picking up → up', () => {
    const records = [
      rec('2026-09-01'),
      rec('2026-10-01'),
      ...['2026-11-23', '2026-11-25', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-08', '2026-12-10'].map((d) => rec(d)),
    ];
    expect(absenceTrend(records, '2026-12-11').direction).toBe('up');
  });

  test('quieter lately → down', () => {
    const early = [];
    for (let day = 1; day <= 28; day += 2) early.push(rec(`2026-09-${String(day).padStart(2, '0')}`));
    expect(absenceTrend(early, '2026-12-11').direction).toBe('down');
  });

  test('godskrevet is ignored; partial absence counts partially', () => {
    const records = [rec('2026-12-08', 100, 'godskrevet'), rec('2026-12-09', 50)];
    const t = absenceTrend(records, '2026-12-11');
    expect(t.recent).toBe(0.5);
  });

  test('too early in the year → unknown', () => {
    expect(absenceTrend([rec('2026-08-20')], '2026-09-01').direction).toBe('unknown');
  });

  test('steady → flat', () => {
    const records = [];
    // one absence every ~2 weeks all autumn
    for (const d of ['2026-08-24', '2026-09-07', '2026-09-21', '2026-10-05', '2026-10-26', '2026-11-09', '2026-11-23', '2026-12-07']) {
      records.push(rec(d));
    }
    expect(absenceTrend(records, '2026-12-11').direction).toBe('flat');
  });
});
