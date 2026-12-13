import { describe, expect, test } from 'bun:test';
import { elapsedPercent, getCountdownState, runningLessonKey, runningLessons } from './countdown-state';
import type { ScheduleBlock } from './schedule-cache';

const m = (hhmm: string) => {
  const [h, mm] = hhmm.split(':').map(Number);
  return h * 60 + mm;
};
const block = (start: string, end: string, label: string, extra: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
  start: m(start), end: m(end), label, holdCode: `1x ${label.toUpperCase()}`, ...extra,
});

describe('getCountdownState', () => {
  test('single lesson: in-class with one row', () => {
    const s = getCountdownState([block('08:10', '09:50', 'Matematik')], m('09:00'), 30);
    expect(s.type).toBe('in-class');
    if (s.type !== 'in-class') return;
    expect(s.label).toBe('Matematik');
    expect(s.lessons).toHaveLength(1);
    expect(s.remaining).toBe(50 * 60 - 30);
  });

  test('overlapping lessons get one row each, soonest end first (27404e21)', () => {
    const blocks = [
      block('08:10', '11:30', 'Studieretning'), // long block, starts first
      block('09:00', '10:00', 'Engelsk'),
    ];
    const s = getCountdownState(blocks, m('09:15'), 0);
    expect(s.type).toBe('in-class');
    if (s.type !== 'in-class') return;
    expect(s.lessons.map((l) => l.label)).toEqual(['Engelsk', 'Studieretning']);
    // Flat fields describe the lesson that ends first.
    expect(s.label).toBe('Engelsk');
    expect(s.remaining).toBe(45 * 60);
    expect(s.lessons[1].remaining).toBe((m('11:30') - m('09:15')) * 60);
  });

  test('duplicate rows for the same lesson collapse', () => {
    const blocks = [block('08:10', '09:50', 'Fysik'), block('08:10', '09:50', 'Fysik')];
    const s = getCountdownState(blocks, m('08:30'), 0);
    expect(s.type === 'in-class' && s.lessons.length).toBe(1);
  });

  test('cancelled lessons never count as running', () => {
    const blocks = [block('08:10', '09:50', 'Kemi', { cancelled: true }), block('08:10', '11:30', 'Dansk')];
    const s = getCountdownState(blocks, m('08:30'), 0);
    expect(s.type === 'in-class' && s.lessons.map((l) => l.label)).toEqual(['Dansk']);
  });

  test('after-school uses the latest end, not the last start', () => {
    const blocks = [block('08:10', '14:00', 'Projekt'), block('10:00', '11:00', 'Idræt')];
    expect(getCountdownState(blocks, m('12:00'), 0).type).toBe('in-class');
    expect(getCountdownState(blocks, m('14:00'), 0).type).toBe('after-school');
  });

  test('before-school and break carry the next start', () => {
    const blocks = [block('08:10', '09:50', 'A'), block('10:10', '11:50', 'B')];
    const before = getCountdownState(blocks, m('07:50'), 0);
    expect(before).toMatchObject({ type: 'before-school', label: 'A', start: m('08:10'), remaining: 20 * 60 });
    const pause = getCountdownState(blocks, m('09:55'), 30);
    expect(pause).toMatchObject({ type: 'break', label: 'B', start: m('10:10'), remaining: 15 * 60 - 30 });
  });

  test('cancelled lesson covering a gap wins over break', () => {
    const blocks = [block('08:10', '09:00', 'A'), block('09:00', '10:00', 'C', { cancelled: true }), block('10:00', '11:00', 'B')];
    expect(getCountdownState(blocks, m('09:30'), 0)).toMatchObject({ type: 'cancelled-class', label: 'C', nextLabel: 'B' });
  });

  test('no blocks', () => {
    expect(getCountdownState([], m('10:00'), 0).type).toBe('no-classes');
  });
});

describe('helpers', () => {
  test('elapsedPercent is a floored whole percent, clamped', () => {
    expect(elapsedPercent({ elapsed: 0, total: 6000 })).toBe(0);
    expect(elapsedPercent({ elapsed: 2999, total: 6000 })).toBe(49);
    expect(elapsedPercent({ elapsed: 7000, total: 6000 })).toBe(100);
    expect(elapsedPercent({ elapsed: 10, total: 0 })).toBe(0);
  });

  test('runningLessonKey differs for overlapping lessons', () => {
    const rows = runningLessons([block('08:10', '11:30', 'X'), block('09:00', '10:00', 'Y')], m('09:30'), 0);
    expect(new Set(rows.map(runningLessonKey)).size).toBe(2);
  });
});
