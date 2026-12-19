/**
 * Parse a fetched Lectio `SkemaNy.aspx` week into the `sync_student_week`
 * payload shape.
 *
 * Lessons in Supabase are shared per school (`lessons` is keyed by
 * `(school_id, lesson_key)`), so this deliberately mirrors the iOS
 * `ScheduleParser.parseTooltip` / `resolvedEventId` output field for field.
 * Diverging from the apps would make rows flip between two representations
 * whenever an app user and an extension user share a lesson.
 */

import { brickTimesOnDay, parseBrickTimeRange } from '@/lib/brick-time';
import { getIsoWeekKey } from '@/lib/iso-week';
import { readSchoolYear, schoolYearStatus } from '@/lib/school-year';

export type SyncLessonStatus = 'normal' | 'cancelled' | 'changed';

export interface SyncLesson {
  lesson_key: string;
  lesson_date: string; // YYYY-MM-DD
  start_time: string; // "HH:MM" or "" for all-day
  end_time: string;
  title: string;
  teacher: string | null;
  room: string | null;
  status: SyncLessonStatus;
  notes: string | null;
  homework: string | null;
}

export interface ParsedTooltip {
  title: string;
  startTime: string;
  endTime: string;
  teacher: string | null;
  room: string | null;
  notes: string | null;
  homework: string | null;
  isAllDay: boolean;
  /**
   * First day ("YYYY-MM-DD") of the brick's full time range when the tooltip
   * has one (multi-day bricks repeat in every day column they cover), else null.
   */
  spanStartDate: string | null;
}

export class ScheduleParseError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'ScheduleParseError';
  }
}

const TIME_RANGE = /(\d{1,2}:\d{2})\s+(?:til|-)\s+(\d{1,2}:\d{2})/;

function padClock(value: string): string {
  const [h, m] = value.split(':');
  return `${h.padStart(2, '0')}:${m}`;
}

/**
 * Port of iOS `ScheduleParser.parseTooltip`. With `columnDate` (the brick's
 * `data-date`), the multi-day form "d/M-yyyy HH:mm til d/M-yyyy HH:mm" is
 * clamped to that day like iOS `brickTimes`: first day ends 23:59, last day
 * starts 00:00, and a fully covered middle day becomes all-day.
 */
export function parseLessonTooltip(tooltip: string, columnDate?: string): ParsedTooltip {
  const lines = tooltip.split(/\r?\n/).map((line) => line.trim());
  let title: string | null = null;
  let timeInfo = '';
  let teacher: string | null = null;
  let room: string | null = null;
  let notes: string | null = null;
  let homework: string | null = null;
  let holdName: string | null = null;
  let isAllDay = false;
  let section: 'note' | 'homework' | 'other' | null = null;

  for (const line of lines) {
    if (!line) continue;
    if (line === 'Ændret!' || line === 'Aflyst!') continue;
    if (line.includes('Hele dagen')) {
      isAllDay = true;
    } else if (!timeInfo && /\d{1,2}:\d{2}\s+(til|-)\s+(\d{1,2}\/\d{1,2}-\d{4}\s+)?\d{1,2}:\d{2}/.test(line)) {
      timeInfo = line;
    } else if (line.startsWith('Hold:')) {
      holdName = line.slice('Hold:'.length).trim();
    } else if (line.startsWith('Lærer:') || line.startsWith('Lærere:')) {
      teacher = line.replace('Lærer:', '').replace('Lærere:', '').trim();
    } else if (line.startsWith('Lokale:')) {
      room = line.slice('Lokale:'.length).trim();
    } else if (line.startsWith('Lokaler:')) {
      room = line.slice('Lokaler:'.length).trim();
    } else if (line.startsWith('Note:')) {
      section = 'note';
      notes = '';
    } else if (line.startsWith('Lektier:')) {
      section = 'homework';
      homework = '';
    } else if (line.startsWith('Øvrigt indhold:')) {
      section = 'other';
    } else if (section === 'note') {
      notes = `${notes ?? ''}${line}\n`;
    } else if (section === 'homework') {
      homework = `${homework ?? ''}${line}\n`;
    } else if (title === null && section === null && !line.includes('/') && !line.includes(':')) {
      title = line;
    }
  }

  // Hold names starting with a digit ("1x Fy") are real subjects; generic
  // groups ("Alle 1. G. elever") fall back to the activity title.
  const finalTitle = holdName && /^\d/.test(holdName) ? holdName : title ?? holdName ?? 'Ukendt';

  let startTime = '';
  let endTime = '';
  const range = columnDate && timeInfo ? parseBrickTimeRange(timeInfo, columnDate) : null;
  if (!isAllDay) {
    const onDay = range && columnDate ? brickTimesOnDay(range, columnDate) : null;
    if (onDay?.coversWholeDay) {
      isAllDay = true;
    } else if (onDay) {
      startTime = onDay.startTime;
      endTime = onDay.endTime;
    } else {
      const plain = TIME_RANGE.exec(timeInfo) ?? TIME_RANGE.exec(tooltip);
      if (plain) {
        startTime = padClock(plain[1]);
        endTime = padClock(plain[2]);
      }
    }
  }

  return {
    title: finalTitle,
    startTime,
    endTime,
    teacher,
    room,
    notes: notes?.trim() ?? null,
    homework: homework?.trim() ?? null,
    isAllDay,
    spanStartDate: range ? range.start.date : null,
  };
}

/** Port of iOS `resolvedEventId`: brikid, then absid/aftaleid from href. */
export function resolveLessonKey(brikId: string | null, href: string | null): string | null {
  const trimmed = brikId?.trim();
  if (trimmed) return trimmed;
  const abs = /absid=(\d+)/.exec(href ?? '');
  if (abs) return `ABS${abs[1]}`;
  const aft = /aftaleid=(\d+)/.exec(href ?? '');
  if (aft) return `AFT${aft[1]}`;
  return null;
}

async function contentBasedKey(date: string, tooltip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${date}|${tooltip}`));
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `AD${hex}`;
}

interface DayLesson {
  lesson: SyncLesson;
  /** First day of the brick's full range, when known (see ParsedTooltip). */
  spanStartDate: string | null;
}

async function toLesson(brick: Element, date: string): Promise<DayLesson | null> {
  const tooltip = brick.getAttribute('data-tooltip') ?? '';
  if (!tooltip.trim()) return null;
  const parsed = parseLessonTooltip(tooltip, date);
  if (!parsed.isAllDay && !parsed.startTime) return null;
  const key = resolveLessonKey(brick.getAttribute('data-brikid'), brick.getAttribute('href'))
    ?? await contentBasedKey(date, tooltip);
  if (key.length > 256) return null;
  const status: SyncLessonStatus = brick.classList.contains('s2cancelled')
    ? 'cancelled'
    : brick.classList.contains('s2changed')
      ? 'changed'
      : 'normal';
  return {
    lesson: {
      lesson_key: key,
      lesson_date: date,
      start_time: parsed.startTime,
      end_time: parsed.endTime,
      title: parsed.title.slice(0, 1000),
      teacher: parsed.teacher,
      room: parsed.room,
      status,
      notes: parsed.notes,
      homework: parsed.homework,
    },
    spanStartDate: parsed.spanStartDate,
  };
}

/** Separator between a lesson key and the day of a repeated multi-day row. */
export const DAY_KEY_SEPARATOR = '@';

/**
 * Give every row a key that is unique within the week.
 *
 * A multi-day brick sits in every day column it covers, with the same
 * brikid on each day, and the week has one row per brick per day (like
 * iOS/Android and the corpus goldens). `lessons` is keyed by
 * `(school_id, lesson_key)` and `sync_student_week` rejects a payload with a
 * repeated key ("Duplicate lesson keys"), so the repeats need their own key:
 * the brick's first day keeps the plain key (so lesson content and existing
 * rows stay linked), every other day becomes `<key>@<date>`.
 *
 * A row is a continuation when its tooltip range started on an earlier day.
 * The plain key goes to the earliest row that is not a continuation; if every
 * row of a key is a continuation (a brick running Fri→Mon, seen from the
 * Monday week), none gets it, so next week's sync never moves the Friday row.
 */
export function assignWeekKeys(rows: ReadonlyArray<DayLesson>): SyncLesson[] {
  const plainDay = new Map<string, string>();
  for (const { lesson, spanStartDate } of rows) {
    const continuation = !!spanStartDate && spanStartDate < lesson.lesson_date;
    if (continuation) continue;
    const current = plainDay.get(lesson.lesson_key);
    if (current === undefined || lesson.lesson_date < current) plainDay.set(lesson.lesson_key, lesson.lesson_date);
  }
  const out: SyncLesson[] = [];
  const seen = new Set<string>();
  for (const { lesson } of rows) {
    const plain = plainDay.get(lesson.lesson_key) === lesson.lesson_date;
    const suffixed = `${lesson.lesson_key}${DAY_KEY_SEPARATOR}${lesson.lesson_date}`;
    const key = plain || suffixed.length > 256 ? lesson.lesson_key : suffixed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...lesson, lesson_key: key });
  }
  return out;
}

/** The brick's own key for a week row: strips the `@<date>` of a repeated multi-day row. */
export function baseLessonKey(key: string): string {
  const match = /^(.*)@\d{4}-\d{2}-\d{2}$/.exec(key);
  return match ? match[1] : key;
}

/**
 * Parse one week. Throws `ScheduleParseError` when the document does not look
 * like the expected student's schedule, so a login page, error page or
 * someone else's schedule can never replace the stored week (sync_student_week
 * deletes lessons missing from the payload).
 */
export async function parseScheduleWeek(doc: Document, expectedStudentId: string): Promise<SyncLesson[]> {
  return parseScheduleWeekFor(doc, { param: 'elevid', id: expectedStudentId });
}

/** Whose schedule a SkemaNy page must be: a student (`elevid`) or a teacher (`laererid`). */
export interface ScheduleOwner {
  param: 'elevid' | 'laererid';
  id: string;
}

/**
 * `parseScheduleWeek` for any student or teacher (schedule compare). Same
 * identity and shape guards: the page must link to `param=id`.
 */
export async function parseScheduleWeekFor(doc: Document, owner: ScheduleOwner): Promise<SyncLesson[]> {
  if (!/^\d{1,20}$/.test(owner.id)) throw new ScheduleParseError('schedule_identity_mismatch');
  const html = doc.documentElement?.outerHTML ?? '';
  if (!new RegExp(`${owner.param}=${owner.id}(?:[&'"]|$)`).test(html)) {
    throw new ScheduleParseError('schedule_identity_mismatch');
  }
  return parseScheduleWeekTable(doc);
}

/**
 * The week grid of a SkemaNy page whose owner the caller already verified
 * (a student/teacher via `parseScheduleWeekFor`, a room by its own guard in
 * `lib/lokaler-occupancy.ts`). Same shape guards: exactly one week of 5–8
 * dated day columns, at most 250 rows.
 */
export async function parseScheduleWeekTable(doc: Document): Promise<SyncLesson[]> {
  const table = doc.querySelector('table.s2skema');
  if (!table) throw new ScheduleParseError('schedule_table_missing');
  const days = Array.from(table.querySelectorAll('td[data-date]'));
  if (days.length < 5 || days.length > 8) throw new ScheduleParseError('schedule_day_shape_invalid');

  // One row per brick per day column (a multi-day brick repeats in each
  // column it covers, clipped to that day by brick-time.ts). A brick listed
  // twice on the same day is kept once, preferring its grid copy.
  const seen = new Set<string>();
  const take = (row: DayLesson | null, into: DayLesson[]) => {
    if (!row) return;
    const id = `${row.lesson.lesson_date}|${row.lesson.lesson_key}`;
    if (seen.has(id)) return;
    seen.add(id);
    into.push(row);
  };
  const gridRows: DayLesson[] = [];
  const infoRows: DayLesson[] = [];
  const dateByColumn = new Map<number, string>();

  for (const day of days) {
    const date = day.getAttribute('data-date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ScheduleParseError('schedule_date_invalid');
    const parent = day.parentElement;
    if (parent) dateByColumn.set(Array.from(parent.children).indexOf(day), date);
    for (const brick of Array.from(day.querySelectorAll('a.s2skemabrik.s2brik'))) {
      take(await toLesson(brick, date), gridRows);
    }
  }

  // All-day ("Hele dagen") chips live in the info row above the grid, matched
  // to dates by column index.
  const infoRow = days[0]?.parentElement?.previousElementSibling;
  if (infoRow) {
    for (const [index, cell] of Array.from(infoRow.children).entries()) {
      if (!cell.classList.contains('s2infoHeader')) continue;
      const date = dateByColumn.get(index);
      if (!date) continue;
      for (const brick of Array.from(cell.querySelectorAll('a.s2skemabrik'))) {
        if (!(brick.getAttribute('data-tooltip') ?? '').includes('Hele dagen')) continue;
        take(await toLesson(brick, date), infoRows);
      }
    }
  }

  const rows = [...infoRows, ...gridRows]; // page order: the info row is above the grid
  if (rows.length > 250) throw new ScheduleParseError('schedule_event_shape_invalid');
  return assignWeekKeys(rows);
}

// ── Background-fetch guards ─────────────────────────────────────────────

export type WeekFetchResult =
  | { kind: 'ok'; lessons: SyncLesson[] }
  /** Lectio answered with another week (outside the selected school year). */
  | { kind: 'wrong-week' }
  /** Another school year is selected in the Lectio session. */
  | { kind: 'other-year'; selected: number; current: number }
  | { kind: 'logged-out' };

/**
 * Validate a fetched SkemaNy document for `date`'s week. Throws
 * `ScheduleParseError` on identity/shape problems (see parseScheduleWeek).
 */
export async function parseFetchedWeek(
  doc: Document,
  studentId: string,
  date: Date,
  now = new Date(),
): Promise<WeekFetchResult> {
  const year = schoolYearStatus(readSchoolYear(doc), now);
  if (year.kind === 'other') return { kind: 'other-year', selected: year.selected, current: year.current };
  const lessons = await parseScheduleWeek(doc, studentId);
  const wanted = getIsoWeekKey(date);
  const days = Array.from(doc.querySelectorAll('table.s2skema td[data-date]'), (cell) => cell.getAttribute('data-date') ?? '');
  const inWeek = days.some((day) => {
    const [y, m, d] = day.split('-').map(Number);
    return !!y && getIsoWeekKey(new Date(y, m - 1, d)) === wanted;
  });
  return inWeek ? { kind: 'ok', lessons } : { kind: 'wrong-week' };
}
