import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { formatHours, parseStudentHours, workloadByDate, workloadFill } from './schedule-workload';

const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

describe('parseStudentHours', () => {
  test('Lectio formats', () => {
    expect(parseStudentHours('4,50')).toBe(4.5);
    expect(parseStudentHours('2')).toBe(2);
    expect(parseStudentHours(' 1.25 ')).toBe(1.25);
    expect(parseStudentHours('')).toBe(0);
    expect(parseStudentHours('-')).toBe(0);
    expect(parseStudentHours('9999')).toBe(200);
  });
});

describe('workloadByDate', () => {
  const makeEntries = () => [
    { title: 'Essay', hold: '1a Da', deadline: new Date(2026, 11, 15, 23, 59), studentTime: '4,00', status: 'venter' as const },
    { title: 'Rapport', hold: '1a Fy', deadline: new Date(2026, 11, 15, 12, 0), studentTime: '1,50', status: 'mangler' as const },
    { title: 'Afleveret', hold: '1a Ma', deadline: new Date(2026, 11, 15, 12, 0), studentTime: '9', status: 'afleveret' as const },
    { title: 'Næste uge', hold: '1a Ma', deadline: new Date(2026, 11, 22, 12, 0), studentTime: '3', status: 'venter' as const },
    { title: 'Uden tid', hold: '1a En', deadline: new Date(2026, 11, 16, 8, 0), studentTime: '', status: 'venter' as const },
  ];
  test('sums open assignments per due day of the shown week', () => {
    const map = workloadByDate(makeEntries(), ['2026-12-14', '2026-12-15', '2026-12-16']);
    expect(map.get('2026-12-15')).toMatchObject({ hours: 5.5 });
    expect(map.get('2026-12-15')!.items.map((i) => i.title)).toEqual(['Essay', 'Rapport']);
    expect(map.get('2026-12-16')).toMatchObject({ hours: 0 });
    expect(map.has('2026-12-22')).toBe(false);
  });

  test('a late-evening deadline stays on its local day', () => {
    const map = workloadByDate([{ ...makeEntries()[0], deadline: new Date(2026, 11, 14, 23, 30) }], ['2026-12-14']);
    expect(map.get('2026-12-14')?.hours).toBe(4);
  });
});

describe('fill and format', () => {
  test('fill is relative to the heaviest day with an 8 h floor', () => {
    expect(workloadFill(0, 4)).toBe(0);
    expect(workloadFill(4, 4)).toBe(0.5);
    expect(workloadFill(10, 10)).toBe(1);
  });
  test('locale number', () => {
    expect(formatHours(4.5, 'da')).toBe('4,5');
    expect(formatHours(4.5, 'en')).toBe('4.5');
    expect(formatHours(2, 'da')).toBe('2');
  });
});
