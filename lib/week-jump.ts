// Pure date maths for the schedule toolbar's "jump to week" popover.
// Everything works on local calendar dates (new Date(y, m, d)), so day
// arithmetic is DST-safe. Week numbers and Lectio's `week=` value come from
// lib/iso-week.ts; never hand-roll them here.

import { formatLectioWeekParam, getIsoWeek, parseLectioWeekParam } from '@/lib/iso-week';

export interface MonthCell {
  date: Date;
  /** `YYYY-MM-DD` in local time; stable key and focus id. */
  key: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

export interface MonthWeekRow {
  week: number;
  weekYear: number;
  /** Monday of this row. */
  monday: Date;
  days: MonthCell[];
}

/** Rows shown per month. Always 6 so the popover never changes height. */
export const MONTH_GRID_ROWS = 6;

export function dateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Monday of the (ISO, Monday-first) week that contains `date`. */
export function mondayOf(date: Date): Date {
  const offset = (date.getDay() + 6) % 7; // Monday = 0 … Sunday = 6
  return addDays(date, -offset);
}

/** Monday of ISO week `week` in ISO week-year `year`. */
export function mondayOfIsoWeek(week: number, year: number): Date {
  // 4 January is always in week 1.
  const week1Monday = mondayOf(new Date(year, 0, 4));
  return addDays(week1Monday, (week - 1) * 7);
}

export function sameIsoWeek(a: Date, b: Date): boolean {
  return sameDay(mondayOf(a), mondayOf(b));
}

/** Same day-of-month `delta` months away, clamped to the target month's length. */
export function addMonthsClamped(date: Date, delta: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + delta, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), lastDay));
}

/**
 * Month grid, Monday first, with the ISO week number of every row. Starts on
 * the Monday of the week holding the 1st and always has `MONTH_GRID_ROWS` rows.
 */
export function buildMonthGrid(year: number, month: number, today: Date = new Date()): MonthWeekRow[] {
  const first = new Date(year, month, 1);
  const start = mondayOf(first);
  const rows: MonthWeekRow[] = [];
  for (let r = 0; r < MONTH_GRID_ROWS; r++) {
    const monday = addDays(start, r * 7);
    const { week, year: weekYear } = getIsoWeek(monday);
    const days: MonthCell[] = [];
    for (let c = 0; c < 7; c++) {
      const date = addDays(monday, c);
      days.push({
        date,
        key: dateKey(date),
        day: date.getDate(),
        inMonth: date.getMonth() === month && date.getFullYear() === year,
        isToday: sameDay(date, today),
      });
    }
    rows.push({ week, weekYear, monday, days });
  }
  return rows;
}

/**
 * URL of the schedule week containing `date`: the current schedule URL with
 * only `week=` replaced (zero-padded week + ISO week-year, e.g. `012027`).
 * Every other query parameter is kept, so someone else's schedule
 * (`type=elev&elevid=…`, `type=laerer&laererid=…`), a room or a hold stays
 * the one being viewed. The hash is dropped.
 */
export function buildWeekJumpUrl(currentHref: string, date: Date): string {
  const url = new URL(currentHref);
  url.searchParams.set('week', formatLectioWeekParam(date));
  url.hash = '';
  return url.href;
}

/** Parse Lectio's `d/M-yyyy` day value (the date picker's hidden field). */
export function parseLectioDayValue(value: string | null | undefined): Date | null {
  const match = value?.trim().match(/^(\d{1,2})\/(\d{1,2})-(\d{4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]) - 1;
  const year = Number(match[3]);
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return date;
}

/**
 * Monday of the week the schedule shows. Prefers the date picker's hidden
 * day value (Lectio's own source of truth, also after postbacks), then the
 * URL's `week=`, then the current week (Lectio's default without `week=`).
 */
export function resolveDisplayedWeekStart(options: {
  pickerDay?: string | null;
  href?: string | null;
  today?: Date;
}): Date {
  const today = options.today ?? new Date();
  const fromPicker = parseLectioDayValue(options.pickerDay);
  if (fromPicker) return mondayOf(fromPicker);
  if (options.href) {
    try {
      const param = new URL(options.href).searchParams.get('week');
      const parsed = parseLectioWeekParam(param);
      if (parsed) return mondayOfIsoWeek(parsed.week, parsed.year);
    } catch {
      /* fall through */
    }
  }
  return mondayOf(today);
}

export type GridKey =
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown';

/**
 * Where keyboard focus moves in the month grid (WAI-ARIA date picker
 * pattern): arrows by day/week, Home/End to the week's Monday/Sunday,
 * PageUp/PageDown by month and Shift+PageUp/PageDown by year.
 * Returns null for keys the grid does not handle.
 */
export function moveFocusDate(date: Date, key: string, shiftKey = false): Date | null {
  switch (key as GridKey) {
    case 'ArrowLeft': return addDays(date, -1);
    case 'ArrowRight': return addDays(date, 1);
    case 'ArrowUp': return addDays(date, -7);
    case 'ArrowDown': return addDays(date, 7);
    case 'Home': return mondayOf(date);
    case 'End': return addDays(mondayOf(date), 6);
    case 'PageUp': return addMonthsClamped(date, shiftKey ? -12 : -1);
    case 'PageDown': return addMonthsClamped(date, shiftKey ? 12 : 1);
    default: return null;
  }
}

// ── Bare-key shortcuts (← / → / T) ─────────────────────────────────────────

export type ScheduleShortcut = 'prev' | 'next' | 'today';

export interface ShortcutKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

/** Input types where arrows/letters are not text editing. */
const NON_TEXT_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'image', 'color', 'file']);

/**
 * Widgets that own the arrow keys themselves (WAI-ARIA composite widgets),
 * plus anything text-like. A bare ← there must never switch week.
 */
const KEY_OWNER_SELECTOR = [
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
  '[role="slider"]',
  '[role="listbox"]',
  '[role="grid"]',
  '[role="tablist"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="radiogroup"]',
  '[role="tree"]',
  '[role="treegrid"]',
].join(',');

/** True when a key press on `el` belongs to typing or to a widget's own keys. */
export function isKeyOwnerTarget(el: Element | null | undefined): boolean {
  if (!el || typeof (el as Element).closest !== 'function') return false;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || el.getAttribute('type') || 'text').toLowerCase();
    if (!NON_TEXT_INPUT_TYPES.has(type)) return true;
  }
  if ((el as HTMLElement).isContentEditable) return true;
  // Focus inside any dialog (also non-modal cards): its keys are its own.
  return el.closest(`${KEY_OWNER_SELECTOR},[role="dialog"],[role="alertdialog"],dialog`) !== null;
}

/**
 * Something that takes over the keyboard is on screen: modal dialogs and
 * sheets, open menus, and popovers that opt in with `data-bl-shortcut-block`
 * (the week picker, the toolbar's ⋯ panels). Non-modal cards such as an
 * announcement do not block, unless focus is inside them (see
 * `isKeyOwnerTarget`).
 */
export function isOverlayOpen(doc: Document): boolean {
  const candidates = doc.querySelectorAll<HTMLElement>(
    'dialog[open], [aria-modal="true"], [role="alertdialog"], [role="menu"], [data-bl-shortcut-block]',
  );
  for (const el of candidates) {
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    // Closed-but-mounted panels are display:none or zero-sized.
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) continue;
    return true;
  }
  return false;
}

/**
 * Which schedule shortcut a key press means, or null. Bare keys only: any
 * modifier (Ctrl/⌘/Alt, and Shift so Shift+T stays free), auto-repeat, IME
 * composition, an event another handler already took, typing, an open
 * dialog or the Tastaturgenveje switch being off all mean "not ours".
 */
export function scheduleShortcutFor(
  event: ShortcutKeyEventLike,
  context: { enabled: boolean; typing: boolean; overlayOpen: boolean },
): ScheduleShortcut | null {
  if (!context.enabled || context.typing || context.overlayOpen) return null;
  if (event.defaultPrevented || event.repeat || event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.key) {
    case 'ArrowLeft': return 'prev';
    case 'ArrowRight': return 'next';
    case 't':
    case 'T': return 'today';
    default: return null;
  }
}

/**
 * The Tastaturgenveje setting (`behavior.keyboardShortcuts`, default on).
 * Read defensively: a missing section or field means on.
 */
export function bareShortcutsEnabled(settings: unknown): boolean {
  const behavior = (settings as { behavior?: { keyboardShortcuts?: unknown } } | null | undefined)?.behavior;
  return behavior?.keyboardShortcuts !== false;
}
