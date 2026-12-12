// Shared ISO-8601 week helpers. Weeks start on Monday and week 1 is the week
// containing the year's first Thursday, so the ISO week-year can differ from
// the calendar year around New Year (e.g. 2025-12-29 is week 1 of 2026).

export interface IsoWeek {
  week: number;
  year: number;
}

/** ISO week number and ISO week-year for a local calendar date. */
export function getIsoWeek(date: Date): IsoWeek {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  // Move to the Thursday of this week; its year is the ISO week-year.
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const year = d.getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return { week, year };
}

/** Lectio's `week=` query value: zero-padded week + ISO year, e.g. `012027`. */
export function formatLectioWeekParam(date: Date): string {
  const { week, year } = getIsoWeek(date);
  return `${String(week).padStart(2, '0')}${year}`;
}

/** Parse a Lectio `week=` value (`12027` or `012027`). */
export function parseLectioWeekParam(value: string | null | undefined): IsoWeek | null {
  const match = value?.trim().match(/^(\d{1,2})(\d{4})$/);
  if (!match) return null;
  const week = Number(match[1]);
  if (week < 1 || week > 53) return null;
  return { week, year: Number(match[2]) };
}

/** Sortable week key, e.g. `2026-W01`. */
export function getIsoWeekKey(date: Date): string {
  const { week, year } = getIsoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
