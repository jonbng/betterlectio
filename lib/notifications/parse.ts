// HTML → normalised notification items, reusing the extension's own parsers.
//
// Today this runs in the Lectio content script, where the native DOMParser
// exists. A DOM-less runtime (tests, or a future MV3 service-worker trigger)
// injects a parser via `setHtmlParser` (e.g. linkedom) instead of bundling one
// into content.js.

import { parseThreadsFromDOM } from '@/lib/beskeder-parser';
import { parseBrickTimesOnDay } from '@/lib/brick-time';
import { parseOpgaveRowsFromDOM } from '@/lib/opgaver-parser';
import { parseFravaersaarsager, type FravaerRecord } from '@/lib/fravaer-parse';
import { parseKaraktererFromDOM } from '@/lib/karakterer-parser';
import { parseTooltip, type HomeworkItem } from '@/lib/schedule-tooltip';
import type { AbsenceItem, AssignmentItem, GradeItem, LessonItem, MessageItem } from './types';

type HtmlParser = (html: string) => Document;
let htmlParser: HtmlParser | null = null;

export function setHtmlParser(parser: HtmlParser | null): void {
  htmlParser = parser;
}

export function parseHtml(html: string): Document {
  if (htmlParser) return htmlParser(html);
  if (typeof DOMParser === 'undefined') throw new Error('No HTML parser available');
  return new DOMParser().parseFromString(html, 'text/html');
}

/**
 * Lectio's login / school-picker / UniLogin pages. Mirrors the server poller's
 * `isLectioLoginHtml` but without its broad `/unilogin/` text match.
 */
export { isLoginHtml } from '@/lib/lectio-fetch';

/** The logged-in student's elevid from `<meta name="msapplication-starturl">`. */
export function pageElevId(doc: Document): string | null {
  const content = doc.querySelector('meta[name="msapplication-starturl"]')?.getAttribute('content') || '';
  return content.match(/elevid=(\d+)/)?.[1] ?? null;
}

export type ExtractResult<T> = { ok: true; items: T } | { ok: false; reason: string };

function absolute(origin: string, href: string): string {
  if (!href) return '';
  try {
    return new URL(href, `${origin}/`).href;
  } catch {
    return '';
  }
}

/** Tooltip "Lektier:" items → short previews kept in the snapshot. */
export function homeworkPreview(items: readonly HomeworkItem[]): string[] {
  return items
    .map((item) => (item.label || item.description).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((text) => (text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text));
}

// ── Schedule ───────────────────────────────────────────────────────────

export interface ScheduleWeekResult {
  lessons: LessonItem[];
  /** The YYYY-MM-DD day columns present on the page. */
  days: string[];
}

export function extractScheduleWeek(doc: Document, origin: string): ExtractResult<ScheduleWeekResult> {
  const table = doc.querySelector('table.s2skema');
  if (!table) return { ok: false, reason: 'schedule_table_missing' };
  const dayCells = Array.from(table.querySelectorAll('td[data-date]'));
  // Same shape guard as the server poller: a real week has 5–7 day columns.
  if (dayCells.length < 5 || dayCells.length > 8) return { ok: false, reason: 'schedule_day_shape' };

  const days: string[] = [];
  const lessons = new Map<string, LessonItem>();
  for (const cell of dayCells) {
    const date = cell.getAttribute('data-date') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: 'schedule_date_invalid' };
    days.push(date);

    for (const brick of Array.from(cell.querySelectorAll('a.s2skemabrik.s2brik'))) {
      const key = (brick.getAttribute('data-brikid') || '').trim();
      // Only real lessons/events (ABS…). Private appointments are the user's own.
      if (!/^ABS\d+$/i.test(key)) continue;
      const classes = (brick.getAttribute('class') || '').split(/\s+/);
      const tip = parseTooltip(brick.getAttribute('data-tooltip') || '');
      // Same-day and multi-day ("d/M-yyyy HH:mm til d/M-yyyy HH:mm") forms,
      // clamped to this day column.
      const times = parseBrickTimesOnDay(`${tip.date} ${tip.time}`, date);
      const title = tip.title.replace(/^(Aflyst!|Ændret!)\s*/i, '').trim();
      const homework = homeworkPreview(tip.homework);
      lessons.set(key, {
        key,
        date,
        start: times ? times.startTime : '',
        end: times ? times.endTime : '',
        title,
        hold: tip.hold.join(', '),
        teachers: [...tip.teachers].sort(),
        room: tip.room.trim(),
        cancelled: classes.includes('s2cancelled'),
        url: absolute(origin, brick.getAttribute('href') || ''),
        ...(homework.length ? { homework } : {}),
      });
    }
  }
  if (lessons.size > 150) return { ok: false, reason: 'schedule_too_many' };
  return { ok: true, items: { lessons: Array.from(lessons.values()), days } };
}

// ── Messages (inbox LIST only — never open threads, that marks them read) ──

export function extractMessages(doc: Document): ExtractResult<MessageItem[]> {
  const hasList = !!doc.getElementById('s_m_Content_Content_threadGV_ctl00');
  const hasFolders = !!doc.getElementById('s_m_Content_Content_ListGridSelectionTree');
  if (!hasList && !hasFolders) return { ok: false, reason: 'messages_structure_missing' };
  const items = parseThreadsFromDOM(doc)
    .filter((thread) => !thread.isDeleted)
    .map((thread) => ({
      id: thread.threadId,
      subject: thread.subject,
      sender: thread.latestSender.fullName || thread.latestSender.name,
      dateText: thread.dateText,
      unread: thread.isUnread,
    }));
  return { ok: true, items };
}

// ── Assignments ────────────────────────────────────────────────────────

const DEADLINE_RE = /^\d{1,2}\/\d{1,2}-\d{4}\s+\d{2}:\d{2}$/;

/** Non-empty and not one of Lectio's dash placeholders. */
function isMeaningfulText(value: string): boolean {
  const text = value.trim();
  return text.length > 0 && !/^(?:-{1,2}|[–—])$/.test(text);
}

export function extractAssignments(doc: Document, origin: string): ExtractResult<AssignmentItem[]> {
  const hasGrid = !!doc.getElementById('s_m_Content_Content_ExerciseGV');
  const hasFilter = !!doc.getElementById('s_m_Content_Content_CurrentExerciseFilterCB');
  if (!hasGrid && !hasFilter) return { ok: false, reason: 'assignments_structure_missing' };
  const items = parseOpgaveRowsFromDOM(doc).map((row) => {
    const exerciseId = row.url.match(/exerciseid=(\d+)/i)?.[1];
    return {
      id: exerciseId ? `ex${exerciseId}` : `${row.hold}|${row.title}`,
      title: row.title,
      hold: row.hold,
      deadlineText: row.deadlineText,
      status: row.status,
      grade: row.grade,
      url: absolute(origin, row.url),
      // parseDeadline falls back to "now" for odd text; only trust the real format.
      ...(DEADLINE_RE.test(row.deadlineText) && !Number.isNaN(row.deadline.getTime())
        ? { deadlineAt: row.deadline.getTime() }
        : {}),
      awaiting: row.awaiting.trim(),
      hasTeacherNote: isMeaningfulText(row.studentNote),
    };
  });
  return { ok: true, items };
}

// ── Grades ─────────────────────────────────────────────────────────────

export function extractGrades(doc: Document): ExtractResult<GradeItem[]> {
  if (!doc.getElementById('s_m_Content_Content_karakterView_KarakterGV')
    && !doc.querySelector('[id^="s_m_Content_Content_karakterView"]')) {
    return { ok: false, reason: 'grades_structure_missing' };
  }
  const data = parseKaraktererFromDOM(doc);
  const labels = new Map(data.columns.map((column) => [column.key, column.label]));
  const items: GradeItem[] = [];
  for (const entry of data.grades) {
    for (const [columnKey, info] of Object.entries(entry.grades)) {
      const grade = info?.grade.trim() ?? '';
      if (!grade) continue;
      items.push({
        key: `${entry.hold}|${columnKey}`,
        hold: entry.hold,
        fag: entry.fag,
        column: labels.get(columnKey) ?? columnKey,
        grade,
      });
    }
  }
  return { ok: true, items };
}

// ── Absence (Fraværsårsager) ───────────────────────────────────────────

/** The fields of a parsed registration (or a cached chip entry) we need. */
export type AbsenceSource = Pick<FravaerRecord, 'absid' | 'dateISO' | 'hold' | 'module' | 'fravaerPct' | 'fravaerType'>
  & { missing?: boolean };

/**
 * Registrations → snapshot items: one per lesson (the missing-reason table
 * repeats rows), credited ("godskrevet") registrations dropped.
 */
export function absenceItemsFrom(sources: readonly AbsenceSource[]): AbsenceItem[] {
  const byKey = new Map<string, AbsenceItem>();
  for (const source of sources) {
    if (source.fravaerType === 'godskrevet' || !source.dateISO) continue;
    const key = source.absid || `${source.dateISO}|${source.module}|${source.hold}`;
    const existing = byKey.get(key);
    const item: AbsenceItem = {
      key,
      date: source.dateISO,
      hold: source.hold,
      module: source.module,
      pct: Number.isFinite(source.fravaerPct) ? source.fravaerPct : 0,
      missing: !!source.missing || !!existing?.missing,
    };
    if (!existing || item.pct > existing.pct) byKey.set(key, item);
    else if (item.missing) existing.missing = true;
  }
  return Array.from(byKey.values());
}

/**
 * `absence_unsupported`: a real page without the registrations table (the
 * school has no fravær module for this student). The engine backs off quietly.
 */
export function extractAbsence(doc: Document): ExtractResult<AbsenceItem[]> {
  if (!doc.getElementById('s_m_Content_Content_FatabAbsenceFravaerGV')) {
    return { ok: false, reason: 'absence_unsupported' };
  }
  const parsed = parseFravaersaarsager(doc);
  return {
    ok: true,
    items: absenceItemsFrom([
      ...parsed.missingReasons.map((record) => ({ ...record, missing: true })),
      ...parsed.records,
    ]),
  };
}
