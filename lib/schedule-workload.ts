/**
 * Workload per school day: elevtid (student hours) of assignments that are
 * not handed in, summed per deadline day. Pure; fed from the cached opgaver
 * list (`lib/opgaver-deadlines-cache.ts`), so it never fetches anything.
 */

import { toLocalISODate } from '@/lib/local-date';

export interface WorkloadSource {
  title: string;
  hold: string;
  deadline: Date;
  /** Lectio's elevtid column, e.g. "4,50" or "2". */
  studentTime: string;
  status: 'venter' | 'mangler' | 'afleveret';
  url?: string;
}

export interface WorkloadItem {
  title: string;
  hold: string;
  hours: number;
  url?: string;
}

export interface DayWorkload {
  date: string;
  hours: number;
  items: WorkloadItem[];
}

/** "4,50" → 4.5, "2" → 2, "" / "-" / junk → 0. Capped so one typo can't dominate. */
export function parseStudentHours(value: string | null | undefined): number {
  const m = /(\d+(?:[.,]\d+)?)/.exec((value ?? '').replace(/\s+/g, ''));
  if (!m) return 0;
  const n = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, 200);
}

/** Open assignments per due day, for the given dates only. */
export function workloadByDate(entries: WorkloadSource[], dates: Iterable<string>): Map<string, DayWorkload> {
  const wanted = new Set(dates);
  const out = new Map<string, DayWorkload>();
  for (const entry of entries) {
    if (entry.status === 'afleveret') continue;
    if (!(entry.deadline instanceof Date) || Number.isNaN(entry.deadline.getTime())) continue;
    const date = toLocalISODate(entry.deadline);
    if (!wanted.has(date)) continue;
    const hours = parseStudentHours(entry.studentTime);
    const day = out.get(date) ?? { date, hours: 0, items: [] };
    day.hours += hours;
    day.items.push({ title: entry.title, hold: entry.hold, hours, ...(entry.url ? { url: entry.url } : {}) });
    out.set(date, day);
  }
  for (const day of out.values()) {
    day.hours = Math.round(day.hours * 100) / 100;
    day.items.sort((a, b) => b.hours - a.hours || a.title.localeCompare(b.title, 'da'));
  }
  return out;
}

/** Bar fill 0..1 against the week's heaviest day, with a floor so 8 h always reads "full". */
export function workloadFill(hours: number, weekMax: number): number {
  if (hours <= 0) return 0;
  const scale = Math.max(weekMax, 8);
  return Math.min(1, hours / scale);
}

/** "4,5 t" / "4.5 h" style number: at most one decimal, locale separator. */
export function formatHours(hours: number, locale: string): string {
  const rounded = Math.round(hours * 10) / 10;
  return rounded.toLocaleString(locale === 'en' ? 'en-GB' : 'da-DK', { maximumFractionDigits: 1 });
}
