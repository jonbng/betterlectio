// Per-day lesson times for the "I morgen 08:15–15:30" line, remembered from
// schedule HTML the extension already has (own schedule page, forside panel
// week fetch) plus the change-notification snapshot. Never requests anything.
//
// Stored per school + student in localStorage, pruned like the school-day
// counts in lib/tonight/school-days.ts.

import { parseBrickTimesOnDay } from '@/lib/brick-time';
import { toLocalISODate } from '@/lib/local-date';
import { getIsoWeekKey } from '@/lib/iso-week';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { addDays, parseLocalISODate, startOfDay } from '@/lib/tonight/dates';
import { parseClock, type DaySpan, type DaySpanLookup } from '@/lib/schedule-free-time';

const STORAGE_PREFIX = 'bl-day-spans:';
const ENTRY_MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SPANS_PER_DAY = 30;
export const DAY_SPANS_EVENT = 'betterlectio:daySpansUpdated';

/** [start, end, cancelled 0/1, hold codes joined by "|"] — compact for storage. */
type StoredSpan = [number, number, number, string];

interface StoredDaySpans {
  v: 1;
  days: Record<string, { s: StoredSpan[]; at: number }>;
}

const HOLD_CARD = /^(HE|GE)\d/;

function cardId(el: Element): string {
  return el.getAttribute('data-lectiocontextcard') ?? el.getAttribute('data-lectioContextCard') ?? '';
}

function holdCodes(brick: Element): string[] {
  const codes: string[] = [];
  for (const node of Array.from(brick.querySelectorAll('*'))) {
    if (!HOLD_CARD.test(cardId(node))) continue;
    const code = (node.getAttribute('title') || node.textContent || '').replace(/\s+/g, ' ').trim();
    if (code && !codes.includes(code)) codes.push(code);
  }
  if (codes.length === 0) {
    const line = (brick.getAttribute('data-tooltip') ?? '').match(/^\s*Hold:\s*(.+)$/m)?.[1];
    if (line) for (const c of line.split(',')) if (c.trim()) codes.push(c.trim());
  }
  return codes;
}

/**
 * Lesson times per day from a SkemaNy week document (run on pristine HTML,
 * before brick enhancement). Private appointments and all-day items are left
 * out; an other-school-year page yields nothing.
 */
export function extractDaySpans(root: ParentNode): Map<string, DaySpan[]> {
  const out = new Map<string, DaySpan[]>();
  if (typeof (root as Document).getElementById === 'function' && isOtherSchoolYearSelected(root as Document)) return out;
  root.querySelectorAll<HTMLElement>('.s2skema td[data-date]').forEach((cell) => {
    const date = cell.getAttribute('data-date') || '';
    if (!parseLocalISODate(date) || out.has(date)) return;
    const container = cell.querySelector('.s2skemabrikcontainer');
    if (!container) return;
    const spans: DaySpan[] = [];
    container.querySelectorAll<HTMLElement>('.s2skemabrik').forEach((brick) => {
      if (brick.classList.contains('il-deadline-brick')) return;
      if (/privat_aftale/i.test(brick.getAttribute('href') || '')) return;
      const times = parseBrickTimesOnDay(brick.getAttribute('data-tooltip') || '', date);
      if (!times || times.coversWholeDay) return;
      spans.push({
        start: times.startMinutes,
        end: times.endMinutes,
        cancelled: brick.classList.contains('s2cancelled'),
        holds: holdCodes(brick),
      });
    });
    out.set(date, spans.slice(0, MAX_SPANS_PER_DAY));
  });
  return out;
}

function storageKey(schoolId: string, studentId: string | null): string {
  return `${STORAGE_PREFIX}${schoolId}:${studentId || 'anon'}`;
}

function readStored(schoolId: string, studentId: string | null): StoredDaySpans {
  try {
    const raw = localStorage.getItem(storageKey(schoolId, studentId));
    if (!raw) return { v: 1, days: {} };
    const parsed = JSON.parse(raw) as StoredDaySpans;
    if (parsed?.v !== 1 || !parsed.days || typeof parsed.days !== 'object') return { v: 1, days: {} };
    return parsed;
  } catch {
    return { v: 1, days: {} };
  }
}

function isStoredSpan(value: unknown): value is StoredSpan {
  return Array.isArray(value) && value.length === 4 &&
    typeof value[0] === 'number' && typeof value[1] === 'number' &&
    typeof value[2] === 'number' && typeof value[3] === 'string';
}

export function pruneDaySpans(days: StoredDaySpans['days'], now: Date): StoredDaySpans['days'] {
  const oldest = toLocalISODate(addDays(startOfDay(now), -7));
  const next: StoredDaySpans['days'] = {};
  for (const [date, entry] of Object.entries(days)) {
    if (date < oldest || !parseLocalISODate(date)) continue;
    if (!entry || typeof entry.at !== 'number' || !Array.isArray(entry.s)) continue;
    if (now.getTime() - entry.at > ENTRY_MAX_AGE_MS) continue;
    next[date] = { at: entry.at, s: entry.s.filter(isStoredSpan) };
  }
  return next;
}

export function recordDaySpans(
  schoolId: string,
  studentId: string | null,
  days: Map<string, DaySpan[]>,
  now: Date = new Date(),
): void {
  if (days.size === 0) return;
  try {
    const stored = readStored(schoolId, studentId);
    const next = { ...stored.days };
    for (const [date, spans] of days) {
      next[date] = {
        at: now.getTime(),
        s: spans.map((s): StoredSpan => [s.start, s.end, s.cancelled ? 1 : 0, (s.holds ?? []).join('|')]),
      };
    }
    localStorage.setItem(storageKey(schoolId, studentId), JSON.stringify({ v: 1, days: pruneDaySpans(next, now) }));
    window.dispatchEvent(new CustomEvent(DAY_SPANS_EVENT));
  } catch {
    // Quota / privacy mode: the line simply stays hidden.
  }
}

export function readRecordedDaySpans(
  schoolId: string,
  studentId: string | null,
  now: Date = new Date(),
): Map<string, DaySpan[]> {
  const days = pruneDaySpans(readStored(schoolId, studentId).days, now);
  return new Map(Object.entries(days).map(([date, entry]) => [
    date,
    entry.s.map(([start, end, cancelled, holds]) => ({
      start,
      end,
      cancelled: cancelled === 1,
      holds: holds ? holds.split('|') : [],
    })),
  ]));
}

// ── Notification snapshot (read-only) ──────────────────────────────────

interface SnapshotLike {
  owner?: string;
  schedule?: {
    takenAt?: number;
    weeks?: string[];
    lessons?: Array<{ date?: string; start?: string; end?: string; hold?: string; cancelled?: boolean; url?: string }>;
  };
}

/**
 * Lesson times for every day of the ISO weeks a fresh change-notification
 * snapshot fully covered (days without lessons are known-empty).
 */
export function daySpansFromSnapshot(
  snapshot: SnapshotLike | null | undefined,
  owner: string,
  now: Date = new Date(),
): Map<string, DaySpan[]> {
  const out = new Map<string, DaySpan[]>();
  const schedule = snapshot?.schedule;
  if (!snapshot || snapshot.owner !== owner || !schedule?.weeks?.length) return out;
  if (typeof schedule.takenAt !== 'number' || now.getTime() - schedule.takenAt > SNAPSHOT_MAX_AGE_MS) return out;
  const weeks = new Set(schedule.weeks);
  const start = addDays(startOfDay(now), -7);
  for (let i = 0; i < 35; i++) {
    const day = addDays(start, i);
    if (weeks.has(getIsoWeekKey(day))) out.set(toLocalISODate(day), []);
  }
  for (const lesson of schedule.lessons ?? []) {
    if (!lesson?.date || !out.has(lesson.date)) continue;
    if (lesson.url && /privat_aftale/i.test(lesson.url)) continue;
    const s = parseClock(lesson.start);
    const e = parseClock(lesson.end);
    if (s === null || e === null || e <= s) continue;
    out.get(lesson.date)!.push({
      start: s,
      end: e,
      cancelled: !!lesson.cancelled,
      holds: (lesson.hold ?? '').split(',').map((c) => c.trim()).filter(Boolean),
    });
  }
  return out;
}

/** Recorded schedule views beat the snapshot (they are what the student saw). */
export function daySpanLookup(recorded: Map<string, DaySpan[]>, snapshot?: Map<string, DaySpan[]>): DaySpanLookup {
  return (iso) => recorded.get(iso) ?? snapshot?.get(iso);
}
