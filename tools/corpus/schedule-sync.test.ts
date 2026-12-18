// The rows the extension sends to `sync_student_week` (lib/calendar-feed.ts
// sends `parseFetchedWeek`'s lessons as `p_lessons`) must be the golden's
// per-day rows: one row per brick per day column, clipped to that day
// (multi-day bricks included, same rule as iOS/Android), and a payload the
// RPC accepts. corpus.test.ts compares the canonical model; this compares the
// raw payload, so a key or field the model normalises away can't hide.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseHTML } from 'linkedom';
import { baseLessonKey, DAY_KEY_SEPARATOR, parseScheduleWeek, type SyncLesson } from '../../lib/schedule-week-parse';
import { studentIdOf } from './canonical';

const root = process.env.LECTIO_CORPUS_DIR || join(import.meta.dir, '../../test-corpus');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
  entries: { page: string; fixture: string; golden: string }[];
};
const weeks = manifest.entries.filter((e) => e.page === 'schedule-week');

interface GoldenLesson {
  key: string;
  date: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  title: string;
  teacher: string | null;
  room: string | null;
  status: string;
  note: string | null;
  homework: string | null;
}

const orNull = (v: string | null | undefined) => (v == null || v === '' ? null : v);

/** One payload row as the golden models it. */
function asGolden(l: SyncLesson): GoldenLesson {
  return {
    key: baseLessonKey(l.lesson_key),
    date: l.lesson_date,
    start: orNull(l.start_time),
    end: orNull(l.end_time),
    allDay: !l.start_time,
    title: l.title,
    teacher: orNull(l.teacher),
    room: orNull(l.room),
    status: l.status,
    note: orNull(l.notes),
    homework: orNull(l.homework),
  };
}

const sortRows = (rows: GoldenLesson[]) =>
  [...rows].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? '') || a.key.localeCompare(b.key) || a.title.localeCompare(b.title));

/** The checks `sync_student_week` runs before it writes anything (see its migration). */
function rpcRejection(rows: SyncLesson[]): string | null {
  for (const x of rows) {
    if (!x.lesson_key || !x.lesson_key.trim() || x.lesson_key.length > 256) return 'Invalid lesson payload (key)';
    if (!x.lesson_date || x.start_time == null || x.end_time == null) return 'Invalid lesson payload (date/time)';
    if (!x.title || !x.title.trim() || x.title.length > 1000) return 'Invalid lesson payload (title)';
    if (!['normal', 'cancelled', 'moved', 'changed'].includes(x.status ?? 'normal')) return 'Invalid lesson payload (status)';
  }
  if (new Set(rows.map((x) => x.lesson_key.trim())).size !== rows.length) return 'Duplicate lesson keys';
  return null;
}

async function payload(fixture: string): Promise<SyncLesson[]> {
  const html = readFileSync(join(root, fixture), 'utf8');
  return parseScheduleWeek(parseHTML(html).document as unknown as Document, studentIdOf(html) ?? '');
}

describe('sync_student_week payload equals the golden per-day rows', () => {
  test('the corpus has multi-day weeks to check', () => {
    expect(weeks.some((e) => e.fixture.includes('multiday'))).toBe(true);
  });

  for (const entry of weeks) {
    test(entry.fixture, async () => {
      const rows = await payload(entry.fixture);
      const golden = JSON.parse(readFileSync(join(root, entry.golden), 'utf8')).model.lessons as GoldenLesson[];
      expect(rows.length).toBe(golden.length);
      expect(sortRows(rows.map(asGolden))).toEqual(sortRows(golden));
      expect(rpcRejection(rows)).toBeNull();
    });
  }

  test('multi-day bricks: one row per covered day, first day plain key, the rest <key>@<date>', async () => {
    let multiDay = 0;
    for (const entry of weeks) {
      const rows = await payload(entry.fixture);
      const byBrick = new Map<string, SyncLesson[]>();
      for (const row of rows) byBrick.set(baseLessonKey(row.lesson_key), [...(byBrick.get(baseLessonKey(row.lesson_key)) ?? []), row]);
      for (const [key, group] of byBrick) {
        if (group.length < 2) continue;
        multiDay++;
        const dates = group.map((r) => r.lesson_date);
        expect(new Set(dates).size, `${entry.fixture} ${key}`).toBe(group.length);
        for (const row of group) {
          if (row.lesson_key !== key) expect(row.lesson_key).toBe(`${key}${DAY_KEY_SEPARATOR}${row.lesson_date}`);
        }
        // At most one row keeps the plain key (none when the brick began last week).
        expect(group.filter((r) => r.lesson_key === key).length).toBeLessThanOrEqual(1);
      }
    }
    expect(multiDay).toBeGreaterThan(0);
  });
});
