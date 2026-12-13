import { describe, expect, test } from 'bun:test';
import {
  STALE_BASELINE_MS,
  addDaysISO,
  changeCategory,
  changeSignature,
  deadlineReminders,
  diffAbsence,
  diffAssignments,
  diffGrades,
  diffMessages,
  diffSchedule,
  homeworkForTomorrow,
  isMeaningfulGrade,
  isoWeekKeyOf,
  lessonHasEnded,
} from './diff';
import type { AbsenceItem, AbsenceSection, AssignmentItem, GradeItem, LessonItem, MessageItem, ScheduleSection } from './types';

// Monday 14 Dec 2026, 09:00 local. ISO weeks: W50 = 7–13 Dec, W51 = 14–20, W52 = 21–27.
const MON = new Date(2026, 11, 14, 9, 0);
const HOUR = 3_600_000;

function lesson(key: string, date: string, overrides: Partial<LessonItem> = {}): LessonItem {
  return {
    key,
    date,
    start: '10:00',
    end: '11:30',
    title: '',
    hold: `1x ${key}`,
    teachers: ['ABC'],
    room: '21',
    cancelled: false,
    url: `https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=${key}`,
    ...overrides,
  };
}

function section(lessons: LessonItem[], weeks: string[], takenAt = MON.getTime() - HOUR): ScheduleSection {
  return { takenAt, weeks, lessons };
}

describe('date helpers', () => {
  test('ISO week keys around the year boundary', () => {
    expect(isoWeekKeyOf('2026-12-14')).toBe('2026-W51');
    expect(isoWeekKeyOf('2026-12-20')).toBe('2026-W51');
    expect(isoWeekKeyOf('2026-12-28')).toBe('2026-W53');
    expect(isoWeekKeyOf('2027-01-04')).toBe('2027-W01');
    expect(isoWeekKeyOf('2025-12-29')).toBe('2026-W01');
  });

  test('addDaysISO crosses months and years in local time', () => {
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysISO('2026-03-28', 2)).toBe('2026-03-30'); // DST weekend
  });

  test('lessonHasEnded', () => {
    expect(lessonHasEnded({ date: '2026-12-11', end: '15:00' }, MON)).toBe(true);
    expect(lessonHasEnded({ date: '2026-12-14', end: '08:55' }, MON)).toBe(true);
    expect(lessonHasEnded({ date: '2026-12-14', end: '09:30' }, MON)).toBe(false);
    expect(lessonHasEnded({ date: '2026-12-14', end: '' }, MON)).toBe(false); // all-day
    expect(lessonHasEnded({ date: '2026-12-15', end: '08:00' }, MON)).toBe(false);
  });
});

describe('diffSchedule', () => {
  const weeks = ['2026-W51', '2026-W52'];

  test('no baseline → nothing (first run never notifies)', () => {
    expect(diffSchedule(undefined, section([lesson('A', '2026-12-14', { cancelled: true })], weeks), MON)).toEqual([]);
  });

  test('stale baseline → nothing', () => {
    const prev = section([lesson('A', '2026-12-14')], weeks, MON.getTime() - STALE_BASELINE_MS - 1);
    const next = section([lesson('A', '2026-12-14', { cancelled: true })], weeks);
    expect(diffSchedule(prev, next, MON)).toEqual([]);
  });

  test('baseline from the future (clock skew) → nothing', () => {
    const prev = section([lesson('A', '2026-12-14')], weeks, MON.getTime() + 10 * HOUR);
    const next = section([lesson('A', '2026-12-14', { cancelled: true })], weeks);
    expect(diffSchedule(prev, next, MON)).toEqual([]);
  });

  test('identical → nothing', () => {
    const items = [lesson('A', '2026-12-14'), lesson('B', '2026-12-22')];
    expect(diffSchedule(section(items, weeks), section(items.map((l) => ({ ...l })), weeks), MON)).toEqual([]);
  });

  test('cancelled and reinstated', () => {
    const prev = section([lesson('A', '2026-12-14'), lesson('B', '2026-12-15', { cancelled: true })], weeks);
    const next = section([lesson('A', '2026-12-14', { cancelled: true }), lesson('B', '2026-12-15')], weeks);
    const changes = diffSchedule(prev, next, MON);
    expect(changes.map((c) => [c.lesson.key, c.kind])).toEqual([['A', 'cancelled'], ['B', 'reinstated']]);
    expect(changes[0].before?.cancelled).toBe(false);
  });

  test('moved in time and to another day', () => {
    const prev = section([lesson('A', '2026-12-14'), lesson('B', '2026-12-15')], weeks);
    const next = section([
      lesson('A', '2026-12-14', { start: '12:00', end: '13:30' }),
      lesson('B', '2026-12-17'),
    ], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => [c.lesson.key, c.kind])).toEqual([['A', 'moved'], ['B', 'moved']]);
  });

  test('room and teacher changes', () => {
    const prev = section([lesson('A', '2026-12-14'), lesson('B', '2026-12-15')], weeks);
    const next = section([
      lesson('A', '2026-12-14', { room: '33' }),
      lesson('B', '2026-12-15', { teachers: ['XYZ'] }),
    ], weeks);
    const changes = diffSchedule(prev, next, MON);
    expect(changes.map((c) => [c.lesson.key, c.kind])).toEqual([['A', 'room'], ['B', 'teacher']]);
    expect(changes[0].before?.room).toBe('21');
  });

  test('only the most important change per lesson is reported', () => {
    const prev = section([lesson('A', '2026-12-14')], weeks);
    const next = section([lesson('A', '2026-12-14', { cancelled: true, room: '33', start: '12:00' })], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => c.kind)).toEqual(['cancelled']);
  });

  test('edits to a lesson that stays cancelled are ignored', () => {
    const prev = section([lesson('A', '2026-12-14', { cancelled: true })], weeks);
    const next = section([lesson('A', '2026-12-14', { cancelled: true, room: '99', teachers: ['NEW'] })], weeks);
    expect(diffSchedule(prev, next, MON)).toEqual([]);
  });

  test('lessons that already ended are ignored', () => {
    const prev = section([lesson('A', '2026-12-14', { start: '08:10', end: '08:55' })], weeks);
    const next = section([lesson('A', '2026-12-14', { start: '08:10', end: '08:55', cancelled: true })], weeks);
    expect(diffSchedule(prev, next, MON)).toEqual([]);
  });

  test('a lesson moved from the past into the future is reported', () => {
    const prev = section([lesson('A', '2026-12-14', { start: '08:10', end: '08:55' })], weeks);
    const next = section([lesson('A', '2026-12-16', { start: '08:10', end: '08:55' })], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => c.kind)).toEqual(['moved']);
  });

  test('new lessons inside a known week are "added"; new cancelled bricks are "cancelled"', () => {
    const prev = section([lesson('A', '2026-12-14')], weeks);
    const next = section([
      lesson('A', '2026-12-14'),
      lesson('N1', '2026-12-16'),
      lesson('N2', '2026-12-23', { cancelled: true }),
    ], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => [c.lesson.key, c.kind])).toEqual([['N1', 'added'], ['N2', 'cancelled']]);
  });

  test('disappearing lessons are never reported', () => {
    const prev = section([lesson('A', '2026-12-14'), lesson('B', '2026-12-15')], weeks);
    const next = section([lesson('A', '2026-12-14')], weeks);
    expect(diffSchedule(prev, next, MON)).toEqual([]);
  });

  test('a lesson whose brik id was regenerated is matched by slot', () => {
    const prev = section([lesson('OLD', '2026-12-15', { hold: '1x MA' })], weeks);
    const same = section([lesson('NEW', '2026-12-15', { hold: '1x MA' })], weeks);
    expect(diffSchedule(prev, same, MON)).toEqual([]);
    const roomChanged = section([lesson('NEW', '2026-12-15', { hold: '1x MA', room: '40' })], weeks);
    expect(diffSchedule(prev, roomChanged, MON).map((c) => [c.lesson.key, c.kind, c.before?.key])).toEqual([['NEW', 'room', 'OLD']]);
  });

  test('Monday rollover: the newly fetched week is a silent baseline (no burst)', () => {
    // Sunday's snapshot covered W50 + W51.
    const sunday = new Date(2026, 11, 13, 20, 0);
    const prev = section([
      lesson('W50a', '2026-12-11'),
      lesson('W51a', '2026-12-14'),
      lesson('W51b', '2026-12-16'),
    ], ['2026-W50', '2026-W51'], sunday.getTime());
    // Monday fetches W51 + W52: W52 is entirely new, some of it cancelled/changed.
    const next = section([
      lesson('W51a', '2026-12-14', { cancelled: true }),
      lesson('W51b', '2026-12-16'),
      lesson('W52a', '2026-12-21', { cancelled: true }),
      lesson('W52b', '2026-12-22'),
      lesson('W52c', '2026-12-23', { room: 'X' }),
    ], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => [c.lesson.key, c.kind])).toEqual([['W51a', 'cancelled']]);
  });

  test('a lesson moved from a known week into the newly fetched week is still reported', () => {
    const prev = section([lesson('A', '2026-12-18')], ['2026-W50', '2026-W51']);
    const next = section([lesson('A', '2026-12-21')], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => c.kind)).toEqual(['moved']);
  });

  test('next-week changes are reported once that week is known', () => {
    const prev = section([lesson('A', '2026-12-22')], weeks);
    const next = section([lesson('A', '2026-12-22', { cancelled: true })], weeks);
    expect(diffSchedule(prev, next, MON).map((c) => c.kind)).toEqual(['cancelled']);
  });
});

describe('diffMessages', () => {
  const now = MON.getTime();
  const msg = (id: string, unread: boolean, dateText = '08:00'): MessageItem => ({
    id, subject: `Subject ${id}`, sender: 'Lærer Hansen', dateText, unread,
  });
  const sec = (items: MessageItem[], takenAt = now - HOUR) => ({ takenAt, items });

  test('baseline never notifies', () => {
    expect(diffMessages(undefined, sec([msg('1', true)]), now)).toEqual([]);
  });

  test('new unread thread notifies; new read thread does not', () => {
    const changes = diffMessages(sec([]), sec([msg('1', true), msg('2', false)]), now);
    expect(changes.map((c) => c.message.id)).toEqual(['1']);
  });

  test('a thread that stays unread does not re-notify', () => {
    expect(diffMessages(sec([msg('1', true)]), sec([msg('1', true)]), now)).toEqual([]);
  });

  test('a read thread bumped by a new reply notifies', () => {
    const changes = diffMessages(sec([msg('1', false, 'fr 14:00')]), sec([msg('1', true, '08:55')]), now);
    expect(changes.map((c) => c.message.id)).toEqual(['1']);
  });

  test('manually marking a thread unread (same date) does not notify', () => {
    expect(diffMessages(sec([msg('1', false, 'fr 14:00')]), sec([msg('1', true, 'fr 14:00')]), now)).toEqual([]);
  });

  test('stale baseline is ignored', () => {
    expect(diffMessages(sec([], now - STALE_BASELINE_MS - 1), sec([msg('1', true)]), now)).toEqual([]);
  });
});

describe('diffAssignments', () => {
  const now = MON.getTime();
  const a = (id: string, overrides: Partial<AssignmentItem> = {}): AssignmentItem => ({
    id, title: `Opgave ${id}`, hold: '1x DA', deadlineText: '18/12-2026 23:59', status: 'venter', grade: '', url: '', ...overrides,
  });
  const sec = (items: AssignmentItem[]) => ({ takenAt: now - HOUR, items });

  test('baseline never notifies', () => {
    expect(diffAssignments(undefined, sec([a('1')]), now)).toEqual([]);
  });

  test('new open assignment notifies; newly listed submitted one does not', () => {
    const changes = diffAssignments(sec([]), sec([a('1'), a('2', { status: 'afleveret' }), a('3', { status: 'mangler' })]), now);
    expect(changes.map((c) => [c.assignment.id, c.kind])).toEqual([['1', 'new'], ['3', 'new']]);
  });

  test('deadline change notifies, but not for submitted work', () => {
    const changes = diffAssignments(
      sec([a('1'), a('2', { status: 'afleveret' })]),
      sec([a('1', { deadlineText: '20/12-2026 23:59' }), a('2', { status: 'afleveret', deadlineText: '20/12-2026 23:59' })]),
      now,
    );
    expect(changes.map((c) => [c.assignment.id, c.kind, c.before?.deadlineText])).toEqual([['1', 'deadline', '18/12-2026 23:59']]);
  });

  test('graded when a real grade replaces a placeholder (including -3)', () => {
    const changes = diffAssignments(
      sec([a('1', { grade: '--' }), a('2', { grade: '' }), a('3', { grade: '' })]),
      sec([a('1', { grade: '7' }), a('2', { grade: '-3' }), a('3', { grade: '—' })]),
      now,
    );
    expect(changes.map((c) => [c.assignment.id, c.kind])).toEqual([['1', 'graded'], ['2', 'graded']]);
  });

  test('teacher note appearing on a hand-in → returned; v1 snapshot without the field → nothing', () => {
    const changes = diffAssignments(
      sec([a('1', { status: 'afleveret', hasTeacherNote: false }), a('2', { status: 'afleveret' })]),
      sec([a('1', { status: 'afleveret', hasTeacherNote: true }), a('2', { status: 'afleveret', hasTeacherNote: true })]),
      now,
    );
    expect(changes.map((c) => [c.assignment.id, c.kind])).toEqual([['1', 'returned']]);
  });

  test('handed in and no longer awaiting the teacher → processed; unknown awaiting → nothing', () => {
    const changes = diffAssignments(
      sec([
        a('1', { status: 'afleveret', awaiting: 'Lærer' }),
        a('2', { status: 'afleveret', awaiting: 'Lærer' }),
        a('3', { status: 'afleveret' }),
        a('4', { status: 'venter', awaiting: 'Lærer' }),
      ]),
      sec([
        a('1', { status: 'afleveret', awaiting: '' }),
        a('2', { status: 'afleveret', awaiting: 'Lærer' }),
        a('3', { status: 'afleveret', awaiting: '' }),
        a('4', { status: 'venter', awaiting: 'Elev' }),
      ]),
      now,
    );
    expect(changes.map((c) => [c.assignment.id, c.kind])).toEqual([['1', 'processed']]);
  });

  test('a grade wins over the other answered signals (one notification per hand-in)', () => {
    const changes = diffAssignments(
      sec([a('1', { status: 'afleveret', awaiting: 'Lærer', hasTeacherNote: false, grade: '' })]),
      sec([a('1', { status: 'afleveret', awaiting: '', hasTeacherNote: true, grade: '10' })]),
      now,
    );
    expect(changes.map((c) => c.kind)).toEqual(['graded']);
  });

  test('isMeaningfulGrade', () => {
    expect(['', ' ', '-', '--', '–', '—'].map(isMeaningfulGrade)).toEqual([false, false, false, false, false, false]);
    expect(['-3', '00', '02', '12', 'B'].map(isMeaningfulGrade)).toEqual([true, true, true, true, true]);
  });
});

describe('diffGrades', () => {
  const now = MON.getTime();
  const g = (key: string, grade: string): GradeItem => ({ key, hold: key.split('|')[0], fag: 'Matematik A', column: '1. standpunkt', grade });
  const sec = (items: GradeItem[]) => ({ takenAt: now - HOUR, items });

  test('baseline never notifies', () => {
    expect(diffGrades(undefined, sec([g('1x MA|1.standpunkt', '7')]), now)).toEqual([]);
  });

  test('new and changed grades; placeholders ignored', () => {
    const changes = diffGrades(
      sec([g('1x MA|1.standpunkt', '7'), g('1x DA|1.standpunkt', '--')]),
      sec([
        g('1x MA|1.standpunkt', '10'),
        g('1x DA|1.standpunkt', '4'),
        g('1x EN|1.standpunkt', '12'),
        g('1x FY|1.standpunkt', '--'),
      ]),
      now,
    );
    expect(changes.map((c) => [c.grade.key, c.kind])).toEqual([
      ['1x MA|1.standpunkt', 'changed'],
      ['1x DA|1.standpunkt', 'new'],
      ['1x EN|1.standpunkt', 'new'],
    ]);
  });
});

describe('changeSignature', () => {
  test('stable for equal changes, different for different outcomes', () => {
    const prev = section([lesson('A', '2026-12-14')], ['2026-W51', '2026-W52']);
    const cancelled = diffSchedule(prev, section([lesson('A', '2026-12-14', { cancelled: true })], ['2026-W51', '2026-W52']), MON)[0];
    const again = diffSchedule(prev, section([lesson('A', '2026-12-14', { cancelled: true })], ['2026-W51', '2026-W52']), MON)[0];
    const room = diffSchedule(prev, section([lesson('A', '2026-12-14', { room: '1' })], ['2026-W51', '2026-W52']), MON)[0];
    expect(changeSignature(cancelled)).toBe(changeSignature(again));
    expect(changeSignature(cancelled)).not.toBe(changeSignature(room));
  });
});

describe('deadlineReminders', () => {
  const now = MON.getTime();
  const a = (id: string, hoursLeft: number, overrides: Partial<AssignmentItem> = {}): AssignmentItem => ({
    id, title: `Opgave ${id}`, hold: '1x DA', deadlineText: `d${hoursLeft}`, status: 'venter', grade: '', url: '',
    deadlineAt: now + hoursLeft * HOUR, ...overrides,
  });

  test('24 h window, 2 h window, nothing outside, nothing handed in or past', () => {
    const changes = deadlineReminders([
      a('far', 30), a('day', 20), a('soon', 1.5), a('past', -1),
      a('done', 3, { status: 'afleveret' }), a('unknown', 5, { deadlineAt: undefined }),
    ], now);
    expect(changes.map((c) => [c.assignment.id, c.hoursBefore])).toEqual([['day', 24], ['soon', 2]]);
    expect(changes.every((c) => changeCategory(c) === 'deadlines')).toBe(true);
  });

  test('each reminder has its own signature; a moved deadline gets a new one', () => {
    const [day] = deadlineReminders([a('1', 20)], now);
    const [two] = deadlineReminders([a('1', 1)], now);
    const [moved] = deadlineReminders([a('1', 20, { deadlineText: 'other' })], now);
    expect(new Set([changeSignature(day), changeSignature(two), changeSignature(moved)]).size).toBe(3);
  });
});

describe('changeCategory', () => {
  test('maps every change kind to a toggle', () => {
    const l = lesson('A', '2026-12-15');
    expect((['cancelled', 'room', 'moved', 'teacher', 'added', 'reinstated'] as const)
      .map((kind) => changeCategory({ type: 'schedule', kind, lesson: l })))
      .toEqual(['cancelled', 'room', 'changed', 'changed', 'changed', 'reinstated']);
    const item: AssignmentItem = { id: '1', title: 't', hold: 'h', deadlineText: '', status: 'venter', grade: '', url: '' };
    expect((['new', 'deadline', 'graded', 'returned', 'processed', 'reminder'] as const)
      .map((kind) => changeCategory({ type: 'assignments', kind, assignment: item })))
      .toEqual(['assignments', 'assignments', 'answered', 'answered', 'answered', 'deadlines']);
  });
  test('homework and absence have their own toggles', () => {
    expect(changeCategory({ type: 'homework', kind: 'tomorrow', lesson: lesson('A', '2026-12-15') })).toBe('homework');
    const absence: AbsenceItem = { key: '1', date: '2026-12-14', hold: 'h', module: '', pct: 100, missing: false };
    expect(changeCategory({ type: 'absence', kind: 'new', absence })).toBe('absence');
  });
});

describe('homeworkForTomorrow', () => {
  const evening = new Date(2026, 11, 14, 18, 0);
  const lessons = [
    lesson('DA', '2026-12-15', { start: '12:00', homework: ['Læs s. 12–20'] }),
    lesson('MA', '2026-12-15', { start: '08:10', homework: ['Opg. 3'] }),
    lesson('EN', '2026-12-15', { homework: ['Glose'], cancelled: true }),
    lesson('FY', '2026-12-15'),
    lesson('KE', '2026-12-16', { homework: ['Rapport'] }),
  ];

  test('from 17:00: tomorrow only, not cancelled, with homework, in time order', () => {
    expect(homeworkForTomorrow(lessons, evening).map((c) => c.lesson.key)).toEqual(['MA', 'DA']);
  });

  test('nothing before 17:00', () => {
    expect(homeworkForTomorrow(lessons, new Date(2026, 11, 14, 16, 59))).toEqual([]);
  });

  test('one signature per lesson and date, so later additions are announced alone', () => {
    const [first] = homeworkForTomorrow(lessons, evening);
    expect(changeSignature(first)).toBe('h:2026-12-15:MA');
  });
});

describe('diffAbsence', () => {
  const item = (key: string, date: string, pct = 100): AbsenceItem => ({ key, date, hold: '1x MA', module: '2. modul', pct, missing: false });
  const prev = (items: AbsenceItem[], seen: Record<string, string> = Object.fromEntries(items.filter((i) => i.pct > 0).map((i) => [i.key, i.date]))): AbsenceSection =>
    ({ takenAt: MON.getTime() - 5 * 24 * HOUR, items, seen });

  test('no previous section → silent baseline that remembers every key', () => {
    const result = diffAbsence(undefined, [item('a', '2026-12-10')], MON);
    expect(result.changes).toEqual([]);
    expect(result.seen).toEqual({ a: '2026-12-10' });
  });

  test('a new registration notifies, even against an older baseline', () => {
    const result = diffAbsence(prev([item('a', '2026-12-10')]), [item('a', '2026-12-10'), item('b', '2026-12-14')], MON);
    expect(result.changes.map((c) => c.absence.key)).toEqual(['b']);
  });

  test('removed and re-added (entered in error) does not notify twice', () => {
    const removed = diffAbsence(prev([item('a', '2026-12-10'), item('b', '2026-12-14')]), [item('a', '2026-12-10')], MON);
    expect(removed.changes).toEqual([]);
    expect(removed.seen.b).toBe('2026-12-14');
    const back = diffAbsence({ takenAt: MON.getTime(), items: [item('a', '2026-12-10')], seen: removed.seen },
      [item('a', '2026-12-10'), item('b', '2026-12-14')], MON);
    expect(back.changes).toEqual([]);
  });

  test('old lessons, 0 % rows and long-gone keys', () => {
    const result = diffAbsence(prev([], { old: '2026-09-01' }), [item('late', '2026-11-20'), item('zero', '2026-12-14', 0)], MON);
    expect(result.changes).toEqual([]);
    expect(result.seen).toEqual({ late: '2026-11-20' });
    // A 0 % row that later becomes real absence is news.
    const later = diffAbsence({ ...prev([]), seen: result.seen }, [item('zero', '2026-12-14', 50)], MON);
    expect(later.changes.map((c) => c.absence.pct)).toEqual([50]);
  });
});
