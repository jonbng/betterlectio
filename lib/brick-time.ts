// Schedule brick time ranges from Lectio tooltips.
//
// Lectio writes a brick's time either as "08:10 til 09:50" (usually after a
// "d/M-yyyy" date) or, for bricks spanning several days, as
// "d/M-yyyy HH:mm til d/M-yyyy HH:mm". Both forms are parsed into a wall-clock
// range (Lectio shows Danish local time; dates are compared as strings, so no
// time-zone maths is needed) and clamped to one day column: the first day
// ends at 23:59, the last starts at 00:00, and a fully covered middle day is
// `coversWholeDay`. Mirrors iOS `ScheduleParser.brickTimes` (multi-day fix)
// and Android `LectioDateUtils.parseTimeRange`.

/** One side of a range: ISO date + minutes after midnight (1440 = 24:00). */
export interface BrickInstant {
  date: string;
  minutes: number;
}

export interface BrickTimeRange {
  start: BrickInstant;
  end: BrickInstant;
}

export interface BrickTimesOnDay {
  /** Minutes after midnight on this day (0 when the brick started earlier). */
  startMinutes: number;
  /** Minutes after midnight on this day (1439 = 23:59 when it runs past midnight). */
  endMinutes: number;
  /** "HH:mm" */
  startTime: string;
  /** "HH:mm" */
  endTime: string;
  /** A middle day of a multi-day range: the brick covers the whole day. */
  coversWholeDay: boolean;
  /** The range spans more than one calendar day. */
  multiDay: boolean;
}

const RANGE =
  /(?:(\d{1,2})\/(\d{1,2})-(\d{4})\s+)?(\d{1,2}):(\d{2})\s*(?:til|-)\s*(?:(\d{1,2})\/(\d{1,2})-(\d{4})\s+)?(\d{1,2}):(\d{2})/i;

function isoDate(d: number, m: number, y: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

function clock(hour: number, minute: number): number | null {
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59 || (hour === 24 && minute !== 0)) return null;
  return hour * 60 + minute;
}

function compare(a: BrickInstant, b: BrickInstant): number {
  return a.date === b.date ? a.minutes - b.minutes : a.date < b.date ? -1 : 1;
}

/** Normalise 24:00 to 00:00 of the next day. */
function normalise(i: BrickInstant): BrickInstant {
  return i.minutes >= 1440 ? { date: addDays(i.date, 1), minutes: i.minutes - 1440 } : i;
}

export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.min(1439, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * Parse the first time range in `text`. Undated sides default to
 * `columnDate` (the brick's `data-date`, "YYYY-MM-DD"); an undated end before
 * the start means the brick runs past midnight.
 */
export function parseBrickTimeRange(text: string, columnDate: string): BrickTimeRange | null {
  const m = RANGE.exec(text);
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(columnDate)) return null;
  const n = (i: number) => (m[i] === undefined ? undefined : Number(m[i]));

  const startDate = m[1] ? isoDate(n(1)!, n(2)!, n(3)!) : columnDate;
  const explicitEnd = m[6] ? isoDate(n(6)!, n(7)!, n(8)!) : undefined;
  if (!startDate || explicitEnd === null) return null;
  const startMin = clock(n(4)!, n(5)!);
  const endMin = clock(n(9)!, n(10)!);
  if (startMin === null || endMin === null) return null;

  const start = normalise({ date: startDate, minutes: startMin });
  let end = normalise({ date: explicitEnd ?? startDate, minutes: endMin });
  if (!explicitEnd && compare(end, start) < 0) end = { date: addDays(end.date, 1), minutes: end.minutes };
  if (compare(end, start) < 0) return null;
  return { start, end };
}

/** The part of `range` that falls on `day` ("YYYY-MM-DD"), or null if none. */
export function brickTimesOnDay(range: BrickTimeRange, day: string): BrickTimesOnDay | null {
  const dayStart: BrickInstant = { date: day, minutes: 0 };
  const dayEnd: BrickInstant = { date: addDays(day, 1), minutes: 0 };
  if (!(compare(range.end, dayStart) > 0 && compare(range.start, dayEnd) < 0)) {
    // Zero-length brick exactly on this day still belongs here.
    if (!(compare(range.start, range.end) === 0 && range.start.date === day)) return null;
  }
  const startedBefore = compare(range.start, dayStart) <= 0;
  const endsAfter = compare(range.end, dayEnd) >= 0;
  const startMinutes = startedBefore ? 0 : range.start.minutes;
  const endMinutes = endsAfter ? 1439 : range.end.minutes;
  // A range ending exactly at midnight still belongs to its start day.
  const lastDay = range.end.minutes === 0 && compare(range.end, range.start) > 0 ? addDays(range.end.date, -1) : range.end.date;
  return {
    startMinutes,
    endMinutes,
    startTime: formatMinutes(startMinutes),
    endTime: formatMinutes(endMinutes),
    coversWholeDay: startedBefore && endsAfter,
    multiDay: range.start.date !== lastDay,
  };
}

/** Convenience: parse + clamp in one step. */
export function parseBrickTimesOnDay(text: string, day: string): BrickTimesOnDay | null {
  const range = parseBrickTimeRange(text, day);
  return range ? brickTimesOnDay(range, day) : null;
}
