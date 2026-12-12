// Changes → at most a handful of OS notifications, with bursts collapsed.

import { addDaysISO, localISODate, type Change, type LessonChange } from './diff';
import type { NotifyLocale, NotifyType } from './types';

export interface NotificationSpec {
  /** Unique per notification; also the key for the click → URL map. */
  id: string;
  type: NotifyType;
  title: string;
  message: string;
  url: string;
  /** 2 = today/tomorrow schedule change; 1 = normal; 0 = summary of later things. */
  priority: 0 | 1 | 2;
}

export interface LectioUrls {
  schedule: (weekParam?: string) => string;
  messages: string;
  message: (threadId: string) => string;
  assignments: string;
  grades: string;
}

export function lectioUrls(origin: string, schoolId: string): LectioUrls {
  const base = `${origin}/lectio/${schoolId}`;
  return {
    schedule: (week) => (week ? `${base}/SkemaNy.aspx?week=${week}` : `${base}/SkemaNy.aspx`),
    messages: `${base}/beskeder2.aspx?mappeid=-70`,
    message: (id) => `${base}/beskeder2.aspx?type=visbesked&id=${encodeURIComponent(id)}`,
    assignments: `${base}/OpgaverElev.aspx`,
    grades: `${base}/grades/grade_report.aspx`,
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
    scheduleSummary: (n: number) => `${n} ændringer i dit skema`,
    soonSummary: (n: number) => `${n} ændringer i dag og i morgen`,
    newMessage: (sender: string) => (sender ? `Ny besked fra ${sender}` : 'Ny besked'),
    messageSummary: (n: number) => `${n} nye beskeder`,
    newAssignment: 'Ny opgave',
    deadlineChanged: 'Ny afleveringsfrist',
    graded: 'Opgave bedømt',
    deadline: 'Frist',
    assignmentSummary: (n: number) => `${n} opdateringer i dine opgaver`,
    newGrade: 'Ny karakter',
    gradeIn: (fag: string, column: string) => `Du har fået en karakter i ${fag}${column ? ` (${column})` : ''}`,
    gradeSummary: (n: number) => `${n} nye karakterer`,
    gradeSummaryBody: 'Åbn Karakterer for at se dem.',
    burst: 'Der er sket meget i Lectio',
    burstBody: (n: number) => `${n} ændringer siden sidst. Åbn Lectio for at se dem.`,
    more: (n: number) => `+${n} mere`,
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
    scheduleSummary: (n: number) => `${n} changes to your schedule`,
    soonSummary: (n: number) => `${n} changes today and tomorrow`,
    newMessage: (sender: string) => (sender ? `New message from ${sender}` : 'New message'),
    messageSummary: (n: number) => `${n} new messages`,
    newAssignment: 'New assignment',
    deadlineChanged: 'Deadline changed',
    graded: 'Assignment graded',
    deadline: 'Due',
    assignmentSummary: (n: number) => `${n} assignment updates`,
    newGrade: 'New grade',
    gradeIn: (fag: string, column: string) => `You received a grade in ${fag}${column ? ` (${column})` : ''}`,
    gradeSummary: (n: number) => `${n} new grades`,
    gradeSummaryBody: 'Open Grades to see them.',
    burst: 'Lots happened in Lectio',
    burstBody: (n: number) => `${n} changes since last time. Open Lectio to see them.`,
    more: (n: number) => `+${n} more`,
  },
} as const;

type Strings = (typeof STRINGS)[NotifyLocale];

/** More changes than this in one poll is almost certainly a Lectio/parser glitch. */
export const BURST_LIMIT = 15;
const MAX_INDIVIDUAL = { soon: 3, later: 1, messages: 2, assignments: 2, grades: 1 } as const;

function lessonLabel(change: LessonChange, s: Strings): string {
  const l = change.lesson;
  return l.hold || l.title || s.lesson;
}

function dayLabel(iso: string, today: string, s: Strings, locale: NotifyLocale): string {
  if (iso === today) return s.today;
  if (iso === addDaysISO(today, 1)) return s.tomorrow;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale === 'da' ? 'da-DK' : 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
  });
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

function summaryBody(lines: string[], s: Strings, max = 3): string {
  const shown = lines.slice(0, max);
  if (lines.length > max) shown.push(s.more(lines.length - max));
  return shown.join('\n');
}

export function buildNotifications(
  changes: Change[],
  opts: { now: Date; locale: NotifyLocale; urls: LectioUrls; weekParamFor: (iso: string) => string; idPrefix: string },
): NotificationSpec[] {
  const s = STRINGS[opts.locale] ?? STRINGS.da;
  const { urls, idPrefix } = opts;
  const today = localISODate(opts.now);
  const tomorrow = addDaysISO(today, 1);
  const specs: NotificationSpec[] = [];
  let seq = 0;
  const id = (kind: string) => `${idPrefix}:${kind}:${seq++}`;

  if (changes.length === 0) return specs;
  if (changes.length > BURST_LIMIT) {
    return [{ type: 'schedule', id: id('burst'), title: s.burst, message: s.burstBody(changes.length), url: urls.schedule(), priority: 1 }];
  }

  // ── Schedule: today/tomorrow individually, later ones summarised.
  const lessons = changes.filter((c): c is LessonChange => c.type === 'schedule');
  const isSoon = (c: LessonChange) => [c.lesson.date, c.before?.date].some((d) => d === today || d === tomorrow);
  const soon = lessons.filter(isSoon).sort((a, b) => (a.lesson.date + a.lesson.start).localeCompare(b.lesson.date + b.lesson.start));
  const later = lessons.filter((c) => !isSoon(c)).sort((a, b) => (a.lesson.date + a.lesson.start).localeCompare(b.lesson.date + b.lesson.start));
  const lessonTitle = (c: LessonChange) => `${s[c.kind]}: ${lessonLabel(c, s)}`;
  const lessonUrl = (c: LessonChange) => c.lesson.url || urls.schedule(opts.weekParamFor(c.lesson.date));

  if (soon.length <= MAX_INDIVIDUAL.soon) {
    for (const c of soon) {
      specs.push({ type: 'schedule', id: id('lesson'), title: lessonTitle(c), message: describeLesson(c, today, s, opts.locale), url: lessonUrl(c), priority: 2 });
    }
  } else {
    specs.push({
      type: 'schedule',
      id: id('lessons-soon'),
      title: s.soonSummary(soon.length),
      message: summaryBody(soon.map((c) => `${lessonTitle(c)} · ${describeLesson(c, today, s, opts.locale)}`), s),
      url: urls.schedule(),
      priority: 2,
    });
  }
  if (later.length > 0 && later.length <= MAX_INDIVIDUAL.later) {
    const c = later[0];
    specs.push({ type: 'schedule', id: id('lesson'), title: lessonTitle(c), message: describeLesson(c, today, s, opts.locale), url: lessonUrl(c), priority: 1 });
  } else if (later.length > 0) {
    specs.push({
      type: 'schedule',
      id: id('lessons-later'),
      title: s.scheduleSummary(later.length),
      message: summaryBody(later.map((c) => `${lessonTitle(c)} · ${describeLesson(c, today, s, opts.locale)}`), s),
      url: urls.schedule(opts.weekParamFor(later[0].lesson.date)),
      priority: 0,
    });
  }

  // ── Messages
  const messages = changes.filter((c) => c.type === 'messages');
  if (messages.length <= MAX_INDIVIDUAL.messages) {
    for (const c of messages) {
      specs.push({ type: 'messages', id: id('message'), title: s.newMessage(c.message.sender), message: c.message.subject, url: urls.message(c.message.id), priority: 1 });
    }
  } else {
    specs.push({
      type: 'messages',
      id: id('messages'),
      title: s.messageSummary(messages.length),
      message: summaryBody(messages.map((c) => `${c.message.sender}: ${c.message.subject}`), s),
      url: urls.messages,
      priority: 1,
    });
  }

  // ── Assignments
  const assignments = changes.filter((c) => c.type === 'assignments');
  const assignmentTitle = (c: (typeof assignments)[number]) =>
    c.kind === 'new' ? s.newAssignment : c.kind === 'deadline' ? s.deadlineChanged : s.graded;
  const assignmentBody = (c: (typeof assignments)[number]) => {
    const a = c.assignment;
    const name = [a.hold, a.title].filter(Boolean).join(' · ');
    return c.kind === 'graded' ? name : `${name}${a.deadlineText ? `\n${s.deadline}: ${a.deadlineText}` : ''}`;
  };
  if (assignments.length <= MAX_INDIVIDUAL.assignments) {
    for (const c of assignments) {
      specs.push({ type: 'assignments', id: id('assignment'), title: assignmentTitle(c), message: assignmentBody(c), url: c.assignment.url || urls.assignments, priority: 1 });
    }
  } else {
    specs.push({
      type: 'assignments',
      id: id('assignments'),
      title: s.assignmentSummary(assignments.length),
      message: summaryBody(assignments.map((c) => `${assignmentTitle(c)}: ${c.assignment.title}`), s),
      url: urls.assignments,
      priority: 1,
    });
  }

  // ── Grades: never put the grade itself on screen (shoulder-surfing in class).
  const grades = changes.filter((c) => c.type === 'grades');
  if (grades.length <= MAX_INDIVIDUAL.grades) {
    for (const c of grades) {
      specs.push({ type: 'grades', id: id('grade'), title: s.newGrade, message: s.gradeIn(c.grade.fag || c.grade.hold, c.grade.column), url: urls.grades, priority: 1 });
    }
  } else {
    specs.push({ type: 'grades', id: id('grades'), title: s.gradeSummary(grades.length), message: s.gradeSummaryBody, url: urls.grades, priority: 1 });
  }

  return specs;
}
