/**
 * DOM layer for the schedule extras on the SkemaNy week grid: free-period
 * bands, the compare lane with shared free time, workload bars and "N skjulte"
 * chips in the day headers. Pure DOM (no extension APIs), unit-tested with
 * linkedom (`schedule-grid-overlays.test.ts`).
 *
 * Positions use the grid's own linear em scale (module rows in the time
 * column), like the current-time line and the deadline bricks. Overlay roots
 * never set `font-size`, so their `top`/`height` em values match Lectio's.
 */

import { parseBrickTimesOnDay } from '@/lib/brick-time';
import type { Interval, TimedLesson } from '@/lib/schedule-free-time';

export interface TimeScale {
  startMinutes: number;
  endMinutes: number;
  startEm: number;
  emPerMin: number;
}

/** Lectio's usual scale (08:10 at 0.636em, 0.0636em per minute) when the time column can't be read. */
export const FALLBACK_TIME_SCALE: TimeScale = { startMinutes: 490, endMinutes: 1200, startEm: 0.636, emPerMin: 0.0636 };

/**
 * Read the scale from the time column: each `.s2module-info` has an inline
 * `top` (em) and its "HH:MM - HH:MM" text.
 */
export function calibrateTimeScale(root: ParentNode): TimeScale | null {
  const infoColumn = root.querySelector<HTMLElement>('.s2skema td:first-child .s2skemabrikcontainer');
  if (!infoColumn) return null;
  const moduleBgs = infoColumn.querySelectorAll<HTMLElement>('.s2module-bg');
  const moduleInfos = infoColumn.querySelectorAll<HTMLElement>('.s2module-info');
  if (moduleInfos.length < 2) return null;

  const modules: { startMin: number; endMin: number; topEm: number }[] = [];
  moduleInfos.forEach((mod) => {
    const topMatch = (mod.getAttribute('style') ?? '').match(/top\s*:\s*([\d.]+)em/);
    // textContent strips <br>; " - " can collapse, e.g. "8:109:50"
    const timeMatch = mod.textContent?.match(/(\d{1,2}):(\d{2})\s*-?\s*(\d{1,2}):(\d{2})/);
    if (topMatch && timeMatch) {
      modules.push({
        topEm: parseFloat(topMatch[1]),
        startMin: parseInt(timeMatch[1], 10) * 60 + parseInt(timeMatch[2], 10),
        endMin: parseInt(timeMatch[3], 10) * 60 + parseInt(timeMatch[4], 10),
      });
    }
  });
  if (modules.length < 2) return null;

  const first = modules[0];
  const last = modules[modules.length - 1];
  if (last.startMin === first.startMin) return null;
  const emPerMin = (last.topEm - first.topEm) / (last.startMin - first.startMin);
  if (!Number.isFinite(emPerMin) || emPerMin <= 0) return null;

  const lastBg = moduleBgs[moduleBgs.length - 1];
  const bgStyle = lastBg?.getAttribute('style') ?? '';
  const lastBgTop = parseFloat(bgStyle.match(/top\s*:\s*([\d.]+)/)?.[1] ?? 'NaN');
  const lastBgHeight = parseFloat(bgStyle.match(/height\s*:\s*([\d.]+)/)?.[1] ?? 'NaN');
  const endMinutes = Number.isFinite(lastBgTop + lastBgHeight)
    ? first.startMin + (lastBgTop + lastBgHeight - first.topEm) / emPerMin
    : last.endMin;

  return { startMinutes: first.startMin, endMinutes: Math.round(endMinutes), startEm: first.topEm, emPerMin };
}

export function minutesToEm(minutes: number, scale: TimeScale): number {
  return scale.startEm + (minutes - scale.startMinutes) * scale.emPerMin;
}

function em(value: number): string {
  return `${Math.max(0, Math.round(value * 1000) / 1000)}em`;
}

// ── Grid model ─────────────────────────────────────────────────────────

export interface GridLesson extends TimedLesson {
  brick: HTMLElement;
}

export interface GridDay {
  date: string;
  cell: HTMLTableCellElement;
  container: HTMLElement;
  header: HTMLElement | null;
  lessons: GridLesson[];
}

/**
 * The day columns of the 1-week grid with their own lessons. Private
 * appointments, deadline bricks and all-day items are not lessons; hidden
 * holds (`bl-hold-hidden`) and cancelled bricks are kept but flagged.
 */
export function readGridDays(root: ParentNode): GridDay[] {
  const days: GridDay[] = [];
  const seen = new Set<string>();
  root.querySelectorAll<HTMLTableCellElement>('table.s2skema td[data-date]').forEach((cell) => {
    const date = cell.getAttribute('data-date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seen.has(date)) return;
    const container = cell.querySelector<HTMLElement>(':scope > .s2skemabrikcontainer') ?? cell.querySelector<HTMLElement>('.s2skemabrikcontainer');
    if (!container) return;
    seen.add(date);
    const table = cell.closest('table');
    const index = cell.parentElement ? Array.from(cell.parentElement.children).indexOf(cell) : -1;
    const header = (table?.querySelector('tr.s2dayHeader')?.children[index] as HTMLElement | undefined) ?? null;
    const lessons: GridLesson[] = [];
    container.querySelectorAll<HTMLElement>('.s2skemabrik.s2bgbox').forEach((brick) => {
      if (brick.classList.contains('il-deadline-brick')) return;
      if (brick.style.display === 'none') return;
      if (/privat_aftale/i.test(brick.getAttribute('href') || '')) return;
      const times = parseBrickTimesOnDay(brick.getAttribute('data-tooltip') || '', date);
      if (!times || times.coversWholeDay) return;
      lessons.push({
        brick,
        start: times.startMinutes,
        end: times.endMinutes,
        cancelled: brick.classList.contains('s2cancelled'),
        hidden: brick.classList.contains('bl-hold-hidden'),
      });
    });
    days.push({ date, cell, container, header, lessons });
  });
  return days;
}

// ── Rendering ──────────────────────────────────────────────────────────

const OVERLAY_SELECTOR = '.bl-free-band, .bl-shared-band, .bl-compare-lane, .bl-workload, .bl-hidden-chip';

export function clearOverlays(root: ParentNode, selector = OVERLAY_SELECTOR): void {
  root.querySelectorAll(selector).forEach((el) => el.remove());
}

function band(doc: Document, className: string, interval: Interval, scale: TimeScale, label: string, title: string): HTMLElement {
  const el = doc.createElement('div');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  el.title = title;
  const top = minutesToEm(interval.start, scale);
  const height = (interval.end - interval.start) * scale.emPerMin;
  el.style.top = em(top);
  el.style.height = em(height);
  if (label) {
    const text = doc.createElement('span');
    text.className = 'bl-band-label';
    text.textContent = label;
    el.appendChild(text);
  }
  return el;
}

export interface BandLabels {
  /** Short label inside the band ("Mellemtime · 45 min"); hidden by CSS on short bands. */
  label: (gap: Interval) => string;
  /** Hover text with times. */
  title: (gap: Interval) => string;
}

export function renderFreeBands(day: GridDay, gaps: Interval[], scale: TimeScale, labels: BandLabels): void {
  const doc = day.container.ownerDocument;
  for (const gap of gaps) {
    const el = band(doc, 'bl-free-band', gap, scale, labels.label(gap), labels.title(gap));
    if (gap.end - gap.start < 45) el.classList.add('bl-band-short');
    day.container.appendChild(el);
  }
}

/** Shared free time spans the own column and the compare lane. */
export function renderSharedBands(day: GridDay, gaps: Interval[], scale: TimeScale, labels: BandLabels): void {
  const doc = day.container.ownerDocument;
  for (const gap of gaps) {
    const el = band(doc, 'bl-shared-band', gap, scale, labels.label(gap), labels.title(gap));
    if (gap.end - gap.start < 45) el.classList.add('bl-band-short');
    day.container.appendChild(el);
  }
}

export interface CompareBrickData {
  start: number;
  end: number;
  title: string;
  meta: string;
  tooltip: string;
  cancelled?: boolean;
  changed?: boolean;
}

/** Their lessons in a lane to the right of the own column. */
export function renderCompareLane(day: GridDay, bricks: CompareBrickData[], scale: TimeScale, laneLabel: string): HTMLElement {
  const doc = day.container.ownerDocument;
  const lane = doc.createElement('div');
  lane.className = 'bl-compare-lane';
  lane.setAttribute('role', 'group');
  lane.setAttribute('aria-label', laneLabel);
  for (const b of bricks) {
    const el = doc.createElement('div');
    el.className = 'bl-compare-brick';
    if (b.cancelled) el.classList.add('bl-compare-cancelled');
    else if (b.changed) el.classList.add('bl-compare-changed');
    el.style.top = em(minutesToEm(b.start, scale));
    el.style.height = em((b.end - b.start) * scale.emPerMin);
    el.title = b.tooltip;
    el.setAttribute('aria-label', b.tooltip);
    const title = doc.createElement('span');
    title.className = 'bl-compare-title';
    title.textContent = b.title;
    el.appendChild(title);
    if (b.meta) {
      const meta = doc.createElement('span');
      meta.className = 'bl-compare-meta';
      meta.textContent = b.meta;
      el.appendChild(meta);
    }
    lane.appendChild(el);
  }
  day.container.appendChild(lane);
  return lane;
}

export interface WorkloadView {
  hours: number;
  fill: number; // 0..1
  label: string;
  title: string;
}

export function renderWorkload(day: GridDay, view: WorkloadView): void {
  if (!day.header || view.hours <= 0) return;
  const doc = day.header.ownerDocument;
  const wrap = doc.createElement('span');
  wrap.className = 'bl-workload';
  if (view.fill >= 0.75) wrap.classList.add('bl-workload-heavy');
  wrap.title = view.title;
  wrap.setAttribute('aria-label', view.title);
  wrap.setAttribute('role', 'img');
  const bar = doc.createElement('span');
  bar.className = 'bl-workload-bar';
  const fill = doc.createElement('span');
  fill.className = 'bl-workload-fill';
  fill.style.width = `${Math.round(Math.max(0.08, view.fill) * 100)}%`;
  bar.appendChild(fill);
  const text = doc.createElement('span');
  text.className = 'bl-workload-label';
  text.textContent = view.label;
  wrap.append(bar, text);
  day.header.appendChild(wrap);
}

export function renderHiddenChip(day: GridDay, label: string, title: string, onClick: () => void): void {
  if (!day.header) return;
  const doc = day.header.ownerDocument;
  const chip = doc.createElement('button');
  chip.type = 'button';
  chip.className = 'bl-hidden-chip';
  chip.textContent = label;
  chip.title = title;
  chip.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  day.header.appendChild(chip);
}
