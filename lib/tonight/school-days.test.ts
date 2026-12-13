import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { buildDayKnowledge, countLessonsByDay, lessonCountsFromSnapshot, pruneStoredDays } from './school-days';

const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

const doc = (body: string) => parseHTML(`<html><body>${body}</body></html>`).document as unknown as Document;

describe('countLessonsByDay', () => {
  test('counts real, non-cancelled activities per day', () => {
    const d = doc(`
      <table class="s2skema"><tr>
        <td data-date="2026-12-14"><div class="s2skemabrikcontainer">
          <a class="s2skemabrik" href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=1"></a>
          <a class="s2skemabrik s2cancelled" href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=2"></a>
          <a class="s2skemabrik" href="/lectio/1/privat_aftale.aspx?aftaleid=3"></a>
        </div></td>
        <td data-date="2026-12-15"><div class="s2skemabrikcontainer">
          <a class="s2skemabrik s2cancelled" href="/x?absid=4"></a>
        </div></td>
        <td data-date="2026-12-16"></td>
      </tr></table>`);
    expect(countLessonsByDay(d)).toEqual([
      { date: '2026-12-14', lessons: 1 },
      { date: '2026-12-15', lessons: 0 },
    ]);
  });
});

describe('countLessonsByDay with another school year selected', () => {
  test('an other-year SkemaNy says nothing about school days', () => {
    const current = new Date().getMonth() >= 7 ? new Date().getFullYear() : new Date().getFullYear() - 1;
    const menu = (selected: number) => `<select name="s$m$ChooseTerm$term" id="s_m_ChooseTerm_term">
      <option${selected === current ? ' selected="selected"' : ''} value="${current}">x</option>
      <option${selected === current - 1 ? ' selected="selected"' : ''} value="${current - 1}">y</option></select>`;
    const week = `<table class="s2skema"><tr><td data-date="2026-12-14"><div class="s2skemabrikcontainer"></div></td></tr></table>`;
    expect(countLessonsByDay(doc(menu(current - 1) + week))).toEqual([]);
    expect(countLessonsByDay(doc(menu(current) + week))).toEqual([{ date: '2026-12-14', lessons: 0 }]);
  });
});

describe('lessonCountsFromSnapshot', () => {
  const now = new Date(2026, 11, 18, 19);
  const snapshot = {
    owner: '1:2',
    schedule: {
      takenAt: now.getTime() - 3600_000,
      weeks: ['2026-W51', '2026-W52'],
      lessons: [
        { date: '2026-12-18', cancelled: false, url: '/aktivitetforside2.aspx?absid=1' },
        { date: '2026-12-21', cancelled: true, url: '/aktivitetforside2.aspx?absid=2' },
      ],
    },
  };
  test('every day of a covered week is known, holidays read as empty', () => {
    const counts = lessonCountsFromSnapshot(snapshot, '1:2', now);
    expect(counts.get('2026-12-18')).toBe(1);
    expect(counts.get('2026-12-21')).toBe(0); // only a cancelled lesson
    expect(counts.get('2026-12-27')).toBe(0);
    expect(counts.has('2026-12-28')).toBe(false); // W53 not covered
  });
  test('ignores another student and stale snapshots', () => {
    expect(lessonCountsFromSnapshot(snapshot, '1:3', now).size).toBe(0);
    expect(lessonCountsFromSnapshot({ ...snapshot, schedule: { ...snapshot.schedule, takenAt: 0 } }, '1:2', now).size).toBe(0);
  });
});

describe('buildDayKnowledge', () => {
  test('recorded beats snapshot, homework only fills unknown days', () => {
    const lookup = buildDayKnowledge({
      snapshot: new Map([['2026-12-14', 0], ['2026-12-15', 3]]),
      recorded: new Map([['2026-12-14', 5], ['2026-12-16', 0]]),
      homeworkDates: ['2026-12-16', '2026-12-17'],
    });
    expect(lookup('2026-12-14')).toBe('lessons');
    expect(lookup('2026-12-15')).toBe('lessons');
    expect(lookup('2026-12-16')).toBe('empty');
    expect(lookup('2026-12-17')).toBe('lessons');
    expect(lookup('2026-12-18')).toBeUndefined();
  });
});

describe('pruneStoredDays', () => {
  test('drops old days and old recordings', () => {
    const now = new Date(2026, 11, 14, 12);
    const kept = pruneStoredDays({
      '2026-12-01': { n: 4, at: now.getTime() },
      '2026-12-10': { n: 4, at: now.getTime() },
      '2026-12-20': { n: 0, at: now.getTime() - 30 * 86_400_000 },
    }, now);
    expect(Object.keys(kept)).toEqual(['2026-12-10']);
  });
});
