// "Brug for dig" on the forside: one ranked list of what needs the student
// now — missing absence causes, overdue and upcoming deadlines, and homework
// for the next school day that is not ticked yet.
//
// Pure data shaping (the DOM helper only reads a node it is given). The card
// feeds it data the extension already has: Lectio's own forside islands, the
// fravær cache, the opgaver deadline cache and the synced homework done-state.
// Nothing here talks to Lectio.
//
// Ranking: group (Mangler årsag → Overskredet → I dag → I morgen → Denne uge
// → Næste uge → Senere),
// then the due time (oldest/soonest first), then absence → assignment →
// homework, then the title. The same vocabulary is used on iOS and Android.

import { getExerciseIdFromUrl } from '@/lib/opgaver-ignored';
import { calendarDaysBetween, isOnDay } from '@/lib/tonight/dates';
import { assignmentKey } from '@/lib/tonight/model';

export const BRUG_FOR_DIG_GROUPS = ['missingReason', 'overdue', 'today', 'tomorrow', 'thisWeek', 'nextWeek', 'later'] as const;
export type BrugForDigGroup = (typeof BRUG_FOR_DIG_GROUPS)[number];

/** Rows shown before "Vis alle (n)". */
export const BRUG_FOR_DIG_VISIBLE_ROWS = 5;
/** Deadlines further out than this many calendar days are not "needs you" yet. */
export const DEADLINE_LOOKAHEAD_DAYS = 7;
/** Overdue work older than this is dropped (same rule as the Opgaver page's "Mangler"). */
export const OVERDUE_MAX_AGE_DAYS = 60;
/** …and for assignments worth 0 elevtimer. */
export const OVERDUE_MAX_AGE_ZERO_TIME_DAYS = 7;
/** From this many lessons without a reason, they collapse into one row. */
export const ABSENCE_SUMMARY_THRESHOLD = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
const KIND_ORDER = { absence: 0, assignment: 1, homework: 2 } as const;

// ── Items ─────────────────────────────────────────────────────────────

interface ItemBase {
  key: string;
  group: BrugForDigGroup;
  /** Due time used for ranking (lesson, deadline); null sorts last in its group. */
  at: Date | null;
  hold: string;
}

/** One lesson without a reason (opens the reason sheet). */
export interface AbsenceLessonItem extends ItemBase {
  kind: 'absence';
  variant: 'lesson';
  lesson: AbsenceLesson;
  href: string;
}

/** Several lessons without a reason, or Lectio only told us "some". */
export interface AbsenceSummaryItem extends ItemBase {
  kind: 'absence';
  variant: 'summary' | 'generic';
  /** Number of lessons (0 when unknown, i.e. generic). */
  count: number;
  /** Lectio's own wording for the generic row, when we have it. */
  text: string;
  href: string;
}

export interface AssignmentItem extends ItemBase {
  kind: 'assignment';
  title: string;
  url: string;
  deadlineText: string;
  /** Lectio marks it "Mangler" (not just past the deadline). */
  missing: boolean;
}

export interface HomeworkItem extends ItemBase {
  kind: 'homework';
  title: string;
  activityUrl: string;
}

export type BrugForDigItem = AbsenceLessonItem | AbsenceSummaryItem | AssignmentItem | HomeworkItem;

export function groupIndex(group: BrugForDigGroup): number {
  return BRUG_FOR_DIG_GROUPS.indexOf(group);
}

function itemTitle(item: BrugForDigItem): string {
  if (item.kind === 'assignment' || item.kind === 'homework') return item.title;
  return '';
}

/** Stable ranking (pure; does not mutate). */
export function rankBrugForDig(items: readonly BrugForDigItem[]): BrugForDigItem[] {
  return [...items].sort((a, b) => {
    const g = groupIndex(a.group) - groupIndex(b.group);
    if (g !== 0) return g;
    const at = (a.at?.getTime() ?? Number.POSITIVE_INFINITY) - (b.at?.getTime() ?? Number.POSITIVE_INFINITY);
    if (at !== 0 && !Number.isNaN(at)) return at;
    const kind = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (kind !== 0) return kind;
    return itemTitle(a).localeCompare(itemTitle(b), 'da');
  });
}

// ── Missing absence causes ────────────────────────────────────────────

export interface AbsenceLesson {
  /** Stable id (registration id or absid). */
  key: string;
  /** yyyy-mm-dd, '' when unknown. */
  dateISO: string;
  /** HH:MM, '' when unknown. */
  start: string;
  hold: string;
  module: string;
  editUrl: string;
}

/**
 * What Lectio's forside says about missing absence causes:
 * - `missing`: a "Lektioner mangler fraværsårsag" row is on the page;
 * - `clear`: the Registreringer island is there without such a row;
 * - `absent`: this page has no Registreringer island at all.
 */
export type AbsenceIslandState =
  | { kind: 'missing'; text: string; href: string }
  | { kind: 'clear' }
  | { kind: 'absent' };

export interface AbsenceSource {
  island: AbsenceIslandState;
  /** The cached Fraværsårsager parse (missing rows only), if any. */
  cached: { fetchedAt: number; missing: AbsenceLesson[] } | null;
  /** When this forside was loaded (ms): a cache written later is newer than the island. */
  pageLoadedAt: number;
  /** Fraværsårsager page, used when Lectio's row has no link. */
  fallbackHref: string;
}

const REGISTRERINGER_ISLAND_ID = 's_m_Content_Content_RegistreringerIsland_pa';
const MISSING_CAUSE_TEXT = /mangler\s+fraværsårsag/i;

function isAbsenceCauseLink(anchor: Element): boolean {
  return (anchor.getAttribute('href') || '').toLowerCase().includes('fravaerelev_fravaersaarsager');
}

/**
 * Read Lectio's own "mangler fraværsårsag" signal from the forside islands
 * (the native islands stay in the DOM, hidden, after the redesign).
 */
export function readAbsenceIsland(root: ParentNode): AbsenceIslandState {
  const island = root.querySelector(`#${REGISTRERINGER_ISLAND_ID}`);
  const scopes: ParentNode[] = island ? [island] : Array.from(root.querySelectorAll('.islandContent'));
  for (const scope of scopes) {
    for (const anchor of Array.from(scope.querySelectorAll('a[href]'))) {
      const text = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
      if (!isAbsenceCauseLink(anchor) || !MISSING_CAUSE_TEXT.test(text)) continue;
      return { kind: 'missing', text, href: anchor.getAttribute('href') || '' };
    }
  }
  return island ? { kind: 'clear' } : { kind: 'absent' };
}

/** Which lessons still miss a reason, or 'generic' when Lectio says "some" and we know no details. */
export function resolveMissingAbsence(source: AbsenceSource): AbsenceLesson[] | 'generic' {
  const { island, cached, pageLoadedAt } = source;
  // A Fravær visit / saved reason after this page loaded is the freshest truth.
  if (cached && cached.fetchedAt >= pageLoadedAt) return cached.missing;
  if (island.kind === 'clear') return [];
  if (island.kind === 'missing') return cached && cached.missing.length > 0 ? cached.missing : 'generic';
  return cached ? cached.missing : [];
}

/** The slim shape of a cached Fraværsårsager row (lib/schedule-absence.ts). */
export interface CachedAbsenceRow {
  absid: string;
  editUrl: string;
  dateISO: string;
  start: string;
  hold: string;
  module: string;
  missing: boolean;
}

/** Missing-reason lessons from the cached Fraværsårsager parse. */
export function absenceLessonsFromCache(rows: readonly CachedAbsenceRow[]): AbsenceLesson[] {
  return rows
    .filter((row) => row.missing)
    .map((row) => ({
      key: row.editUrl || row.absid || `${row.dateISO}|${row.start}|${row.hold}`,
      dateISO: row.dateISO || '',
      start: row.start || '',
      hold: row.hold || '',
      module: row.module || '',
      editUrl: row.editUrl || '',
    }));
}

export function lessonAt(lesson: AbsenceLesson): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lesson.dateISO);
  if (!d) return null;
  const t = /^(\d{1,2}):(\d{2})$/.exec(lesson.start);
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), t ? Number(t[1]) : 0, t ? Number(t[2]) : 0);
}

function uniqueHolds(lessons: readonly AbsenceLesson[]): string {
  return Array.from(new Set(lessons.map((l) => l.hold.trim()).filter(Boolean))).join(', ');
}

export function buildAbsenceItems(source: AbsenceSource): BrugForDigItem[] {
  const resolved = resolveMissingAbsence(source);
  const href = (source.island.kind === 'missing' && source.island.href) || source.fallbackHref;
  if (resolved === 'generic') {
    const text = source.island.kind === 'missing' ? source.island.text : '';
    return [{ kind: 'absence', variant: 'generic', key: 'absence:generic', group: 'missingReason', at: null, hold: '', count: 0, text, href }];
  }
  const seen = new Set<string>();
  const lessons = resolved.filter((lesson) => {
    const key = lesson.key || `${lesson.dateISO}|${lesson.start}|${lesson.hold}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (lessons.length === 0) return [];
  if (lessons.length >= ABSENCE_SUMMARY_THRESHOLD) {
    const times = lessons.map(lessonAt).filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime());
    return [{
      kind: 'absence',
      variant: 'summary',
      key: 'absence:summary',
      group: 'missingReason',
      at: times[0] ?? null,
      hold: uniqueHolds(lessons),
      count: lessons.length,
      text: '',
      href: source.fallbackHref,
    }];
  }
  return lessons.map((lesson) => ({
    kind: 'absence' as const,
    variant: 'lesson' as const,
    key: `absence:${lesson.key || `${lesson.dateISO}|${lesson.start}|${lesson.hold}`}`,
    group: 'missingReason' as const,
    at: lessonAt(lesson),
    hold: lesson.hold,
    lesson,
    href: source.fallbackHref,
  }));
}

// ── Deadlines ─────────────────────────────────────────────────────────

export interface DeadlineCandidate {
  title: string;
  url: string;
  hold: string;
  deadline: Date;
  deadlineText: string;
  status?: 'venter' | 'mangler' | 'afleveret';
  /** Elevtimer as Lectio shows it ("2,5"); unknown when absent. */
  studentTime?: string;
}

export interface DeadlineContext {
  now: Date;
  /** Exercise ids Lectio lists as handed in (from the forside opgaver scan). */
  submittedIds?: ReadonlySet<string>;
  /** Exercise ids the student chose to ignore as "mangler". */
  ignoredIds?: ReadonlySet<string>;
}

function parseStudentHours(raw: string | undefined): number | null {
  if (raw == null || !raw.trim()) return null;
  const parsed = Number.parseFloat(raw.trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Calendar days from `now` to the coming Sunday (0 on a Sunday): Danish weeks run Monday–Sunday. */
function daysLeftInWeek(now: Date): number {
  return (7 - now.getDay()) % 7;
}

/**
 * Group for something due on a later calendar day than `now` (or today):
 * I dag, I morgen, then "Denne uge" only up to and including the coming
 * Sunday, "Næste uge" for the Monday–Sunday after that, "Senere" beyond.
 * From Friday evening, Monday is next week, not "Denne uge".
 */
export function upcomingGroup(at: Date, now: Date): BrugForDigGroup {
  const days = calendarDaysBetween(now, at);
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  const weekLeft = daysLeftInWeek(now);
  if (days <= weekLeft) return 'thisWeek';
  if (days <= weekLeft + 7) return 'nextWeek';
  return 'later';
}

/** Groups whose rows name the date ("Fre 25/12"), not just the weekday. */
export function showsDate(group: BrugForDigGroup): boolean {
  return group === 'nextWeek' || group === 'later';
}

export function deadlineGroup(deadline: Date, now: Date): BrugForDigGroup | null {
  if (deadline.getTime() <= now.getTime()) return 'overdue';
  if (calendarDaysBetween(now, deadline) > DEADLINE_LOOKAHEAD_DAYS) return null;
  return upcomingGroup(deadline, now);
}

/**
 * Open assignments merged over several sources (forside island, scan, cache):
 * the first source wins for the row's data, a "handed in" anywhere removes
 * it, a "mangler" anywhere marks it missing.
 */
export function buildDeadlineItems(sources: readonly (readonly DeadlineCandidate[])[], ctx: DeadlineContext): BrugForDigItem[] {
  const { now } = ctx;
  const byKey = new Map<string, { row: DeadlineCandidate; missing: boolean; hours: number | null }>();
  const submitted = new Set<string>();
  for (const list of sources) {
    for (const row of list) {
      const key = assignmentKey(row.url, row.title, row.hold);
      const exerciseId = getExerciseIdFromUrl(row.url);
      if (row.status === 'afleveret' || (exerciseId && ctx.submittedIds?.has(exerciseId))) {
        submitted.add(key);
        continue;
      }
      const hours = parseStudentHours(row.studentTime);
      const existing = byKey.get(key);
      if (existing) {
        if (row.status === 'mangler') existing.missing = true;
        if (existing.hours === null) existing.hours = hours;
        continue;
      }
      if (!(row.deadline instanceof Date) || Number.isNaN(row.deadline.getTime())) continue;
      byKey.set(key, { row, missing: row.status === 'mangler', hours });
    }
  }

  const items: BrugForDigItem[] = [];
  for (const [key, { row, missing, hours }] of byKey) {
    if (submitted.has(key)) continue;
    const group = deadlineGroup(row.deadline, now);
    if (!group) continue;
    if (group === 'overdue') {
      const exerciseId = getExerciseIdFromUrl(row.url);
      if (exerciseId && ctx.ignoredIds?.has(exerciseId)) continue;
      const maxAgeDays = hours !== null && hours <= 0 ? OVERDUE_MAX_AGE_ZERO_TIME_DAYS : OVERDUE_MAX_AGE_DAYS;
      if (now.getTime() - row.deadline.getTime() > maxAgeDays * DAY_MS) continue;
    }
    items.push({
      kind: 'assignment',
      key,
      group,
      at: row.deadline,
      hold: row.hold,
      title: row.title,
      url: row.url,
      deadlineText: row.deadlineText,
      missing: missing || group === 'overdue',
    });
  }
  return items;
}

// ── Homework for the next school day ──────────────────────────────────

export interface HomeworkCandidate {
  key: string;
  hold: string;
  text: string;
  activityUrl: string;
  lessonAt: Date;
  done: boolean;
}

export function homeworkGroup(lessonAt: Date, now: Date): BrugForDigGroup {
  return upcomingGroup(lessonAt, now);
}

/** Unticked homework for `nextSchoolDay` only (Friday evening → Monday). */
export function buildHomeworkItems(
  list: readonly HomeworkCandidate[],
  ctx: { now: Date; nextSchoolDay: Date },
): BrugForDigItem[] {
  const seen = new Set<string>();
  const items: BrugForDigItem[] = [];
  for (const hw of list) {
    if (hw.done || seen.has(hw.key)) continue;
    if (Number.isNaN(hw.lessonAt.getTime()) || !isOnDay(hw.lessonAt, ctx.nextSchoolDay)) continue;
    seen.add(hw.key);
    items.push({
      kind: 'homework',
      key: `homework:${hw.key}`,
      group: homeworkGroup(hw.lessonAt, ctx.now),
      at: hw.lessonAt,
      hold: hw.hold,
      title: hw.text,
      activityUrl: hw.activityUrl,
    });
  }
  return items;
}

// ── Everything ────────────────────────────────────────────────────────

export interface BrugForDigInput {
  now: Date;
  nextSchoolDay: Date;
  absence: AbsenceSource | null;
  deadlines: readonly (readonly DeadlineCandidate[])[];
  submittedIds?: ReadonlySet<string>;
  ignoredIds?: ReadonlySet<string>;
  homework: readonly HomeworkCandidate[];
}

export function buildBrugForDig(input: BrugForDigInput): BrugForDigItem[] {
  return rankBrugForDig([
    ...(input.absence ? buildAbsenceItems(input.absence) : []),
    ...buildDeadlineItems(input.deadlines, { now: input.now, submittedIds: input.submittedIds, ignoredIds: input.ignoredIds }),
    ...buildHomeworkItems(input.homework, { now: input.now, nextSchoolDay: input.nextSchoolDay }),
  ]);
}

/** Groups that call for action today (drives the header badge colour). */
export function isUrgentGroup(group: BrugForDigGroup): boolean {
  return group === 'missingReason' || group === 'overdue';
}
