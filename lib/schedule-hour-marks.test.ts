import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { applyExtendedHourMarks, extraHourMarks, type ModulePosition } from './schedule-hour-marks';

// Synthetic module grid with the same em scale as Lectio's SkemaNy
// (8:10 at 0.636em … 16:05 at 30.818em, ≈0.0635 em/min).
const MODULES: ModulePosition[] = [
  { topEm: 0.636, startMin: 8 * 60 + 10, endMin: 9 * 60 + 50 },
  { topEm: 7.909, startMin: 10 * 60 + 5, endMin: 11 * 60 + 45 },
  { topEm: 16.818, startMin: 12 * 60 + 25, endMin: 14 * 60 + 5 },
  { topEm: 23.818, startMin: 14 * 60 + 15, endMin: 15 * 60 + 55 },
  { topEm: 30.818, startMin: 16 * 60 + 5, endMin: 17 * 60 + 45 },
];

describe('extraHourMarks', () => {
  test('no marks when the day ends with the last module', () => {
    expect(extraHourMarks(MODULES, 37.6)).toEqual([]);
  });

  test('evening week: hourly marks after 17:45, linear with the modules', () => {
    const marks = extraHourMarks(MODULES, 53.455);
    expect(marks.map((m) => m.label)).toEqual(['19:00', '20:00', '21:00']);
    const rate = (30.818 - 0.636) / (16 * 60 + 5 - (8 * 60 + 10));
    expect(marks[1].topEm).toBeCloseTo(0.636 + (20 * 60 - (8 * 60 + 10)) * rate, 2);
    // Matches Lectio's own end-of-day "20:00" mark (top: 46em) within half a line.
    expect(Math.abs(marks[1].topEm - 46)).toBeLessThan(0.5);
    // Strictly increasing, all below the last module's end.
    const lastEndEm = 30.818 + (17 * 60 + 45 - (16 * 60 + 5)) * rate;
    marks.forEach((m, i) => {
      expect(m.topEm).toBeGreaterThan(lastEndEm);
      if (i > 0) expect(m.topEm).toBeGreaterThan(marks[i - 1].topEm);
    });
  });

  test('18:00 is skipped: too close to the 17:45 label', () => {
    expect(extraHourMarks(MODULES, 53.455).some((m) => m.label === '18:00')).toBe(false);
    expect(extraHourMarks(MODULES, 53.455, { minGapMin: 10 })[0].label).toBe('18:00');
  });

  test('no clipped mark at the very bottom edge', () => {
    const rate = (30.818 - 0.636) / 475;
    const at21 = 0.636 + (21 * 60 - 490) * rate;
    expect(extraHourMarks(MODULES, at21 + 0.5).map((m) => m.label)).toEqual(['19:00', '20:00']);
  });

  test('unusable input → no marks', () => {
    expect(extraHourMarks([], 50)).toEqual([]);
    expect(extraHourMarks(MODULES.slice(0, 1), 50)).toEqual([]);
    expect(extraHourMarks(MODULES, 0)).toEqual([]);
    expect(extraHourMarks([MODULES[0], { ...MODULES[0] }], 50)).toEqual([]);
  });
});

describe('applyExtendedHourMarks', () => {
  const info = (top: string, text: string) =>
    `<div class="s2module-info" style="position:absolute; top:${top};"><div>${text}</div></div>`;
  const column = (height: string) => {
    const { document } = parseHTML(`<html><body><div class="s2skemabrikcontainer" style="height:${height};">
${info('0.636em', '1. modul<br />8:10 - 9:50')}${info('30.818em', '5. modul<br />16:05 - 17:45')}
<span class="s2time" style="position:absolute; top: 46em; right: 0.364em;">20:00</span></div></body></html>`);
    return document.querySelector('.s2skemabrikcontainer') as unknown as HTMLElement;
  };

  test('evening week: adds hour marks and flags the column (idempotent)', () => {
    const col = column('53.455em');
    applyExtendedHourMarks(col);
    applyExtendedHourMarks(col);
    const labels = Array.from(col.querySelectorAll('.il-hour-mark')).map((el) => el.textContent);
    expect(labels[0]).toBe('19:00');
    expect(new Set(labels).size).toBe(labels.length);
    expect(col.classList.contains('il-has-hour-marks')).toBe(true);
  });

  test('normal day: nothing added', () => {
    const col = column('37.6em');
    applyExtendedHourMarks(col);
    expect(col.querySelector('.il-hour-mark')).toBeNull();
    expect(col.classList.contains('il-has-hour-marks')).toBe(false);
  });
});
