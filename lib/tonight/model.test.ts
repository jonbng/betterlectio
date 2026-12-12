import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  activeCountdowns,
  addTodo,
  assignmentCountdown,
  deadlinesForTonight,
  homeworkForDay,
  pruneTodos,
  removeCountdown,
  sanitizeCountdowns,
  sanitizeTodos,
  splitHoldPrefix,
  todosForTarget,
  toggleTodo,
  upsertCountdown,
  type TonightHomework,
} from './model';

const previousTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Copenhagen'; });
afterAll(() => { process.env.TZ = previousTz; });

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);

function hw(key: string, lessonAt: Date, items: string[] = []): TonightHomework {
  return {
    key, entryId: key, hold: '1x MA', text: key, fullText: key, activityUrl: `/a?absid=${key}`,
    lessonAt, dateText: '', title: null, items, note: null, teacher: null, room: null,
  };
}

describe('splitHoldPrefix', () => {
  test('recovers a multi-word hold the forside parser dropped', () => {
    expect(splitHoldPrefix('', '2g SP 2: - la evelu, 24-27')).toEqual({ hold: '2g SP 2', text: 'la evelu, 24-27' });
  });
  test('keeps an existing hold and plain text', () => {
    expect(splitHoldPrefix('1x MA', 'Læs s. 4')).toEqual({ hold: '1x MA', text: 'Læs s. 4' });
    expect(splitHoldPrefix('', 'Note: læs')).toEqual({ hold: '', text: 'Note: læs' });
  });
});

describe('homeworkForDay', () => {
  const monday = at(2026, 12, 14, 0);
  test('uses only forside rows when the island reaches past the target day', () => {
    const forside = [hw('1', at(2026, 12, 14, 8)), hw('2', at(2026, 12, 15, 8))];
    const snapshot = [hw('3', at(2026, 12, 14, 10))]; // stale: removed by the teacher
    expect(homeworkForDay(forside, snapshot, monday, 5).map((h) => h.key)).toEqual(['1']);
  });
  test('fills from the Lektier snapshot when the island is cut off', () => {
    const forside = [1, 2, 3, 4, 5].map((n) => hw(String(n), at(2026, 12, 14, 7 + n)));
    const snapshot = [hw('6', at(2026, 12, 14, 14)), hw('1', at(2026, 12, 14, 8), ['rich']), hw('9', at(2026, 12, 15, 8))];
    const result = homeworkForDay(forside, snapshot, monday, 5);
    expect(result.map((h) => h.key)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(result[0].items).toEqual([]); // forside wins on conflicts
  });
  test('enriches forside rows with snapshot items when both know them', () => {
    const forside = [hw('1', at(2026, 12, 14, 8))];
    const snapshot = [hw('1', at(2026, 12, 14, 8), ['Læs s. 4', 'Opg. 2'])];
    expect(homeworkForDay(forside, snapshot, monday, 5)[0].items).toEqual(['Læs s. 4', 'Opg. 2']);
  });
});

describe('deadlinesForTonight', () => {
  const now = at(2026, 12, 11, 18);
  const monday = at(2026, 12, 14, 0);
  const src = (id: string, deadline: Date, status?: 'venter' | 'afleveret') => ({
    title: `Opgave ${id}`, url: `ElevAflevering.aspx?exerciseid=${id}`, hold: '1x DA', deadline, deadlineText: '', status,
  });
  test('merges sources, dedupes and drops submitted ones', () => {
    const forside = [src('1', at(2026, 12, 13, 23, 59)), src('2', at(2026, 12, 12, 12))];
    const cache = [src('1', at(2026, 12, 13, 23, 59)), src('2', at(2026, 12, 12, 12), 'afleveret'), src('3', at(2026, 12, 20))];
    expect(deadlinesForTonight([forside, cache], now, monday).map((d) => d.key)).toEqual(['opgave:1']);
  });
});

describe('to-dos', () => {
  const now = at(2026, 12, 14, 19);
  test('add, toggle, filter for the target day', () => {
    let todos = addTodo([], '  Køb lommeregner ', null, now, 'a');
    todos = addTodo(todos, 'Print SRP', '2026-12-15', now, 'b');
    todos = addTodo(todos, 'Senere', '2026-12-20', now, 'c');
    todos = addTodo(todos, '   ', null, now, 'd');
    expect(todos.map((t) => t.text)).toEqual(['Køb lommeregner', 'Print SRP', 'Senere']);
    expect(todosForTarget(todos, at(2026, 12, 15, 0)).map((t) => t.id)).toEqual(['b', 'a']);
    todos = toggleTodo(todos, 'b', now);
    expect(todos[1].done).toBe(true);
    expect(toggleTodo(todos, 'b', now)[1]).toMatchObject({ done: false, doneAt: null });
  });
  test('prunes finished to-dos once their day has passed', () => {
    const todos = sanitizeTodos([
      { id: 'old', text: 'x', date: '2026-12-13', done: true, doneAt: 1 },
      { id: 'open-old', text: 'y', date: '2026-12-01', done: false },
      { id: 'undated-done', text: 'z', date: null, done: true, doneAt: now.getTime() - 1000 },
      { id: 'undated-stale', text: 'w', date: null, done: true, doneAt: now.getTime() - 3 * 86_400_000 },
    ]);
    expect(pruneTodos(todos, now).map((t) => t.id)).toEqual(['open-old', 'undated-done']);
  });
  test('sanitize drops junk', () => {
    expect(sanitizeTodos([null, { id: 'a' }, { id: 'b', text: 'ok', date: 'nope' }, 'x'])).toEqual([
      { id: 'b', text: 'ok', date: null, done: false, doneAt: null, createdAt: 0 },
    ]);
    expect(sanitizeTodos('broken')).toEqual([]);
  });
});

describe('countdowns', () => {
  const now = at(2026, 12, 12, 10);
  const opgave = { title: 'SRP', url: 'ElevAflevering.aspx?exerciseid=42', hold: '3x DA', deadline: at(2027, 3, 5, 12) };
  test('pinning the same assignment again updates it instead of duplicating', () => {
    let list = upsertCountdown([], assignmentCountdown(opgave, now));
    list = upsertCountdown(list, assignmentCountdown({ ...opgave, deadline: at(2027, 3, 8, 12) }, now));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'opgave:42', date: '2027-03-08' });
    expect(removeCountdown(list, 'opgave:42')).toEqual([]);
  });
  test('active countdowns are sorted and expire the day after', () => {
    const list = sanitizeCountdowns([
      { id: 'b', kind: 'custom', title: 'Vinterferie', date: '2027-02-13', createdAt: 1 },
      { id: 'a', kind: 'custom', title: 'Juleferie', date: '2026-12-19', createdAt: 2 },
      { id: 'c', kind: 'custom', title: 'Gammel', date: '2026-12-11', createdAt: 3 },
      { id: 'd', kind: 'weird', title: 'x', date: '2026-12-20' },
    ]);
    expect(activeCountdowns(list, now).map((c) => c.id)).toEqual(['a', 'b']);
    expect(activeCountdowns(list, at(2026, 12, 11, 23)).map((c) => c.id)).toEqual(['c', 'a', 'b']);
  });
});
