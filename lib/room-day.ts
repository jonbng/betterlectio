/**
 * A room's day: bookings → busy stretches → "Ledig til 11:30" /
 * "Ledig resten af dagen" / "Optaget til 12:05", plus the geometry of the
 * thin 08–17 day strip on the Lokaler page and in the room popover.
 *
 * Pure: minutes since midnight in, plain values out, no DOM and no clock
 * (callers pass `at`). Tested in `room-day.test.ts`.
 */

export interface Booking {
  /** Minutes since midnight. */
  start: number;
  end: number;
  title?: string;
  teacher?: string | null;
  /** Cancelled lessons leave the room free. */
  cancelled?: boolean;
}

/** One stretch of busy time: one booking, or several less than MERGE_GAP_MIN apart. */
export interface BusyStretch {
  start: number;
  end: number;
  bookings: Booking[];
}

/**
 * Bookings closer than this become one busy stretch: a 5-minute break
 * between two lessons in the same room is not a free room.
 */
export const MERGE_GAP_MIN = 10;

/** Default strip window: 08:00–17:00. */
export const STRIP_START_MIN = 8 * 60;
export const STRIP_END_MIN = 17 * 60;

const DAY_MIN = 24 * 60;

function isRealBooking(booking: Booking): boolean {
  return (
    !booking.cancelled
    && Number.isFinite(booking.start)
    && Number.isFinite(booking.end)
    && booking.end > booking.start
    && booking.start >= 0
    && booking.end <= DAY_MIN
  );
}

/**
 * Sorted busy stretches. Cancelled or broken bookings are dropped;
 * overlapping bookings and bookings less than `gap` minutes apart merge.
 */
export function mergeBookings(bookings: readonly Booking[], gap = MERGE_GAP_MIN): BusyStretch[] {
  const sorted = bookings
    .filter(isRealBooking)
    .slice()
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: BusyStretch[] = [];
  for (const booking of sorted) {
    const last = out[out.length - 1];
    if (last && booking.start - last.end < gap) {
      last.end = Math.max(last.end, booking.end);
      last.bookings.push(booking);
    } else {
      out.push({ start: booking.start, end: booking.end, bookings: [booking] });
    }
  }
  return out;
}

export type RoomStatus =
  /** In use at `at`; free again at `until` (end of the merged stretch). */
  | { kind: 'busy'; until: number; stretch: BusyStretch }
  /** Free at `at`; the next booking starts at `until`. */
  | { kind: 'free'; until: number }
  /** Free at `at` and no booking later today. */
  | { kind: 'free-rest' };

/** Status of a room at minute `at` from its busy stretches (see mergeBookings). */
export function roomStatusAt(stretches: readonly BusyStretch[], at: number): RoomStatus {
  for (const stretch of stretches) {
    if (at < stretch.start) return { kind: 'free', until: stretch.start };
    if (at < stretch.end) return { kind: 'busy', until: stretch.end, stretch };
  }
  return { kind: 'free-rest' };
}

/**
 * Sort weight for "Ledig længst": free for the rest of the day first, then
 * free the longest, then busy (the soonest free again first).
 */
export function freeLongestRank(status: RoomStatus, at: number): number {
  if (status.kind === 'free-rest') return Number.POSITIVE_INFINITY;
  if (status.kind === 'free') return status.until - at;
  return -(status.until - at) - 1;
}

export interface StripWindow {
  start: number;
  end: number;
}

/**
 * Strip window: 08–17, widened to whole hours when a booking starts earlier
 * or ends later, so an evening event is still drawn.
 */
export function stripWindow(stretches: readonly BusyStretch[]): StripWindow {
  let start = STRIP_START_MIN;
  let end = STRIP_END_MIN;
  for (const s of stretches) {
    if (s.start < start) start = Math.floor(s.start / 60) * 60;
    if (s.end > end) end = Math.min(DAY_MIN, Math.ceil(s.end / 60) * 60);
  }
  return { start, end };
}

export interface StripSegment {
  /** Percent of the strip width from the left edge. */
  left: number;
  width: number;
  start: number;
  end: number;
}

function pct(value: number, window: StripWindow): number {
  const span = window.end - window.start;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(100, ((value - window.start) / span) * 100));
}

/** Busy stretches as strip segments (clipped to the window; invisible ones dropped). */
export function stripSegments(stretches: readonly BusyStretch[], window: StripWindow): StripSegment[] {
  const out: StripSegment[] = [];
  for (const s of stretches) {
    const left = pct(s.start, window);
    const right = pct(s.end, window);
    if (right - left <= 0) continue;
    out.push({ left, width: right - left, start: s.start, end: s.end });
  }
  return out;
}

/** Now marker position in percent, or null when `at` is outside the window. */
export function markerPercent(at: number, window: StripWindow): number | null {
  if (at < window.start || at > window.end) return null;
  return pct(at, window);
}

/** Whole hours inside the window, for tick marks (excluding the edges). */
export function hourTicks(window: StripWindow): number[] {
  const out: number[] = [];
  for (let h = Math.ceil(window.start / 60) * 60; h < window.end; h += 60) {
    if (h > window.start) out.push(h);
  }
  return out;
}

/** Picker times for "a chosen time today": `from`..`to` in `step`-minute steps. */
export function timeOptions(step = 15, from = 7 * 60, to = 18 * 60): number[] {
  const out: number[] = [];
  for (let m = from; m <= to; m += step) out.push(m);
  return out;
}

/** Nearest picker step at or after `minutes` (clamped to the picker's range). */
export function snapToStep(minutes: number, step = 15, from = 7 * 60, to = 18 * 60): number {
  const snapped = Math.ceil(minutes / step) * step;
  return Math.max(from, Math.min(to, snapped));
}

/** Minutes since local midnight. */
export function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/** `date` moved by `direction` school days (Mon–Fri), skipping weekends. */
export function stepSchoolDay(date: Date, direction: 1 | -1): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  do {
    next.setDate(next.getDate() + direction);
  } while (next.getDay() === 0 || next.getDay() === 6);
  return next;
}
