// Maps the extension's parser output for each corpus page to the canonical
// model shared by all three platforms (see test-corpus/SCHEMA.md).
//
// Conventions: empty strings become null, dates/times are local wall-clock
// ISO strings ("2026-12-12", "2026-12-12T08:15"), HTML blobs are dropped,
// and list order is the page order.

import { parseHTML } from 'linkedom';
import { parseFravaerOverview, parseFravaersaarsager, type FravaerRecord } from '../../lib/fravaer-parse';
import { parseKaraktererFromDOM } from '../../lib/karakterer-parser';
import { baseLessonKey, parseScheduleWeek } from '../../lib/schedule-week-parse';
import { parseOpgaveRowsFromDOM } from '../../lib/opgaver-parser';
import { parseFoldersFromDOM, parseThreadsFromDOM, type BeskedFolder, type PersonRef } from '../../lib/beskeder-parser';
import { parseLektierFromDOM } from '../../components/LektierPage';
import { parseAktuelInfo, parseBeskeder, parseGenericIslands, parseLektier } from '../../components/ForsideDashboard';
import { parseForsideOpgaver } from '../../components/ForsideOpgaverCard';

export const PAGES = [
  'fravaer-overview',
  'fravaer-aarsager',
  'grades-report',
  'schedule-week',
  'opgaver-list',
  'lektier',
  'beskeder-list',
  'forside',
] as const;
export type Page = (typeof PAGES)[number];

const s = (value: string | null | undefined): string | null => {
  const t = (value ?? '').trim();
  return t ? t : null;
};

const pad = (n: number) => String(n).padStart(2, '0');

export function localIso(date: Date | null | undefined, withTime = true): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${d}T${pad(date.getHours())}:${pad(date.getMinutes())}` : d;
}

/** "d/M-yyyy HH:mm" → local ISO, or null. Mirrors what the parsers accept. */
function lectioDateTime(text: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{2}):(\d{2})$/.exec(text.trim());
  return m ? `${m[3]}-${pad(+m[2])}-${pad(+m[1])}T${m[4]}:${m[5]}` : null;
}

function doc(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

// ── fravær ──────────────────────────────────────────────────────────────

const metric = (pct: string, fraction: string) => ({ pct: s(pct), fraction: s(fraction) });

function metricGroups(e: Record<string, string>) {
  return {
    regular: {
      period: metric(e.almPeriodePct, e.almPeriodeModuler),
      assessed: metric(e.almOpgjortPct, e.almOpgjortModuler),
      year: metric(e.almAarPct, e.almAarModuler),
    },
    written: {
      period: metric(e.skrPeriodePct, e.skrPeriodeTid),
      assessed: metric(e.skrOpgjortPct, e.skrOpgjortTid),
      year: metric(e.skrAarPct, e.skrAarTid),
    },
  };
}

function fravaerOverview(html: string) {
  const data = parseFravaerOverview(doc(html));
  return {
    period: { start: s(data.period?.start), end: s(data.period?.end) },
    holds: (data.holds ?? []).map((h) => ({
      hold: h.hold,
      holdElementId: s(h.holdelementId),
      ...metricGroups(h as unknown as Record<string, string>),
    })),
    totals: data.totals ? metricGroups(data.totals as unknown as Record<string, string>) : null,
    warnings: (data.warnings ?? []).map((w) => ({
      date: s(w.dato),
      initials: s(w.initialer),
      type: s(w.type),
      note: s(w.note),
    })),
  };
}

function absenceRecord(r: FravaerRecord) {
  return {
    week: s(r.uge),
    dateText: s(r.date),
    date: s(r.dateISO),
    hold: s(r.hold),
    teacher: s(r.teacher),
    room: s(r.room),
    module: s(r.module),
    activityId: s(r.absid),
    activityUrl: s(r.activityUrl),
    pct: r.fravaerPct,
    kind: r.fravaerType,
    registered: s(r.registreret),
    remark: s(r.bemaerkning),
    reason: s(r.aarsag),
    reasonNote: s(r.note),
    editUrl: s(r.editUrl),
  };
}

function fravaerAarsager(html: string) {
  const data = parseFravaersaarsager(doc(html));
  return {
    missingReasons: data.missingReasons.map(absenceRecord),
    records: data.records.map(absenceRecord),
  };
}

// ── grades ──────────────────────────────────────────────────────────────

function gradesReport(html: string) {
  const data = parseKaraktererFromDOM(doc(html));
  return {
    columns: data.columns.map((c) => ({ key: c.key, label: c.label })),
    rows: data.grades.map((g) => ({
      hold: g.hold,
      subject: g.fag,
      grades: Object.fromEntries(
        data.columns.flatMap((c) => (g.grades[c.key] ? [[c.key, g.grades[c.key]!.grade]] : [])),
      ),
    })),
    notes: data.notes.map((n) => ({ hold: s(n.hold), type: s(n.type), grade: s(n.grade), dateInitials: s(n.dateInitials), note: s(n.note) })),
    remarks: data.remarks.map((r) => ({ date: s(r.dato), initials: s(r.initialer), type: s(r.type), note: s(r.elevnote) })),
    diplomaTypes: data.diplomaTypes.map((d) => ({ name: s(d.name), average: s(d.average), lines: d.lines })),
    protocolLines: data.protocolLines,
    alerts: data.alerts,
  };
}

// ── schedule ────────────────────────────────────────────────────────────

export function studentIdOf(html: string): string | null {
  return /elevid=(\d+)/i.exec(html)?.[1] ?? null;
}

async function scheduleWeek(html: string) {
  const d = doc(html);
  const studentId = studentIdOf(html);
  if (!studentId) throw new Error('schedule fixture has no elevid');
  const lessons = await parseScheduleWeek(d, studentId);
  const days = Array.from(d.querySelectorAll('table.s2skema td[data-date]'), (td) => td.getAttribute('data-date'));
  return {
    days,
    lessons: lessons
      .map((l) => ({
        // Week rows of a multi-day brick carry `<key>@<date>` after the first
        // day (unique keys for sync_student_week); the model keeps the brick key.
        key: baseLessonKey(l.lesson_key),
        date: l.lesson_date,
        start: s(l.start_time),
        end: s(l.end_time),
        allDay: !l.start_time,
        title: l.title,
        teacher: s(l.teacher),
        room: s(l.room),
        status: l.status,
        note: s(l.notes),
        homework: s(l.homework),
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? '')),
  };
}

// ── opgaver ─────────────────────────────────────────────────────────────

function opgaverList(html: string) {
  return parseOpgaveRowsFromDOM(doc(html)).map((r) => ({
    title: r.title,
    url: s(r.url),
    exerciseId: /exerciseid=(\d+)/i.exec(r.url)?.[1] ?? null,
    hold: s(r.hold),
    deadline: lectioDateTime(r.deadlineText),
    deadlineText: s(r.deadlineText),
    studentTime: s(r.studentTime),
    status: r.status,
    statusText: s(r.statusText),
    absence: s(r.absence),
    awaiting: s(r.awaiting),
    note: s(r.note),
    grade: s(r.grade),
    gradeNote: s(r.gradeExtra),
    studentNote: s(r.studentNote),
  }));
}

// ── lektier ─────────────────────────────────────────────────────────────

function lektier(html: string) {
  return parseLektierFromDOM(doc(html)).map((e) => ({
    id: e.entryId,
    dateText: s(e.dateText),
    date: localIso(e.date, false),
    activityUrl: s(e.activityUrl),
    hold: s(e.hold),
    teacherName: s(e.teacherName),
    teacherInitials: s(e.teacherAbbrev),
    room: s(e.room),
    timeRange: s(e.timeRange),
    module: s(e.module),
    activityTitle: s(e.activityTitle),
    items: e.homeworkItems.map((i) => ({ text: i.text, fileUrl: i.fileUrl, activityUrl: i.activityUrl, note: i.note })),
    note: e.note,
  }));
}

// ── beskeder ────────────────────────────────────────────────────────────

const person = (p: PersonRef) => ({ name: s(p.name), fullName: s(p.fullName), type: p.type, id: p.contextCardId ?? null });

function folder(f: BeskedFolder): unknown {
  return { id: f.id, name: f.name, selected: f.isSelected, expandable: f.isExpandable, children: f.children.map(folder) };
}

function beskederList(html: string) {
  const d = doc(html);
  return {
    folders: parseFoldersFromDOM(d).map(folder),
    threads: parseThreadsFromDOM(d).map((t) => ({
      id: t.threadId,
      subject: t.subject,
      hasAttachment: t.hasAttachment,
      flagged: t.isFlagged,
      read: t.isRead,
      unread: t.isUnread,
      deleted: t.isDeleted,
      latestSender: person(t.latestSender),
      firstSender: person(t.firstSender),
      recipients: person(t.recipients),
      dateText: s(t.dateText),
      date: localIso(t.date),
      rowKey: s(t.ctlIndex),
    })),
  };
}

// ── forside ─────────────────────────────────────────────────────────────

function forside(html: string) {
  const d = doc(html);
  const island = (id: string) => d.getElementById(id);
  const aktuel = island('s_m_Content_Content_AktuelInformationIsland_pa');
  const lekt = island('s_m_Content_Content_LektierIsland_pa');
  const opg = island('s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa');
  const besk = island('s_m_Content_Content_kommIsland_pa');
  const beskeder = besk ? parseBeskeder(besk) : { entries: [], unreadCount: 0 };
  const textOf = (htmlFragment: string) => s(doc(`<div>${htmlFragment}</div>`).querySelector('div')?.textContent?.replace(/\s+/g, ' '));
  return {
    aktuelInfo: (aktuel ? parseAktuelInfo(aktuel) : []).map((a) => ({ priority: a.priority, text: s(a.text.replace(/\s+/g, ' ')) })),
    lektier: (lekt ? parseLektier(lekt) : []).map((l) => ({
      holdCode: s(l.holdCode),
      description: s(l.description),
      fullDescription: s(l.fullDescription),
      activityUrl: s(l.activityUrl),
      dateText: s(l.date),
      date: localIso(l.dateRaw),
    })),
    opgaver: (opg ? parseForsideOpgaver(opg) : []).map((o) => ({
      title: o.title,
      holdCode: s(o.holdCode),
      url: s(o.url),
      deadline: localIso(o.deadline),
      deadlineText: s(o.deadlineText),
    })),
    beskeder: {
      unreadCount: beskeder.unreadCount,
      entries: beskeder.entries.map((b) => ({
        subject: s(b.subject),
        subjectFull: s(b.subjectFull),
        url: s(b.url),
        sender: s(b.senderShort),
        senderFull: s(b.senderFull),
        senderType: b.senderType,
        senderId: b.contextCardId,
        timeText: s(b.time),
        time: localIso(b.timeRaw),
      })),
    },
    otherIslands: parseGenericIslands(d, [
      's_m_Content_Content_AktuelInformationIsland_pa',
      's_m_Content_Content_LektierIsland_pa',
      's_m_Content_Content_ElevOpgaveAfleveringerIsland_pa',
      's_m_Content_Content_kommIsland_pa',
      's_m_Content_Content_skemaIsland_pa',
      's_m_Content_Content_holdgruppeIsland_pa',
    ]).map((g) => ({
      id: g.id,
      title: g.title,
      href: g.href ?? null,
      infoText: g.infoText ?? null,
      rows: g.rows.map((r) => ({ priority: r.priority, text: textOf(r.html), time: r.time ?? null, timeTitle: r.timeTitle ?? null, attention: r.attention })),
    })),
  };
}

// ── entry point ─────────────────────────────────────────────────────────

export async function canonicalize(page: Page, html: string): Promise<unknown> {
  switch (page) {
    case 'fravaer-overview':
      return fravaerOverview(html);
    case 'fravaer-aarsager':
      return fravaerAarsager(html);
    case 'grades-report':
      return gradesReport(html);
    case 'schedule-week':
      return scheduleWeek(html);
    case 'opgaver-list':
      return opgaverList(html);
    case 'lektier':
      return lektier(html);
    case 'beskeder-list':
      return beskederList(html);
    case 'forside':
      return forside(html);
  }
}

/**
 * Run `fn` with `new Date()` / `Date.now()` pinned to `isoLocal` (local wall
 * clock). Some parsers resolve year-less or relative dates against "now";
 * pinning it to the capture time makes goldens deterministic.
 */
export async function atFixedNow<T>(isoLocal: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!isoLocal) return fn();
  const RealDate = Date;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(isoLocal);
  if (!m) return fn();
  const fixed = new RealDate(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 12), +(m[5] ?? 0)).getTime();
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(fixed);
      else super(...(args as []));
    }
    static now() {
      return fixed;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

export interface CorpusEntry {
  page: Page;
  /** Path relative to the corpus root, e.g. fixtures/grades-report/24.092-real.html */
  fixture: string;
  golden: string;
  lectioVersion: string;
  variant: string;
  kind: 'real' | 'synthetic';
  /** Local capture time; parsers that resolve relative dates use it as "now". */
  capturedAt: string | null;
  description?: string;
}

export async function canonicalizeEntry(entry: CorpusEntry, html: string): Promise<unknown> {
  return atFixedNow(entry.capturedAt, () => canonicalize(entry.page, html));
}
