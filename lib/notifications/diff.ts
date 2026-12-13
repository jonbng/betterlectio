// Pure diff engine: previous snapshot section + freshly parsed items → changes.
//
// Rules that keep this from ever spamming:
//   * No previous section (first run, new owner, stale baseline) → no changes.
//   * Schedule lessons are only diffed inside ISO weeks the previous snapshot
//     also covered. On Monday the new "next week" is therefore a silent
//     baseline instead of a burst (Android's NotificationDiffWorker bug).
//   * Only lessons that have not ended yet are reported.
//   * Disappearing items are never reported (Lectio filters lists by date).

import {
  HOMEWORK_DIGEST_HOUR,
  type AbsenceItem,
  type AbsenceSection,
  type AssignmentItem,
  type GradeItem,
  type LessonItem,
  type ListSection,
  type MessageItem,
  type NotifyCategory,
  type ScheduleSection,
} from './types';

export type LessonChangeKind = 'cancelled' | 'reinstated' | 'moved' | 'room' | 'teacher' | 'added';

export interface LessonChange {
  type: 'schedule';
  kind: LessonChangeKind;
  lesson: LessonItem;
  before?: LessonItem;
}

export interface MessageChange {
  type: 'messages';
  kind: 'new';
  message: MessageItem;
}

export type AssignmentChangeKind =
  | 'new'
  | 'deadline'
  /** A handed-in assignment got a real grade. */
  | 'graded'
  /** The teacher's note to the student ("Elevnote") appeared. */
  | 'returned'
  /** A handed-in assignment stopped waiting on the teacher (Afventer: Lærer → …). */
  | 'processed'
  /** 24 h / 2 h before the deadline of work not handed in yet. */
  | 'reminder';

export interface AssignmentChange {
  type: 'assignments';
  kind: AssignmentChangeKind;
  assignment: AssignmentItem;
  before?: AssignmentItem;
  /** For reminders: which reminder (24 or 2 hours before). */
  hoursBefore?: 24 | 2;
}

export interface GradeChange {
  type: 'grades';
  kind: 'new' | 'changed';
  grade: GradeItem;
  before?: GradeItem;
}

/** A lesson tomorrow that has homework (the evening digest is built from these). */
export interface HomeworkChange {
  type: 'homework';
  kind: 'tomorrow';
  lesson: LessonItem;
}

export interface AbsenceChange {
  type: 'absence';
  kind: 'new';
  absence: AbsenceItem;
}

export type Change = LessonChange | MessageChange | AssignmentChange | GradeChange | HomeworkChange | AbsenceChange;

/** Baselines older than this are replaced silently rather than diffed. */
export const STALE_BASELINE_MS = 3 * 24 * 60 * 60 * 1000;

export function isFreshBaseline(section: { takenAt: number } | undefined, now: number): boolean {
  return !!section && now - section.takenAt <= STALE_BASELINE_MS && section.takenAt <= now + 60_000;
}

// ── Date helpers (local time) ──────────────────────────────────────────

export function localISODate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return localISODate(new Date(y, m - 1, d + days));
}

function localHHMM(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** True once the lesson has finished (all-day bricks count until the day ends). */
export function lessonHasEnded(lesson: Pick<LessonItem, 'date' | 'end'>, now: Date): boolean {
  const today = localISODate(now);
  if (lesson.date !== today) return lesson.date < today;
  return !!lesson.end && lesson.end <= localHHMM(now);
}

// ── Schedule ───────────────────────────────────────────────────────────

/** ISO week key (2026-W51) for a YYYY-MM-DD date. */
export function isoWeekKeyOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const week = Math.ceil(((date.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function sameTeachers(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((teacher, index) => teacher === b[index]);
}

/** Identity used to re-match a lesson whose brik id Lectio regenerated. */
function slotKey(lesson: LessonItem): string {
  return `${lesson.date}|${lesson.start}|${lesson.end}|${lesson.hold || lesson.title}`;
}

function compareLesson(before: LessonItem, after: LessonItem): LessonChangeKind | null {
  if (!before.cancelled && after.cancelled) return 'cancelled';
  if (before.cancelled && !after.cancelled) return 'reinstated';
  if (after.cancelled) return null; // still cancelled: room/teacher edits are irrelevant
  if (before.date !== after.date || before.start !== after.start || before.end !== after.end) return 'moved';
  if (before.room !== after.room) return 'room';
  if (!sameTeachers(before.teachers, after.teachers)) return 'teacher';
  return null;
}

export function diffSchedule(
  prev: ScheduleSection | undefined,
  next: ScheduleSection,
  now: Date,
): LessonChange[] {
  if (!isFreshBaseline(prev, now.getTime())) return [];
  const previous = prev!;
  const coveredWeeks = new Set(previous.weeks.filter((week) => next.weeks.includes(week)));
  const inCoveredWeek = (lesson: LessonItem) => coveredWeeks.has(isoWeekKeyOf(lesson.date));

  const prevByKey = new Map(previous.lessons.map((lesson) => [lesson.key, lesson]));
  const nextKeys = new Set(next.lessons.map((lesson) => lesson.key));
  // Lessons that vanished from a covered week can be re-matched by slot.
  const orphansBySlot = new Map<string, LessonItem>();
  for (const lesson of previous.lessons) {
    if (!nextKeys.has(lesson.key) && inCoveredWeek(lesson)) orphansBySlot.set(slotKey(lesson), lesson);
  }

  const changes: LessonChange[] = [];
  for (const lesson of next.lessons) {
    let before = prevByKey.get(lesson.key);
    if (!before) {
      const orphan = orphansBySlot.get(slotKey(lesson));
      if (orphan) {
        orphansBySlot.delete(slotKey(orphan));
        before = orphan;
      }
    }

    if (before) {
      // A lesson moved between a covered week and an uncovered one is still a
      // known lesson, but only report it when either end is in view.
      if (!inCoveredWeek(lesson) && !inCoveredWeek(before)) continue;
      const kind = compareLesson(before, lesson);
      if (!kind) continue;
      if (lessonHasEnded(lesson, now) && lessonHasEnded(before, now)) continue;
      changes.push({ type: 'schedule', kind, lesson, before });
      continue;
    }

    // Brand new brick: only meaningful inside a week we already knew.
    if (!inCoveredWeek(lesson) || lessonHasEnded(lesson, now)) continue;
    changes.push({ type: 'schedule', kind: lesson.cancelled ? 'cancelled' : 'added', lesson });
  }
  return changes;
}

// ── Messages ───────────────────────────────────────────────────────────

/**
 * A thread is "new" when it is unread now and was either unknown, or known as
 * read with a different date text (i.e. a new reply bumped it). Threads that
 * stay unread do not re-notify.
 */
export function diffMessages(
  prev: ListSection<MessageItem> | undefined,
  next: ListSection<MessageItem>,
  now: number,
): MessageChange[] {
  if (!isFreshBaseline(prev, now)) return [];
  const before = new Map(prev!.items.map((item) => [item.id, item]));
  const changes: MessageChange[] = [];
  for (const message of next.items) {
    if (!message.unread) continue;
    const old = before.get(message.id);
    if (!old || (!old.unread && old.dateText !== message.dateText)) {
      changes.push({ type: 'messages', kind: 'new', message });
    }
  }
  return changes;
}

// ── Assignments ────────────────────────────────────────────────────────

/** Lectio uses `--`/dash placeholders for "no grade yet"; `-3` is a real grade. */
export function isMeaningfulGrade(value: string): boolean {
  const grade = value.trim();
  return grade.length > 0 && !/^(?:-{1,2}|[–—])$/.test(grade);
}

const awaitsTeacher = (value: string | undefined) => !!value && /l[æa]rer/i.test(value);

export function diffAssignments(
  prev: ListSection<AssignmentItem> | undefined,
  next: ListSection<AssignmentItem>,
  now: number,
): AssignmentChange[] {
  if (!isFreshBaseline(prev, now)) return [];
  const before = new Map(prev!.items.map((item) => [item.id, item]));
  const changes: AssignmentChange[] = [];
  for (const assignment of next.items) {
    const old = before.get(assignment.id);
    if (!old) {
      // The "current" filter can surface old rows; only open work is news.
      if (assignment.status !== 'afleveret') changes.push({ type: 'assignments', kind: 'new', assignment });
      continue;
    }
    if (!isMeaningfulGrade(old.grade) && isMeaningfulGrade(assignment.grade)) {
      changes.push({ type: 'assignments', kind: 'graded', assignment, before: old });
    } else if (old.hasTeacherNote === false && assignment.hasTeacherNote === true) {
      // `=== false`: v1 snapshots lack the field, which must never look like news.
      changes.push({ type: 'assignments', kind: 'returned', assignment, before: old });
    } else if (old.status === 'afleveret' && awaitsTeacher(old.awaiting)
      && assignment.awaiting !== undefined && !awaitsTeacher(assignment.awaiting)) {
      changes.push({ type: 'assignments', kind: 'processed', assignment, before: old });
    } else if (old.deadlineText && assignment.deadlineText && old.deadlineText !== assignment.deadlineText
      && assignment.status !== 'afleveret') {
      changes.push({ type: 'assignments', kind: 'deadline', assignment, before: old });
    }
  }
  return changes;
}

export const HOUR_MS = 60 * 60 * 1000;

/**
 * Reminders for work not handed in yet: one 24 h before the deadline and one
 * 2 h before. Callers de-duplicate through `changeSignature`, which includes
 * the deadline text, so each fires once and a moved deadline reminds again.
 * First seen inside the last 2 h → only the 2 h reminder.
 */
export function deadlineReminders(items: readonly AssignmentItem[], now: number): AssignmentChange[] {
  const changes: AssignmentChange[] = [];
  for (const assignment of items) {
    if (assignment.status === 'afleveret' || assignment.deadlineAt === undefined) continue;
    const remaining = assignment.deadlineAt - now;
    if (remaining <= 0 || remaining > 24 * HOUR_MS) continue;
    changes.push({ type: 'assignments', kind: 'reminder', assignment, hoursBefore: remaining <= 2 * HOUR_MS ? 2 : 24 });
  }
  return changes;
}

// ── Homework for tomorrow ──────────────────────────────────────────────

/**
 * From HOMEWORK_DIGEST_HOUR on, every lesson tomorrow that has homework and is
 * not cancelled. Not a diff: callers de-duplicate per lesson through
 * `changeSignature`, so the first evening cycle sends the digest and later
 * cycles only announce homework a teacher added afterwards.
 */
export function homeworkForTomorrow(lessons: readonly LessonItem[], now: Date): HomeworkChange[] {
  if (now.getHours() < HOMEWORK_DIGEST_HOUR) return [];
  const tomorrow = addDaysISO(localISODate(now), 1);
  return lessons
    .filter((lesson) => lesson.date === tomorrow && !lesson.cancelled && (lesson.homework?.length ?? 0) > 0)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((lesson) => ({ type: 'homework', kind: 'tomorrow', lesson }));
}

// ── Absence ────────────────────────────────────────────────────────────

/** Registrations older than this are never announced (late edits of old lessons). */
export const ABSENCE_NOTIFY_MAX_AGE_DAYS = 14;
/** How long an announced key is remembered after its lesson date. */
export const ABSENCE_SEEN_DAYS = 60;

/**
 * New absence registrations. Unlike the other lists, Fraværsårsager shows the
 * whole school year, so an older baseline is still a valid comparison; only
 * registrations for lessons in the last two weeks are announced. Keys stay in
 * `seen` after they disappear, so a registration made in error, removed and
 * re-added does not notify again. No previous section → silent baseline.
 */
export function diffAbsence(
  prev: AbsenceSection | undefined,
  items: readonly AbsenceItem[],
  now: Date,
): { changes: AbsenceChange[]; seen: Record<string, string> } {
  const today = localISODate(now);
  const oldestNews = addDaysISO(today, -ABSENCE_NOTIFY_MAX_AGE_DAYS);
  const keepAfter = addDaysISO(today, -ABSENCE_SEEN_DAYS);
  const real = items.filter((item) => item.pct > 0);
  const seen: Record<string, string> = {};
  for (const [key, date] of Object.entries(prev?.seen ?? {})) if (date >= keepAfter) seen[key] = date;
  const changes: AbsenceChange[] = [];
  for (const item of real) {
    if (prev && !(item.key in seen) && item.date >= oldestNews && item.date <= addDaysISO(today, 1)) {
      changes.push({ type: 'absence', kind: 'new', absence: item });
    }
    seen[item.key] = item.date;
  }
  return { changes, seen };
}

// ── Grades ─────────────────────────────────────────────────────────────

export function diffGrades(
  prev: ListSection<GradeItem> | undefined,
  next: ListSection<GradeItem>,
  now: number,
): GradeChange[] {
  if (!isFreshBaseline(prev, now)) return [];
  const before = new Map(prev!.items.map((item) => [item.key, item]));
  const changes: GradeChange[] = [];
  for (const grade of next.items) {
    if (!isMeaningfulGrade(grade.grade)) continue;
    const old = before.get(grade.key);
    if (!old || !isMeaningfulGrade(old.grade)) changes.push({ type: 'grades', kind: 'new', grade });
    else if (old.grade !== grade.grade) changes.push({ type: 'grades', kind: 'changed', grade, before: old });
  }
  return changes;
}

/** Stable signature for de-duplicating a change across polls. */
export function changeSignature(change: Change): string {
  switch (change.type) {
    case 'schedule': {
      const l = change.lesson;
      return `s:${change.kind}:${l.key}:${l.date}:${l.start}:${l.room}:${l.teachers.join(',')}:${l.cancelled}`;
    }
    case 'messages':
      return `m:${change.message.id}:${change.message.dateText}`;
    case 'assignments': {
      const a = change.assignment;
      if (change.kind === 'reminder') return `r:${change.hoursBefore}:${a.id}:${a.deadlineText}`;
      if (change.kind === 'returned') return `a:returned:${a.id}`;
      if (change.kind === 'processed') return `a:processed:${a.id}:${a.awaiting ?? ''}`;
      return `a:${change.kind}:${a.id}:${a.deadlineText}:${a.grade}`;
    }
    case 'grades':
      return `g:${change.grade.key}:${change.grade.grade}`;
    case 'homework':
      return `h:${change.lesson.date}:${change.lesson.key}`;
    case 'absence':
      return `f:${change.absence.key}`;
  }
}

/** The user-facing category a change belongs to (what the toggles control). */
export function changeCategory(change: Change): NotifyCategory {
  switch (change.type) {
    case 'schedule':
      if (change.kind === 'cancelled') return 'cancelled';
      if (change.kind === 'reinstated') return 'reinstated';
      return change.kind === 'room' ? 'room' : 'changed';
    case 'messages':
      return 'messages';
    case 'assignments':
      if (change.kind === 'reminder') return 'deadlines';
      if (change.kind === 'graded' || change.kind === 'returned' || change.kind === 'processed') return 'answered';
      return 'assignments';
    case 'grades':
      return 'grades';
    case 'homework':
      return 'homework';
    case 'absence':
      return 'absence';
  }
}
