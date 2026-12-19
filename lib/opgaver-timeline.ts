/**
 * Opgaver list order: this week and what comes after first, earlier weeks
 * folded into one "Tidligere uger" section at the end.
 *
 * Split is by ISO week (Monday start), not by deadline time: an assignment due
 * earlier this week, handed in or not, still belongs to "Denne uge".
 */

import { getIsoWeekKey } from '@/lib/iso-week';

export interface TimelineSplit<T> {
  /** Current week and later, oldest first. */
  upcoming: T[];
  /** Weeks before the current one, newest first. */
  past: T[];
}

/** `2026-W05` → [2026, 5]; null when the key is not an ISO week key. */
function parseWeekKey(key: string): [number, number] | null {
  const match = /^(\d{4})-W(\d{1,2})$/.exec(key);
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

/** Orders ISO week keys (`2026-W53` before `2027-W01`). */
export function compareWeekKeys(a: string, b: string): number {
  const pa = parseWeekKey(a);
  const pb = parseWeekKey(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  return pa[0] - pb[0] || pa[1] - pb[1];
}

/**
 * Split week groups (keyed by ISO week, e.g. `2026-W51`) around `today`'s
 * week. Input order does not matter.
 */
export function splitTimeline<T extends { key: string }>(weeks: readonly T[], today: Date): TimelineSplit<T> {
  const currentKey = getIsoWeekKey(today);
  const upcoming: T[] = [];
  const past: T[] = [];
  for (const week of weeks) {
    if (compareWeekKeys(week.key, currentKey) >= 0) upcoming.push(week);
    else past.push(week);
  }
  upcoming.sort((a, b) => compareWeekKeys(a.key, b.key));
  past.sort((a, b) => compareWeekKeys(b.key, a.key));
  return { upcoming, past };
}

// ── "Tidligere uger" expanded state ────────────────────────────────────

export interface PastSectionInput {
  /** What the student chose last time (collapsed by default). */
  savedExpanded: boolean;
  /** Search, status filter or "Tilbagemelding" narrows the list. */
  narrowed: boolean;
  /** Nothing in the current week or later. */
  upcomingEmpty: boolean;
}

export interface PastSectionState {
  expanded: boolean;
  /**
   * Shown open whatever the saved choice: the section is then all there is to
   * see (or the matches the student is looking for), so it has no toggle.
   */
  forced: boolean;
}

export function resolvePastSection({ savedExpanded, narrowed, upcomingEmpty }: PastSectionInput): PastSectionState {
  if (narrowed || upcomingEmpty) return { expanded: true, forced: true };
  return { expanded: savedExpanded, forced: false };
}

type PrefStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Per browser and student: two students sharing a computer keep their own. */
export function pastExpandedKey(schoolId: string, studentId: string | null | undefined): string {
  return `bl-opgaver-past-expanded:${schoolId}:${studentId || 'anon'}`;
}

export function readPastExpanded(key: string, storage: PrefStorage | null = safeLocalStorage()): boolean {
  try {
    return storage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function writePastExpanded(key: string, expanded: boolean, storage: PrefStorage | null = safeLocalStorage()): void {
  try {
    storage?.setItem(key, expanded ? '1' : '0');
  } catch {
    /* private mode / blocked storage: the section just opens collapsed next time */
  }
}

function safeLocalStorage(): PrefStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
