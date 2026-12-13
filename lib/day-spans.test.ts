import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { daySpanLookup, daySpansFromSnapshot, extractDaySpans, pruneDaySpans } from './day-spans';
import { docFrom, weekHtml } from './schedule-extras.fixture';

const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

describe('extractDaySpans', () => {
  test('lesson times with hold codes; private appointments left out; empty days known', () => {
    const doc = docFrom(weekHtml([
      { date: '2026-12-14', from: '08:10', to: '09:50', holds: [['HE1', '1a Ma'], ['GE2', 'Alle 1.g']] },
      { date: '2026-12-14', from: '12:00', to: '13:00', cls: 's2cancelled' },
      { date: '2026-12-14', from: '16:00', to: '17:00', href: '/lectio/999/privat_aftale.aspx?aftaleid=1' },
    ]));
    const days = extractDaySpans(doc);
    expect(days.get('2026-12-14')).toEqual([
      { start: 490, end: 590, cancelled: false, holds: ['1a Ma', 'Alle 1.g'] },
      { start: 720, end: 780, cancelled: true, holds: ['1a Ma'] },
    ]);
    expect(days.get('2026-12-15')).toEqual([]);
  });

  test('an other-school-year page says nothing', () => {
    const now = new Date();
    const current = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
    const menu = `<select id="s_m_ChooseTerm_term"><option value="${current}">a</option><option selected="selected" value="${current - 1}">b</option></select>`;
    expect(extractDaySpans(docFrom(weekHtml([], { head: menu }))).size).toBe(0);
  });
});

describe('snapshot + prune', () => {
  test('covered weeks are fully known, lessons parsed', () => {
    const now = new Date(2026, 11, 18, 15);
    const days = daySpansFromSnapshot({
      owner: '999:1',
      schedule: {
        takenAt: now.getTime() - 3600_000,
        weeks: ['2026-W52'],
        lessons: [
          { date: '2026-12-21', start: '09:55', end: '11:25', hold: '1a Ma, 1a Fy', cancelled: false, url: '/x?absid=1' },
          { date: '2026-12-21', start: '', end: '', hold: '1a Da' },
          { date: '2026-12-14', start: '08:00', end: '09:00', hold: 'x' },
        ],
      },
    }, '999:1', now);
    expect(days.get('2026-12-21')).toEqual([{ start: 595, end: 685, cancelled: false, holds: ['1a Ma', '1a Fy'] }]);
    expect(days.get('2026-12-22')).toEqual([]);
    expect(days.has('2026-12-14')).toBe(false);
    expect(daySpansFromSnapshot({ owner: 'other', schedule: { takenAt: now.getTime(), weeks: ['2026-W52'] } }, '999:1', now).size).toBe(0);
  });

  test('recorded views beat the snapshot', () => {
    const lookup = daySpanLookup(new Map([['2026-12-21', []]]), new Map([['2026-12-21', [{ start: 1, end: 2 }]], ['2026-12-22', []]]));
    expect(lookup('2026-12-21')).toEqual([]);
    expect(lookup('2026-12-22')).toEqual([]);
    expect(lookup('2026-12-23')).toBeUndefined();
  });

  test('prune drops old days, stale entries and malformed rows', () => {
    const now = new Date(2026, 11, 18, 12);
    const pruned = pruneDaySpans({
      '2026-12-01': { at: now.getTime(), s: [] },
      '2026-12-17': { at: now.getTime(), s: [[490, 590, 0, '1a Ma'], ['bad'] as any] },
      '2026-12-21': { at: now.getTime() - 30 * 86_400_000, s: [] },
    }, now);
    expect(Object.keys(pruned)).toEqual(['2026-12-17']);
    expect(pruned['2026-12-17'].s).toEqual([[490, 590, 0, '1a Ma']]);
  });
});
