/**
 * Pure countdown state machine for the sidebar/horizontal countdown
 * (`components/ScheduleCountdown.tsx`), the in-class guard of announcements
 * and the app invite popup.
 *
 * Overlapping lessons (two holds at once, a long block plus a short lesson)
 * each get their own row in `lessons`, sorted by which ends first. The flat
 * fields of the `in-class` state describe `lessons[0]`, so callers that only
 * read `type`/`label`/`remaining` keep working.
 */

import type { ScheduleBlock } from './schedule-cache';

export interface RunningLesson {
  label: string;
  holdCode: string;
  start: number;
  end: number;
  elapsed: number;
  total: number;
  remaining: number;
  activityUrl?: string;
}

export type CountdownState =
  | { type: 'loading' }
  | {
      type: 'in-class';
      label: string;
      holdCode: string;
      elapsed: number;
      total: number;
      remaining: number;
      activityUrl?: string;
      /** Every lesson running right now, soonest end first (always ≥ 1). */
      lessons: RunningLesson[];
    }
  | { type: 'break'; label: string; holdCode: string; remaining: number; start: number; activityUrl?: string }
  | { type: 'before-school'; label: string; holdCode: string; remaining: number; start: number; activityUrl?: string }
  | { type: 'after-school' }
  | { type: 'no-classes' }
  | { type: 'cancelled-class'; label: string; holdCode: string; remaining: number; nextLabel?: string; nextHoldCode?: string; nextStart?: number; nextActivityUrl?: string };

/** The same lesson can appear twice (e.g. listed for two holds with one label). */
function lessonKey(b: ScheduleBlock): string {
  return `${b.start}|${b.end}|${b.label}|${b.holdCode}`;
}

export function runningLessons(blocks: ScheduleBlock[], nowMinutes: number, nowSeconds: number): RunningLesson[] {
  const seen = new Set<string>();
  const out: RunningLesson[] = [];
  for (const b of blocks) {
    if (b.cancelled) continue;
    if (!(nowMinutes >= b.start && nowMinutes < b.end)) continue;
    const key = lessonKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    const elapsed = (nowMinutes - b.start) * 60 + nowSeconds;
    const total = (b.end - b.start) * 60;
    out.push({
      label: b.label,
      holdCode: b.holdCode,
      start: b.start,
      end: b.end,
      elapsed,
      total,
      remaining: Math.max(0, total - elapsed),
      ...(b.activityUrl ? { activityUrl: b.activityUrl } : {}),
    });
  }
  // Soonest end first; ties: the one that started last (the "inner" lesson).
  out.sort((a, b) => a.end - b.end || b.start - a.start);
  return out;
}

/** Stable identity of a running lesson for "this lesson just ended" effects. */
export function runningLessonKey(l: Pick<RunningLesson, 'label' | 'holdCode' | 'start' | 'end'>): string {
  return `${l.label}::${l.holdCode}::${l.start}-${l.end}`;
}

/** Whole percent of the lesson that has passed (0–100). */
export function elapsedPercent(l: { elapsed: number; total: number }): number {
  if (!(l.total > 0)) return 0;
  return Math.min(100, Math.max(0, Math.floor((l.elapsed / l.total) * 100)));
}

export function getCountdownState(blocks: ScheduleBlock[], nowMinutes: number, nowSeconds: number): CountdownState {
  const active = blocks.filter(b => !b.cancelled);
  const cancelled = blocks.filter(b => b.cancelled);

  /** Build a cancelled-class state with next-active-class info */
  function makeCancelled(c: ScheduleBlock): CountdownState {
    const rem = Math.max(0, (c.end - nowMinutes) * 60 - nowSeconds);
    const next = active.find(b => b.start >= nowMinutes);
    return {
      type: 'cancelled-class', label: c.label, holdCode: c.holdCode, remaining: rem,
      ...(next ? { nextLabel: next.label, nextHoldCode: next.holdCode, nextStart: next.start, nextActivityUrl: next.activityUrl } : {}),
    };
  }
  const cancelledNow = () => cancelled.find(c => nowMinutes >= c.start && nowMinutes < c.end);

  if (active.length === 0 && cancelled.length === 0) return { type: 'no-classes' };

  // If only cancelled classes today, check if we're inside one
  if (active.length === 0) {
    const c = cancelledNow();
    return c ? makeCancelled(c) : { type: 'no-classes' };
  }

  const running = runningLessons(active, nowMinutes, nowSeconds);
  if (running.length > 0) {
    const primary = running[0];
    return {
      type: 'in-class', label: primary.label, holdCode: primary.holdCode,
      elapsed: primary.elapsed, total: primary.total, remaining: primary.remaining,
      ...(primary.activityUrl ? { activityUrl: primary.activityUrl } : {}),
      lessons: running,
    };
  }

  const firstStart = Math.min(...active.map(b => b.start));
  const lastEnd = Math.max(...active.map(b => b.end));

  // A cancelled class covering right now wins over break/before/after.
  const c = cancelledNow();
  if (c) return makeCancelled(c);

  if (nowMinutes >= lastEnd) return { type: 'after-school' };

  const next = active
    .filter(b => b.start > nowMinutes)
    .sort((a, b) => a.start - b.start)[0];
  if (!next) return { type: 'after-school' };

  const remaining = Math.max(0, (next.start - nowMinutes) * 60 - nowSeconds);
  const base = { label: next.label, holdCode: next.holdCode, remaining, start: next.start, activityUrl: next.activityUrl };
  return nowMinutes < firstStart ? { type: 'before-school', ...base } : { type: 'break', ...base };
}
