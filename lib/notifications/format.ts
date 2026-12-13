// Changes → at most a handful of OS notifications, with bursts collapsed.

import {
  addDaysISO,
  changeCategory,
  HOUR_MS,
  localISODate,
  type AbsenceChange,
  type AssignmentChange,
  type Change,
  type HomeworkChange,
  type LessonChange,
} from './diff';
import type { ChangeRow, NotifyCategory, NotifyLocale, NotifyType } from './types';

export interface NotificationSpec {
  /** Unique per notification; also the key for the click → URL map. */
  id: string;
  type: NotifyType;
  category: NotifyCategory;
  title: string;
  message: string;
  /** Structured "before → after" lines for the notification center. */
  rows?: ChangeRow[];
  url: string;
  /** 2 = today/tomorrow schedule change or a 2 h reminder; 1 = normal; 0 = summary of later things. */
  priority: 0 | 1 | 2;
}

export interface LectioUrls {
  schedule: (weekParam?: string) => string;
  messages: string;
  message: (threadId: string) => string;
  assignments: string;
  grades: string;
  absence: string;
}

export function lectioUrls(origin: string, schoolId: string): LectioUrls {
  const base = `${origin}/lectio/${schoolId}`;
  return {
    schedule: (week) => (week ? `${base}/SkemaNy.aspx?week=${week}` : `${base}/SkemaNy.aspx`),
    messages: `${base}/beskeder2.aspx?mappeid=-70`,
    message: (id) => `${base}/beskeder2.aspx?type=visbesked&id=${encodeURIComponent(id)}`,
    assignments: `${base}/OpgaverElev.aspx`,
    grades: `${base}/grades/grade_report.aspx`,
    absence: `${base}/subnav/fravaerelev_fravaersaarsager.aspx`,
  };
}

const STRINGS = {
  da: {
    today: 'I dag',
    tomorrow: 'I morgen',
    cancelled: 'Aflyst',
    reinstated: 'Ikke længere aflyst',
    moved: 'Flyttet',
    room: 'Nyt lokale',
    teacher: 'Ny lærer',
    added: 'Ny lektion',
    lesson: 'Lektion',
    roomLabel: 'lokale',
    rowRoom: 'Lokale',
    rowTime: 'Tid',
    rowTeacher: 'Lærer',
    rowDeadline: 'Frist',
    rowAwaiting: 'Afventer',
    scheduleSummary: (n: number) => `${n} ændringer i dit skema`,
    soonSummary: (n: number) => `${n} ændringer i dag og i morgen`,
    newMessage: (sender: string) => (sender ? `Ny besked fra ${sender}` : 'Ny besked'),
    messageSummary: (n: number) => `${n} nye beskeder`,
    newAssignment: 'Ny opgave',
    deadlineChanged: 'Ny afleveringsfrist',
    graded: 'Opgave bedømt',
    returned: 'Svar fra læreren',
    processed: 'Venter ikke længere på læreren',
    deadline: 'Frist',
    at: 'kl.',
    dueIn: (hours: number) => (hours <= 1 ? 'Frist om under en time' : `Frist om ${hours} timer`),
    reminderSummary: (n: number) => `${n} frister inden for et døgn`,
    answeredSummary: (n: number) => `${n} svar på dine afleveringer`,
    assignmentSummary: (n: number) => `${n} opdateringer i dine opgaver`,
    newGrade: 'Ny karakter',
    gradeIn: (fag: string, column: string) => `Du har fået en karakter i ${fag}${column ? ` (${column})` : ''}`,
    gradeSummary: (n: number) => `${n} nye karakterer`,
    gradeSummaryBody: 'Åbn Karakterer for at se dem.',
    homeworkTitle: (n: number) => (n === 1 ? 'Lektie til i morgen' : `${n} lektier til i morgen`),
    newAbsence: 'Nyt fravær registreret',
    absenceSummary: (n: number) => `${n} nye fraværsregistreringer`,
    absenceMissing: 'Mangler årsag',
    burst: 'Der er sket meget i Lectio',
    burstBody: (n: number) => `${n} ændringer siden sidst. Åbn Lectio for at se dem.`,
    more: (n: number) => `+${n} mere`,
    none: '–',
  },
  en: {
    today: 'Today',
    tomorrow: 'Tomorrow',
    cancelled: 'Cancelled',
    reinstated: 'No longer cancelled',
    moved: 'Moved',
    room: 'Room changed',
    teacher: 'Teacher changed',
    added: 'New lesson',
    lesson: 'Lesson',
    roomLabel: 'room',
    rowRoom: 'Room',
    rowTime: 'Time',
    rowTeacher: 'Teacher',
    rowDeadline: 'Due',
    rowAwaiting: 'Waiting on',
    scheduleSummary: (n: number) => `${n} changes to your schedule`,
    soonSummary: (n: number) => `${n} changes today and tomorrow`,
    newMessage: (sender: string) => (sender ? `New message from ${sender}` : 'New message'),
    messageSummary: (n: number) => `${n} new messages`,
    newAssignment: 'New assignment',
    deadlineChanged: 'Deadline changed',
    graded: 'Assignment graded',
    returned: 'Reply from your teacher',
    processed: 'No longer waiting on your teacher',
    deadline: 'Due',
    at: 'at',
    dueIn: (hours: number) => (hours <= 1 ? 'Due in less than an hour' : `Due in ${hours} hours`),
    reminderSummary: (n: number) => `${n} deadlines within a day`,
    answeredSummary: (n: number) => `${n} replies to your hand-ins`,
    assignmentSummary: (n: number) => `${n} assignment updates`,
    newGrade: 'New grade',
    gradeIn: (fag: string, column: string) => `You received a grade in ${fag}${column ? ` (${column})` : ''}`,
    gradeSummary: (n: number) => `${n} new grades`,
    gradeSummaryBody: 'Open Grades to see them.',
    homeworkTitle: (n: number) => (n === 1 ? 'Homework for tomorrow' : `Homework for tomorrow (${n} lessons)`),
    newAbsence: 'New absence registered',
    absenceSummary: (n: number) => `${n} new absence registrations`,
    absenceMissing: 'Reason missing',
    burst: 'Lots happened in Lectio',
    burstBody: (n: number) => `${n} changes since last time. Open Lectio to see them.`,
    more: (n: number) => `+${n} more`,
    none: '–',
  },
} as const;

type Strings = (typeof STRINGS)[NotifyLocale];

/** More changes than this in one poll is almost certainly a Lectio/parser glitch. */
export const BURST_LIMIT = 15;
const MAX_INDIVIDUAL = { soon: 3, later: 1, messages: 2, assignments: 2, reminders: 2, answered: 2, grades: 1, absence: 2 } as const;

function lessonLabel(change: Pick<LessonChange, 'lesson'>, s: Strings): string {
  const l = change.lesson;
  return l.hold || l.title || s.lesson;
}

function parseISO(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dayLabel(iso: string, today: string, s: Strings, locale: NotifyLocale): string {
  if (iso === today) return s.today;
  if (iso === addDaysISO(today, 1)) return s.tomorrow;
  return parseISO(iso).toLocaleDateString(locale === 'da' ? 'da-DK' : 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
  });
}

/** "tirsdag 15/12" / "Tuesday 15/12" — the date students asked to see in the title. */
export function titleDate(iso: string, locale: NotifyLocale): string {
  const date = parseISO(iso);
  const weekday = date.toLocaleDateString(locale === 'da' ? 'da-DK' : 'en-GB', { weekday: 'long' });
  return `${weekday} ${date.getDate()}/${date.getMonth() + 1}`;
}

function describeLesson(change: LessonChange, today: string, s: Strings, locale: NotifyLocale): string {
  const l = change.lesson;
  const when = `${dayLabel(l.date, today, s, locale)}${l.start ? ` ${l.start}` : ''}`;
  switch (change.kind) {
    case 'moved': {
      const b = change.before!;
      const from = `${dayLabel(b.date, today, s, locale)}${b.start ? ` ${b.start}` : ''}`;
      return `${from} → ${when}`;
    }
    case 'room':
      return `${when}: ${s.roomLabel} ${change.before?.room || '?'} → ${l.room || '?'}`;
    case 'teacher':
      return `${when}: ${l.teachers.join(', ') || '?'}`;
    default:
      return `${when}${l.room && !l.cancelled ? ` · ${l.room}` : ''}`;
  }
}

function lessonRows(change: LessonChange, s: Strings, locale: NotifyLocale): ChangeRow[] {
  const b = change.before;
  const l = change.lesson;
  if (!b) return [];
  const time = (x: typeof l) => [x.start, x.end].filter(Boolean).join('–') || s.none;
  switch (change.kind) {
    case 'room':
      return [{ label: s.rowRoom, before: b.room || s.none, after: l.room || s.none }];
    case 'teacher':
      return [{ label: s.rowTeacher, before: b.teachers.join(', ') || s.none, after: l.teachers.join(', ') || s.none }];
    case 'moved': {
      if (b.date === l.date) return [{ label: s.rowTime, before: time(b), after: time(l) }];
      return [{
        label: s.rowTime,
        before: `${titleDate(b.date, locale)} ${b.start}`.trim(),
        after: `${titleDate(l.date, locale)} ${l.start}`.trim(),
      }];
    }
    default:
      return [];
  }
}

function summaryBody(lines: string[], s: Strings, max = 3): string {
  const shown = lines.slice(0, max);
  if (lines.length > max) shown.push(s.more(lines.length - max));
  return shown.join('\n');
}

function formatDeadline(at: number, s: Strings, locale: NotifyLocale): string {
  const date = new Date(at);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${titleDate(localISODate(date), locale)} ${s.at} ${hh}:${mm}`;
}

/** One category for a group; a mixed schedule summary counts as 'changed'. */
function groupCategory(changes: Change[], fallback: NotifyCategory): NotifyCategory {
  const categories = new Set(changes.map(changeCategory));
  return categories.size === 1 ? [...categories][0] : fallback;
}

export function buildNotifications(
  changes: Change[],
  opts: { now: Date; locale: NotifyLocale; urls: LectioUrls; weekParamFor: (iso: string) => string; idPrefix: string },
): NotificationSpec[] {
  const locale = opts.locale in STRINGS ? opts.locale : 'da';
  const s = STRINGS[locale];
  const { urls, idPrefix } = opts;
  const now = opts.now.getTime();
  const today = localISODate(opts.now);
  const tomorrow = addDaysISO(today, 1);
  const specs: NotificationSpec[] = [];
  let seq = 0;
  const id = (kind: string) => `${idPrefix}:${kind}:${seq++}`;

  if (changes.length === 0) return specs;
  // The homework digest is always one notification, so it never counts
  // towards a burst (a full school day can have many lessons with homework).
  const burstCount = changes.filter((c) => c.type !== 'homework').length;
  if (burstCount > BURST_LIMIT) {
    return [{
      type: 'schedule', category: 'changed', id: id('burst'), title: s.burst, message: s.burstBody(burstCount), url: urls.schedule(), priority: 1,
    }];
  }

  // ── Schedule: today/tomorrow individually, later ones summarised.
  const lessons = changes.filter((c): c is LessonChange => c.type === 'schedule');
  const isSoon = (c: LessonChange) => [c.lesson.date, c.before?.date].some((d) => d === today || d === tomorrow);
  const byTime = (a: LessonChange, b: LessonChange) => (a.lesson.date + a.lesson.start).localeCompare(b.lesson.date + b.lesson.start);
  const soon = lessons.filter(isSoon).sort(byTime);
  const later = lessons.filter((c) => !isSoon(c)).sort(byTime);
  const lessonLine = (c: LessonChange) => `${s[c.kind]}: ${lessonLabel(c, s)}`;
  const lessonTitle = (c: LessonChange) => `${lessonLine(c)} · ${titleDate(c.lesson.date, locale)}`;
  const lessonUrl = (c: LessonChange) => c.lesson.url || urls.schedule(opts.weekParamFor(c.lesson.date));
  const lessonSpec = (c: LessonChange, priority: 0 | 1 | 2): NotificationSpec => {
    const rows = lessonRows(c, s, locale);
    return {
      type: 'schedule',
      category: changeCategory(c),
      id: id('lesson'),
      title: lessonTitle(c),
      message: describeLesson(c, today, s, locale),
      ...(rows.length ? { rows } : {}),
      url: lessonUrl(c),
      priority,
    };
  };

  if (soon.length <= MAX_INDIVIDUAL.soon) {
    for (const c of soon) specs.push(lessonSpec(c, 2));
  } else {
    specs.push({
      type: 'schedule',
      category: groupCategory(soon, 'changed'),
      id: id('lessons-soon'),
      title: s.soonSummary(soon.length),
      message: summaryBody(soon.map((c) => `${lessonLine(c)} · ${describeLesson(c, today, s, locale)}`), s),
      url: urls.schedule(),
      priority: 2,
    });
  }
  if (later.length > 0 && later.length <= MAX_INDIVIDUAL.later) {
    specs.push(lessonSpec(later[0], 1));
  } else if (later.length > 0) {
    specs.push({
      type: 'schedule',
      category: groupCategory(later, 'changed'),
      id: id('lessons-later'),
      title: s.scheduleSummary(later.length),
      message: summaryBody(later.map((c) => `${lessonLine(c)} · ${describeLesson(c, today, s, locale)}`), s),
      url: urls.schedule(opts.weekParamFor(later[0].lesson.date)),
      priority: 0,
    });
  }

  // ── Homework for tomorrow: one digest, lessons in order.
  const homework = changes.filter((c): c is HomeworkChange => c.type === 'homework');
  if (homework.length > 0) {
    const lines = homework.map((c) => `${lessonLabel(c, s)}: ${(c.lesson.homework ?? []).join(' · ')}`);
    specs.push({
      type: 'schedule',
      category: 'homework',
      id: id('homework'),
      title: `${s.homeworkTitle(homework.length)} · ${titleDate(homework[0].lesson.date, locale)}`,
      message: summaryBody(lines, s, 4),
      url: urls.schedule(opts.weekParamFor(homework[0].lesson.date)),
      priority: 1,
    });
  }

  // ── Messages
  const messages = changes.filter((c) => c.type === 'messages');
  if (messages.length <= MAX_INDIVIDUAL.messages) {
    for (const c of messages) {
      specs.push({
        type: 'messages', category: 'messages', id: id('message'), title: s.newMessage(c.message.sender), message: c.message.subject, url: urls.message(c.message.id), priority: 1,
      });
    }
  } else {
    specs.push({
      type: 'messages',
      category: 'messages',
      id: id('messages'),
      title: s.messageSummary(messages.length),
      message: summaryBody(messages.map((c) => `${c.message.sender}: ${c.message.subject}`), s),
      url: urls.messages,
      priority: 1,
    });
  }

  const assignmentName = (c: AssignmentChange) => [c.assignment.hold, c.assignment.title].filter(Boolean).join(' · ');
  const allAssignments = changes.filter((c): c is AssignmentChange => c.type === 'assignments');

  // ── Assignments: new work and changed deadlines.
  const assignments = allAssignments.filter((c) => changeCategory(c) === 'assignments');
  const assignmentTitle = (c: AssignmentChange) => (c.kind === 'new' ? s.newAssignment : s.deadlineChanged);
  const assignmentBody = (c: AssignmentChange) =>
    `${assignmentName(c)}${c.assignment.deadlineText ? `\n${s.deadline}: ${c.assignment.deadlineText}` : ''}`;
  if (assignments.length <= MAX_INDIVIDUAL.assignments) {
    for (const c of assignments) {
      const rows = c.kind === 'deadline' && c.before
        ? [{ label: s.rowDeadline, before: c.before.deadlineText, after: c.assignment.deadlineText }]
        : [];
      specs.push({
        type: 'assignments',
        category: 'assignments',
        id: id('assignment'),
        title: assignmentTitle(c),
        message: assignmentBody(c),
        ...(rows.length ? { rows } : {}),
        url: c.assignment.url || urls.assignments,
        priority: 1,
      });
    }
  } else {
    specs.push({
      type: 'assignments',
      category: 'assignments',
      id: id('assignments'),
      title: s.assignmentSummary(assignments.length),
      message: summaryBody(assignments.map((c) => `${assignmentTitle(c)}: ${c.assignment.title}`), s),
      url: urls.assignments,
      priority: 1,
    });
  }

  // ── Deadline reminders (24 h and 2 h before).
  const reminders = allAssignments
    .filter((c) => c.kind === 'reminder')
    .sort((a, b) => (a.assignment.deadlineAt ?? 0) - (b.assignment.deadlineAt ?? 0));
  const reminderTitle = (c: AssignmentChange) =>
    s.dueIn(Math.max(1, Math.ceil(((c.assignment.deadlineAt ?? now) - now) / HOUR_MS)));
  const reminderBody = (c: AssignmentChange) =>
    `${assignmentName(c)}\n${s.deadline}: ${formatDeadline(c.assignment.deadlineAt ?? now, s, locale)}`;
  if (reminders.length <= MAX_INDIVIDUAL.reminders) {
    for (const c of reminders) {
      specs.push({
        type: 'assignments',
        category: 'deadlines',
        id: id('reminder'),
        title: reminderTitle(c),
        message: reminderBody(c),
        url: c.assignment.url || urls.assignments,
        priority: c.hoursBefore === 2 ? 2 : 1,
      });
    }
  } else {
    specs.push({
      type: 'assignments',
      category: 'deadlines',
      id: id('reminders'),
      title: s.reminderSummary(reminders.length),
      message: summaryBody(reminders.map((c) => `${assignmentName(c)} · ${formatDeadline(c.assignment.deadlineAt ?? now, s, locale)}`), s),
      url: urls.assignments,
      priority: reminders.some((c) => c.hoursBefore === 2) ? 2 : 1,
    });
  }

  // ── Answered hand-ins: graded, teacher note, no longer waiting on the teacher.
  //    Never the grade itself (shoulder-surfing in class).
  const answered = allAssignments.filter((c) => changeCategory(c) === 'answered');
  const answeredTitle = (c: AssignmentChange) => (c.kind === 'graded' ? s.graded : c.kind === 'returned' ? s.returned : s.processed);
  if (answered.length <= MAX_INDIVIDUAL.answered) {
    for (const c of answered) {
      const rows = c.kind === 'processed'
        ? [{ label: s.rowAwaiting, before: c.before?.awaiting || s.none, after: c.assignment.awaiting || s.none }]
        : [];
      specs.push({
        type: 'assignments',
        category: 'answered',
        id: id('answered'),
        title: answeredTitle(c),
        message: assignmentName(c),
        ...(rows.length ? { rows } : {}),
        url: c.assignment.url || urls.assignments,
        priority: 1,
      });
    }
  } else {
    specs.push({
      type: 'assignments',
      category: 'answered',
      id: id('answered-summary'),
      title: s.answeredSummary(answered.length),
      message: summaryBody(answered.map((c) => `${answeredTitle(c)}: ${c.assignment.title}`), s),
      url: urls.assignments,
      priority: 1,
    });
  }

  // ── Grades: never put the grade itself on screen (shoulder-surfing in class).
  const grades = changes.filter((c) => c.type === 'grades');
  if (grades.length <= MAX_INDIVIDUAL.grades) {
    for (const c of grades) {
      specs.push({
        type: 'grades', category: 'grades', id: id('grade'), title: s.newGrade, message: s.gradeIn(c.grade.fag || c.grade.hold, c.grade.column), url: urls.grades, priority: 1,
      });
    }
  } else {
    specs.push({ type: 'grades', category: 'grades', id: id('grades'), title: s.gradeSummary(grades.length), message: s.gradeSummaryBody, url: urls.grades, priority: 1 });
  }

  // ── New absence. The deep link goes to Fraværsårsager, where a missing
  //    reason can be filled in.
  const absences = changes
    .filter((c): c is AbsenceChange => c.type === 'absence')
    .sort((a, b) => a.absence.date.localeCompare(b.absence.date));
  const absenceLine = (c: AbsenceChange) => {
    const a = c.absence;
    const pct = `${String(Math.round(a.pct * 10) / 10).replace('.', locale === 'da' ? ',' : '.')}%`;
    return [a.hold, titleDate(a.date, locale), a.module, pct, a.missing ? s.absenceMissing : '']
      .filter(Boolean)
      .join(' · ');
  };
  if (absences.length <= MAX_INDIVIDUAL.absence) {
    for (const c of absences) {
      specs.push({ type: 'absence', category: 'absence', id: id('absence'), title: s.newAbsence, message: absenceLine(c), url: urls.absence, priority: 1 });
    }
  } else {
    specs.push({
      type: 'absence',
      category: 'absence',
      id: id('absences'),
      title: s.absenceSummary(absences.length),
      message: summaryBody(absences.map(absenceLine), s),
      url: urls.absence,
      priority: 1,
    });
  }

  return specs;
}
