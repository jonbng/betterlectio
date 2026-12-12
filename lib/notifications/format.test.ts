import { describe, expect, test } from 'bun:test';
import type { Change, LessonChange } from './diff';
import { BURST_LIMIT, buildNotifications, lectioUrls } from './format';
import type { LessonItem } from './types';

const MON = new Date(2026, 11, 14, 9, 0);
const urls = lectioUrls('https://www.lectio.dk', '94');
const opts = (locale: 'da' | 'en' = 'da') => ({ now: MON, locale, urls, weekParamFor: () => '512026', idPrefix: 't' });

function lessonChange(key: string, date: string, kind: LessonChange['kind'] = 'cancelled', overrides: Partial<LessonItem> = {}): LessonChange {
  const lesson: LessonItem = {
    key, date, start: '10:00', end: '11:30', title: '', hold: `1x ${key}`, teachers: ['ABC'], room: '21',
    cancelled: kind === 'cancelled', url: `https://www.lectio.dk/a/${key}`, ...overrides,
  };
  return { type: 'schedule', kind, lesson, before: { ...lesson, cancelled: false, room: '11', start: '08:10' } };
}

const message = (id: string): Change => ({
  type: 'messages', kind: 'new', message: { id, subject: `Emne ${id}`, sender: 'Lærer Hansen', dateText: '08:00', unread: true },
});

describe('buildNotifications', () => {
  test('nothing in, nothing out', () => {
    expect(buildNotifications([], opts())).toEqual([]);
  });

  test('today/tomorrow schedule changes are individual and high priority', () => {
    const specs = buildNotifications([lessonChange('MA', '2026-12-14'), lessonChange('DA', '2026-12-15', 'room')], opts());
    expect(specs.map((s) => [s.title, s.priority, s.type])).toEqual([
      ['Aflyst: 1x MA', 2, 'schedule'],
      ['Nyt lokale: 1x DA', 2, 'schedule'],
    ]);
    expect(specs[0].message).toBe('I dag 10:00');
    expect(specs[1].message).toBe('I morgen 10:00: lokale 11 → 21');
    expect(specs[0].url).toBe('https://www.lectio.dk/a/MA');
  });

  test('more than three soon changes collapse into one summary', () => {
    const changes = ['A', 'B', 'C', 'D'].map((k) => lessonChange(k, '2026-12-14'));
    const specs = buildNotifications(changes, opts());
    expect(specs).toHaveLength(1);
    expect(specs[0].title).toBe('4 ændringer i dag og i morgen');
    expect(specs[0].message.split('\n')).toHaveLength(4); // 3 lines + "+1 mere"
    expect(specs[0].message).toContain('+1 mere');
  });

  test('later changes: one is individual, several are one low-priority summary', () => {
    const one = buildNotifications([lessonChange('A', '2026-12-22')], opts());
    expect(one.map((s) => [s.title, s.priority])).toEqual([['Aflyst: 1x A', 1]]);
    const many = buildNotifications(['A', 'B', 'C'].map((k) => lessonChange(k, '2026-12-22')), opts());
    expect(many.map((s) => [s.title, s.priority, s.url])).toEqual([
      ['3 ændringer i dit skema', 0, 'https://www.lectio.dk/lectio/94/SkemaNy.aspx?week=512026'],
    ]);
  });

  test('a lesson moved from tomorrow to next week counts as soon', () => {
    const change = lessonChange('A', '2026-12-22', 'moved');
    change.before = { ...change.lesson, date: '2026-12-15' };
    const [spec] = buildNotifications([change], opts());
    expect(spec.priority).toBe(2);
    expect(spec.message).toMatch(/^I morgen 10:00 → /);
  });

  test('messages: up to two individual with sender + subject, then a summary', () => {
    const two = buildNotifications([message('1'), message('2')], opts());
    expect(two.map((s) => [s.title, s.message, s.url])).toEqual([
      ['Ny besked fra Lærer Hansen', 'Emne 1', 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=1'],
      ['Ny besked fra Lærer Hansen', 'Emne 2', 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=2'],
    ]);
    const three = buildNotifications([message('1'), message('2'), message('3')], opts());
    expect(three.map((s) => [s.title, s.url])).toEqual([['3 nye beskeder', 'https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-70']]);
  });

  test('grades never reveal the grade itself', () => {
    const [spec] = buildNotifications([{
      type: 'grades', kind: 'new',
      grade: { key: '1x MA|1.standpunkt', hold: '1x MA', fag: 'Matematik A', column: '1. standpunkt', grade: '12' },
    }], opts());
    expect(spec.title).toBe('Ny karakter');
    expect(spec.message).toBe('Du har fået en karakter i Matematik A (1. standpunkt)');
    expect(spec.message).not.toContain('12');
    expect(spec.url).toBe('https://www.lectio.dk/lectio/94/grades/grade_report.aspx');
  });

  test('assignments', () => {
    const specs = buildNotifications([{
      type: 'assignments', kind: 'deadline',
      assignment: { id: 'ex1', title: 'Essay', hold: '1x DA', deadlineText: '20/12-2026 23:59', status: 'venter', grade: '', url: 'https://www.lectio.dk/x' },
    }], opts());
    expect(specs.map((s) => [s.title, s.message, s.url])).toEqual([['Ny afleveringsfrist', '1x DA · Essay\nFrist: 20/12-2026 23:59', 'https://www.lectio.dk/x']]);
  });

  test('a burst beyond the limit becomes a single generic notification', () => {
    const changes = Array.from({ length: BURST_LIMIT + 1 }, (_, i) => message(String(i)));
    const specs = buildNotifications(changes, opts());
    expect(specs).toHaveLength(1);
    expect(specs[0].title).toBe('Der er sket meget i Lectio');
  });

  test('English locale', () => {
    const [spec] = buildNotifications([lessonChange('MA', '2026-12-14')], opts('en'));
    expect(spec.title).toBe('Cancelled: 1x MA');
    expect(spec.message).toBe('Today 10:00');
  });

  test('ids are unique within a batch', () => {
    const specs = buildNotifications([lessonChange('A', '2026-12-14'), message('1'), message('2')], opts());
    expect(new Set(specs.map((s) => s.id)).size).toBe(specs.length);
  });
});
