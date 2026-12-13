// ── Schedule: hour marks for days that run past the last module ────────
// Lectio's week grid is linear in em (module-info `top` values), and when a
// week has evening events (e.g. 19:00–21:00) it simply makes the columns
// taller. The time column only labels modules, so everything below the last
// module ("17:45") had no times at all, and Lectio's single end-of-day "20:00"
// mark floated on its own. This computes whole-hour marks for that extension.
// `extraHourMarks` is pure; `applyExtendedHourMarks` is the small DOM step
// shared by the SkemaNy time column and the forside day panel.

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

/**
 * Render `extraHourMarks` into a time-column container (`.s2skemabrikcontainer`
 * holding Lectio's `.s2module-info` elements) and mark it `il-has-hour-marks`
 * so CSS can hide Lectio's lone end-of-day `.s2time` there. Idempotent.
 */
export function applyExtendedHourMarks(container: HTMLElement): void {
  container.querySelectorAll('.il-hour-mark').forEach((el) => el.remove());
  container.classList.remove('il-has-hour-marks');

  const modules: ModulePosition[] = [];
  container.querySelectorAll<HTMLElement>('.s2module-info').forEach((mod) => {
    const topMatch = mod.style.top?.match(/([\d.]+)em/);
    const timeMatch = mod.textContent?.match(/(\d{1,2}):(\d{2})\s*-?\s*(\d{1,2}):(\d{2})/);
    if (!topMatch || !timeMatch) return;
    modules.push({
      topEm: parseFloat(topMatch[1]),
      startMin: parseInt(timeMatch[1]) * 60 + parseInt(timeMatch[2]),
      endMin: parseInt(timeMatch[3]) * 60 + parseInt(timeMatch[4]),
    });
  });
  const heightEm = parseFloat(container.style.height?.match(/([\d.]+)em/)?.[1] ?? '0');
  const marks = extraHourMarks(modules, heightEm);
  if (marks.length === 0) return;

  const doc = container.ownerDocument;
  for (const mark of marks) {
    const el = doc.createElement('div');
    el.className = 'il-hour-mark';
    el.style.cssText = `position:absolute;left:0;width:100%;top:${mark.topEm}em;`;
    const pad = doc.createElement('div');
    pad.style.cssText = 'padding:0.15em 0.35em 0;box-sizing:border-box;';
    const label = doc.createElement('span');
    label.className = 'il-module-time il-module-time-end';
    label.textContent = mark.label;
    pad.appendChild(label);
    el.appendChild(pad);
    container.appendChild(el);
  }
  container.classList.add('il-has-hour-marks');
}
