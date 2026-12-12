/**
 * YYYY-MM-DD for a date in the browser's local timezone.
 *
 * Never use `toISOString().slice(0, 10)` for calendar dates: that converts to
 * UTC first, so local midnight in Denmark (UTC+1/+2) becomes the previous day.
 */
export function toLocalISODate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Pick the year for a Lectio day/month without a year (e.g. "5/1"), choosing
 * the occurrence closest to `now` so January homework seen in December lands
 * in the next year (and vice versa).
 */
export function inferYearForDayMonth(month: number, day: number, now: Date = new Date()): number {
  const year = now.getFullYear();
  const candidates = [year - 1, year, year + 1];
  let best = year;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = Math.abs(new Date(candidate, month - 1, day).getTime() - now.getTime());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}
