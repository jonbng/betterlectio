// ── Schedule: hour marks for days that run past the last module ────────
// Lectio's week grid is linear in em (module-info `top` values), and when a
// week has evening events (e.g. 19:00–21:00) it simply makes the columns
// taller. The time column only labels modules, so everything below the last
// module ("17:45") had no times at all, and Lectio's single end-of-day "20:00"
// mark floated on its own. This computes whole-hour marks for that extension.
// Pure; the DOM work lives in content.tsx.

export interface ModulePosition {
  /** `top` of the module in em (from the s2module-info style). */
  topEm: number;
  startMin: number;
  endMin: number;
}

export interface HourMark {
  label: string;
  topEm: number;
}

/**
 * Whole-hour marks after the last module, down to the bottom of the column.
 * - The em/min rate comes from the first and last module starts (the same
 *   linear mapping calibrateTimeMapping uses for the now-line).
 * - A mark closer than `minGapMin` to the last module's end is skipped so it
 *   doesn't collide with that label ("17:45" vs "18:00").
 * - A mark within `bottomPadEm` of the column bottom is skipped (no clipped
 *   label at the very edge).
 */
export function extraHourMarks(
  modules: readonly ModulePosition[],
  containerHeightEm: number,
  { minGapMin = 30, bottomPadEm = 1 }: { minGapMin?: number; bottomPadEm?: number } = {},
): HourMark[] {
  if (modules.length < 2 || !(containerHeightEm > 0)) return [];
  const sorted = [...modules].sort((a, b) => a.startMin - b.startMin);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const spanMin = last.startMin - first.startMin;
  if (!(spanMin > 0)) return [];
  const emPerMin = (last.topEm - first.topEm) / spanMin;
  if (!(emPerMin > 0) || !Number.isFinite(emPerMin)) return [];

  const lastEnd = Math.max(...sorted.map((m) => m.endMin));
  const marks: HourMark[] = [];
  for (let min = Math.ceil((lastEnd + minGapMin) / 60) * 60; min < 24 * 60; min += 60) {
    const topEm = first.topEm + (min - first.startMin) * emPerMin;
    if (topEm > containerHeightEm - bottomPadEm) break;
    const h = Math.floor(min / 60);
    marks.push({ label: `${h}:00`, topEm: Math.round(topEm * 1000) / 1000 });
  }
  return marks;
}
