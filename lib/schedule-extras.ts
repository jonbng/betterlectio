/**
 * Controller for the own-schedule extras on SkemaNy (1-week view):
 * hidden holds, free-period bands, workload bars, the next-school-day line
 * and schedule compare. `installScheduleExtras()` is called once per page
 * view from `content.tsx` (after the brick transforms); the toolbar reads and
 * drives it through the small store below (`useScheduleExtras`).
 *
 * Zero new Lectio requests except the explicit compare fetch.
 */

import { useEffect, useState } from 'preact/hooks';
import { t } from '@/lib/i18n/t';
import { formatWeekdayCapitalized } from '@/lib/i18n/dates';
import { getLocale } from '@/lib/i18n/state';
import { getSettings } from '@/lib/settings-storage';
import { formatLectioWeekParam } from '@/lib/iso-week';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { parseLocalISODate } from '@/lib/tonight/dates';
import {
  formatClock,
  freeGaps,
  nextSchoolDay,
  sharedFreeTime,
  type DaySpan,
  type Interval,
  type NextSchoolDay,
} from '@/lib/schedule-free-time';
import {
  applyHiddenHolds,
  collectWeekHolds,
  getHiddenHoldMatcher,
  getHiddenHolds,
  HIDDEN_HOLDS_EVENT,
  type WeekHold,
} from '@/lib/schedule-hidden-holds';
import { formatHours, workloadByDate, workloadFill } from '@/lib/schedule-workload';
import {
  calibrateTimeScale,
  clearOverlays,
  FALLBACK_TIME_SCALE,
  readGridDays,
  renderCompareLane,
  renderFreeBands,
  renderHiddenChip,
  renderSharedBands,
  renderWorkload,
  type BandLabels,
  type GridDay,
} from '@/lib/schedule-grid-overlays';
import {
  COMPARE_CHANGED_EVENT,
  fetchCompareWeek,
  getCompareTarget,
  isScheduleCompareOff,
  lessonsByDate,
  setCompareTarget,
  type CompareLesson,
  type CompareResult,
  type CompareTarget,
} from '@/lib/schedule-compare';
import { DAY_SPANS_EVENT, daySpanLookup, daySpansFromSnapshot, readRecordedDaySpans } from '@/lib/day-spans';

// ── Labels ─────────────────────────────────────────────────────────────

export function formatDuration(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return t('scheduleExtras.durationMin', { m });
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? t('scheduleExtras.durationHours', { h }) : t('scheduleExtras.durationHoursMin', { h, m: rest });
}

const freeLabels: BandLabels = {
  label: (gap) => t('scheduleExtras.freeBand', { duration: formatDuration(gap.end - gap.start) }),
  title: (gap) => t('scheduleExtras.freeBandTitle', {
    from: formatClock(gap.start),
    to: formatClock(gap.end),
    duration: formatDuration(gap.end - gap.start),
  }),
};

const sharedLabels: BandLabels = {
  label: (gap) => t('scheduleExtras.sharedBand', { duration: formatDuration(gap.end - gap.start) }),
  title: (gap) => t('scheduleExtras.sharedBandTitle', {
    from: formatClock(gap.start),
    to: formatClock(gap.end),
    duration: formatDuration(gap.end - gap.start),
  }),
};

export function formatNextSchoolDay(day: NextSchoolDay): string {
  const from = formatClock(day.start);
  const to = formatClock(day.end);
  if (day.isTomorrow) return t('scheduleExtras.nextDayTomorrow', { from, to });
  const date = parseLocalISODate(day.date);
  return t('scheduleExtras.nextDayWeekday', { day: date ? formatWeekdayCapitalized(date) : day.date, from, to });
}

// ── Store ──────────────────────────────────────────────────────────────

export type CompareStatus = 'idle' | 'loading' | 'ok' | 'error';

export interface ScheduleExtrasState {
  active: boolean;
  schoolId: string | null;
  weekHolds: WeekHold[];
  hiddenTotal: number;
  /** Hidden holds not on this week's bricks (still listed in the panel). */
  hiddenElsewhere: Array<{ id: string; code: string }>;
  peek: boolean;
  nextDay: NextSchoolDay | null;
  compareAvailable: boolean;
  compareTarget: CompareTarget | null;
  compareStatus: CompareStatus;
  compareError: Exclude<CompareResult['kind'], 'ok'> | null;
  /** Shared free summary for today (or the first compared day): when both are done. */
  bothFreeFrom: number | null;
}

const initialState: ScheduleExtrasState = {
  active: false,
  schoolId: null,
  weekHolds: [],
  hiddenTotal: 0,
  hiddenElsewhere: [],
  peek: false,
  nextDay: null,
  compareAvailable: false,
  compareTarget: null,
  compareStatus: 'idle',
  compareError: null,
  bothFreeFrom: null,
};

let state: ScheduleExtrasState = { ...initialState };
const listeners = new Set<() => void>();

function setState(patch: Partial<ScheduleExtrasState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

export function getScheduleExtrasState(): ScheduleExtrasState {
  return state;
}

export function useScheduleExtras(): ScheduleExtrasState {
  const [snapshot, setSnapshot] = useState(state);
  useEffect(() => {
    const fn = () => setSnapshot(state);
    listeners.add(fn);
    fn();
    return () => { listeners.delete(fn); };
  }, []);
  return snapshot;
}

// ── Controller ─────────────────────────────────────────────────────────

interface Controller {
  schoolId: string;
  studentId: string | null;
  root: ParentNode;
  relayout: () => void;
  generation: number;
  compareLessons: Map<string, CompareLesson[]> | null;
  snapshot: Map<string, DaySpan[]> | undefined;
}

let controller: Controller | null = null;
let generation = 0;
let listenersBound = false;

function weekDates(days: GridDay[]): string[] {
  return days.map((d) => d.date);
}

function weekParamFor(days: GridDay[]): string | null {
  const first = days[0] ? parseLocalISODate(days[0].date) : null;
  return first ? formatLectioWeekParam(first) : null;
}

function render(): void {
  const c = controller;
  if (!c) return;
  const settings = getSettings().schedule;
  const root = c.root;
  const table = root.querySelector<HTMLElement>('table.s2skema');
  if (!table) return;

  // 1. Hidden holds first: free time and layout depend on them.
  const matcher = getHiddenHoldMatcher(c.schoolId);
  const hide = applyHiddenHolds(root, matcher, state.peek);
  c.relayout();

  const scale = calibrateTimeScale(root) ?? FALLBACK_TIME_SCALE;
  const days = readGridDays(root);
  clearOverlays(root);

  // 2. Compare lane + shared free time, or the own free periods.
  const comparing = !!c.compareLessons && state.compareStatus === 'ok';
  table.classList.toggle('bl-comparing', comparing);
  let bothFreeFrom: number | null = null;
  if (comparing && state.compareTarget) {
    const laneLabel = t('scheduleExtras.compareLane', { name: state.compareTarget.name });
    for (const day of days) {
      const theirs = c.compareLessons!.get(day.date) ?? [];
      renderCompareLane(day, theirs.map((l) => ({
        start: l.start,
        end: l.end,
        title: l.title,
        meta: `${formatClock(l.start)}–${formatClock(l.end)}${l.room ? ` · ${l.room}` : ''}`,
        tooltip: [l.title, `${formatClock(l.start)}–${formatClock(l.end)}`, l.room, l.teacher].filter(Boolean).join(' · '),
        cancelled: l.cancelled,
        changed: l.changed,
      })), scale, laneLabel);
      const shared = sharedFreeTime(day.lessons, theirs);
      renderSharedBands(day, shared.gaps, scale, sharedLabels);
      if (bothFreeFrom === null && shared.bothFreeFrom !== null && day.cell.classList.contains('is-today')) {
        bothFreeFrom = shared.bothFreeFrom;
      }
    }
  } else if (settings.freePeriods ?? true) {
    for (const day of days) renderFreeBands(day, freeGaps(day.lessons), scale, freeLabels);
  }

  // 3. Workload bars from the cached opgaver list (no fetch).
  if (settings.workload ?? true) {
    const entries = getCachedOpgaver(c.schoolId) ?? [];
    const loads = workloadByDate(entries, weekDates(days));
    const max = Math.max(0, ...Array.from(loads.values(), (d) => d.hours));
    const locale = getLocale();
    for (const day of days) {
      const load = loads.get(day.date);
      if (!load || load.hours <= 0) continue;
      const hours = formatHours(load.hours, locale);
      const lines = load.items.map((item) => t('scheduleExtras.workloadItem', {
        title: item.title,
        hold: item.hold,
        hours: formatHours(item.hours, locale),
      }));
      renderWorkload(day, {
        hours: load.hours,
        fill: workloadFill(load.hours, max),
        label: t('scheduleExtras.workloadLabel', { hours }),
        title: [t('scheduleExtras.workloadTitle', { hours }), ...lines].join('\n'),
      });
    }
  }

  // 4. "N skjulte" per day.
  for (const day of days) {
    const n = hide.hiddenByDate.get(day.date) ?? 0;
    if (n === 0) continue;
    renderHiddenChip(
      day,
      t('scheduleExtras.hiddenChip', { n }),
      state.peek ? t('scheduleExtras.hiddenChipTitlePeek') : t('scheduleExtras.hiddenChipTitle'),
      () => togglePeek(),
    );
  }

  const weekHolds = collectWeekHolds(root);
  const onWeek = new Set(weekHolds.map((h) => h.id));
  const hiddenElsewhere = getHiddenHolds()
    .filter((h) => h.school === c.schoolId && !onWeek.has(h.id))
    .map((h) => ({ id: h.id, code: h.code }));

  setState({
    weekHolds,
    hiddenTotal: hide.total,
    hiddenElsewhere,
    bothFreeFrom,
    nextDay: computeNextDay(c),
  });
}

function computeNextDay(c: Controller): NextSchoolDay | null {
  if (!(getSettings().schedule.nextDayLine ?? true)) return null;
  const matcher = getHiddenHoldMatcher(c.schoolId);
  const lookup = daySpanLookup(readRecordedDaySpans(c.schoolId, c.studentId), c.snapshot);
  return nextSchoolDay(lookup, new Date(), (codes) => matcher.allCodesHidden(codes));
}

async function loadCompare(): Promise<void> {
  const c = controller;
  if (!c) return;
  const target = getCompareTarget(c.schoolId);
  if (!target || !state.compareAvailable) {
    c.compareLessons = null;
    setState({ compareTarget: null, compareStatus: 'idle', compareError: null });
    render();
    return;
  }
  const days = readGridDays(c.root);
  const weekParam = weekParamFor(days);
  if (!weekParam) return;
  const gen = c.generation;
  c.compareLessons = null;
  setState({ compareTarget: target, compareStatus: 'loading', compareError: null });
  render();
  const result = await fetchCompareWeek(c.schoolId, target, weekParam, weekDates(days));
  if (controller !== c || c.generation !== gen) return;
  if (result.kind === 'ok') {
    c.compareLessons = lessonsByDate(result.lessons);
    setState({ compareStatus: 'ok', compareError: null });
  } else {
    c.compareLessons = null;
    setState({ compareStatus: 'error', compareError: result.kind });
  }
  render();
}

export function startCompare(target: CompareTarget): void {
  if (!controller) return;
  setCompareTarget(controller.schoolId, target); // fires COMPARE_CHANGED_EVENT → loadCompare
}

export function stopCompare(): void {
  if (!controller) return;
  setCompareTarget(controller.schoolId, null);
}

export function retryCompare(): void {
  void loadCompare();
}

export function togglePeek(): void {
  setState({ peek: !state.peek });
  render();
}

/** Re-render overlays (e.g. after the opgaver cache refreshed). */
export function refreshScheduleExtras(): void {
  if (controller) render();
}

export interface InstallOptions {
  schoolId: string;
  studentId: string | null;
  root?: ParentNode;
  /** Re-run the overlap layout after hidden bricks changed. */
  relayout?: () => void;
  /** Change-notification snapshot (read async by the caller). */
  readSnapshot?: () => Promise<unknown>;
}

/**
 * Own 1-week SkemaNy only. Returns false when there is no grid to enhance.
 */
export function installScheduleExtras(options: InstallOptions): boolean {
  const root = options.root ?? document;
  if (!root.querySelector('table.s2skema td[data-date]')) return false;
  generation++;
  controller = {
    schoolId: options.schoolId,
    studentId: options.studentId,
    root,
    relayout: options.relayout ?? (() => {}),
    generation,
    compareLessons: null,
    snapshot: undefined,
  };
  const otherYear = typeof (root as Document).getElementById === 'function' && isOtherSchoolYearSelected(root as Document);
  state = {
    ...initialState,
    active: true,
    schoolId: options.schoolId,
    compareAvailable: !otherYear && !isScheduleCompareOff(),
    compareTarget: getCompareTarget(options.schoolId),
  };
  render();
  void loadCompare();

  if (options.readSnapshot) {
    const c = controller;
    void options.readSnapshot().then((snap) => {
      if (controller !== c) return;
      c.snapshot = daySpansFromSnapshot(snap as any, `${c.schoolId}:${c.studentId}`);
      setState({ nextDay: computeNextDay(c) });
    }).catch(() => {});
  }

  if (!listenersBound) {
    listenersBound = true;
    const rerender = () => refreshScheduleExtras();
    window.addEventListener(HIDDEN_HOLDS_EVENT, rerender);
    window.addEventListener('betterlectio:scheduleExtrasChanged', rerender);
    window.addEventListener('betterlectio:settings-hydrated', rerender);
    window.addEventListener('betterlectio:locale-changed', rerender);
    window.addEventListener(DAY_SPANS_EVENT, () => {
      if (controller) setState({ nextDay: computeNextDay(controller) });
    });
    window.addEventListener(COMPARE_CHANGED_EVENT, () => { void loadCompare(); });
  }
  return true;
}

/** Forget the page (instant-nav swap away). */
export function teardownScheduleExtras(): void {
  controller = null;
  generation++;
  state = { ...initialState };
  listeners.forEach((fn) => fn());
}

export type { Interval };
