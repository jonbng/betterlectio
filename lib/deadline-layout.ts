/**
 * Placement of assignment-deadline bricks in a schedule day column
 * (`injectDeadlineBricks()` in `entrypoints/content.tsx`).
 *
 * A deadline is drawn at its exact time. A full-width brick there used to sit
 * on top of the lesson running at that time and hide its title (feedback
 * dbac44c2), and two deadlines at the same time covered each other. Rules:
 *
 * - Free space (no lesson brick under it): full brick at the deadline time.
 *   A full brick that would cover an earlier full brick is nudged down below
 *   it when that spot is still free; otherwise it becomes a marker.
 * - Over a lesson: a small round marker at the right edge, centred on the
 *   deadline time. It expands to the full brick on hover/focus (CSS), so the
 *   lesson text stays readable and the time stays truthful.
 * - Markers at (nearly) the same time line up side by side (`slot`).
 *
 * Pure: inputs are em values read from Lectio's inline styles.
 */

export const DEADLINE_BRICK_EM = 1.6;
/** Gap between a nudged full brick and the one above it. */
const STACK_GAP_EM = 0.15;
/** A full brick is never nudged further than this from its time. */
const MAX_NUDGE_EM = DEADLINE_BRICK_EM * 2;
/** Shrink lesson spans slightly so a brick touching an edge still counts as free. */
const EDGE_TOLERANCE_EM = 0.05;

export interface LessonSpan {
  top: number;
  bottom: number;
}

export interface DeadlineInput {
  key: string;
  /** Top of a full brick at the deadline time (already clamped to the column). */
  topEm: number;
}

export interface DeadlinePlacement {
  key: string;
  topEm: number;
  mode: 'full' | 'marker';
  /** Horizontal position among markers at the same height (0 = rightmost). */
  slot: number;
}

function emOf(value: string | null | undefined): number | null {
  const m = value?.match(/(-?[\d.]+)em/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Vertical spans (em) of the lesson bricks in one `.s2skemabrikcontainer`,
 * from Lectio's inline `top`/`height`. Deadline bricks themselves are ignored.
 */
export function readLessonSpans(container: Element): LessonSpan[] {
  const spans: LessonSpan[] = [];
  container.querySelectorAll<HTMLElement>('.s2skemabrik').forEach((brick) => {
    if (brick.classList.contains('il-deadline-brick')) return;
    const style = brick.getAttribute('style') || '';
    const top = emOf(style.match(/(?:^|;)\s*top\s*:\s*([^;]+)/i)?.[1]);
    const height = emOf(style.match(/(?:^|;)\s*height\s*:\s*([^;]+)/i)?.[1]);
    if (top == null || height == null || height <= 0) return;
    spans.push({ top, bottom: top + height });
  });
  return spans;
}

function overlaps(top: number, bottom: number, spans: LessonSpan[]): boolean {
  return spans.some((s) => top < s.bottom - EDGE_TOLERANCE_EM && bottom > s.top + EDGE_TOLERANCE_EM);
}

export function layoutDeadlines(
  items: DeadlineInput[],
  lessons: LessonSpan[],
  containerHeightEm: number,
  brickEm = DEADLINE_BRICK_EM,
): DeadlinePlacement[] {
  const order = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.topEm - b.item.topEm || a.index - b.index);
  const maxTop = containerHeightEm > brickEm ? containerHeightEm - brickEm : Number.POSITIVE_INFINITY;
  const fullSpans: LessonSpan[] = [];
  const markers: { top: number; slot: number }[] = [];
  const out = new Map<number, DeadlinePlacement>();

  for (const { item, index } of order) {
    const top = item.topEm;
    let placed: DeadlinePlacement | null = null;

    if (!overlaps(top, top + brickEm, lessons)) {
      if (!overlaps(top, top + brickEm, fullSpans)) {
        placed = { key: item.key, topEm: top, mode: 'full', slot: 0 };
      } else {
        const below = Math.max(...fullSpans.filter((s) => s.bottom > top).map((s) => s.bottom)) + STACK_GAP_EM;
        const fits =
          below - top <= MAX_NUDGE_EM &&
          below <= maxTop &&
          !overlaps(below, below + brickEm, lessons) &&
          !overlaps(below, below + brickEm, fullSpans);
        if (fits) placed = { key: item.key, topEm: below, mode: 'full', slot: 0 };
      }
    }

    if (placed) {
      fullSpans.push({ top: placed.topEm, bottom: placed.topEm + brickEm });
    } else {
      // Marker centred on the deadline time, kept inside the column.
      let markerTop = Math.max(0, top - brickEm / 2);
      if (Number.isFinite(maxTop)) markerTop = Math.min(markerTop, maxTop);
      const taken = new Set(
        markers.filter((m) => Math.abs(m.top - markerTop) < brickEm).map((m) => m.slot),
      );
      let slot = 0;
      while (taken.has(slot)) slot++;
      markers.push({ top: markerTop, slot });
      placed = { key: item.key, topEm: markerTop, mode: 'marker', slot };
    }
    out.set(index, placed);
  }

  return items.map((_, index) => out.get(index)!);
}
