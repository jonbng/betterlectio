// Lectio keeps the chosen school year ("skoleår", the `ChooseTerm` select in
// the page header) in the SERVER session. When a student picks last year on
// Skema/Opgaver/Karakterer, every page shows that year until they switch back,
// and a `SkemaNy.aspx?week=` outside it comes back as an unrelated, empty week.
//
// Background work (notifications, calendar sync, caches) must therefore check
// every fetched page and pause while a non-current year is selected: diffing
// last year's schedule against this year's would produce a burst of bogus
// "cancelled/added" notifications, and the calendar sync would overwrite the
// feed with empty weeks.
//
// Markup (live, 2026-12-12):
//   <select name="s$m$ChooseTerm$term" id="s_m_ChooseTerm_term" class="yearselect">
//     <option selected="selected" value="2026">2026/27</option>
//     <option value="2025">2025/26</option>
//   </select>
// Year-independent pages (forside, beskeder) render it `disabled` with a single
// option; those carry no signal and are treated as "unknown".

export interface SchoolYearInfo {
  /** Start year of the selected school year (2026 = 2026/27). */
  selected: number;
  /** Every start year offered in the menu. */
  options: number[];
  /** Lectio disables the menu on pages that don't depend on the year. */
  disabled: boolean;
}

const SELECT_ID = 's_m_ChooseTerm_term';

function parseYear(value: string | null | undefined): number | null {
  const match = /^\s*(\d{4})\s*$/.exec(value ?? '');
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 2000 && year <= 2100 ? year : null;
}

/** Read the school-year menu from a parsed Lectio page. Null when absent or unparseable. */
export function readSchoolYear(doc: Pick<Document, 'getElementById'> | null | undefined): SchoolYearInfo | null {
  const select = doc?.getElementById(SELECT_ID);
  if (!select) return null;
  const options: number[] = [];
  let selected: number | null = null;
  for (const option of Array.from(select.querySelectorAll('option'))) {
    const year = parseYear(option.getAttribute('value'));
    if (year === null) continue;
    options.push(year);
    if (option.hasAttribute('selected')) selected = year;
  }
  // Browsers select the first option when none is marked.
  if (selected === null) selected = options[0] ?? null;
  if (selected === null) return null;
  return { selected, options, disabled: select.hasAttribute('disabled') };
}

/** Same as `readSchoolYear` for raw HTML (no DOM needed). */
export function readSchoolYearFromHtml(html: string): SchoolYearInfo | null {
  const start = html.search(/<select\b[^>]*\bid="s_m_ChooseTerm_term"/i);
  if (start === -1) return null;
  const tagEnd = html.indexOf('>', start);
  const end = html.indexOf('</select>', tagEnd);
  if (tagEnd === -1 || end === -1) return null;
  const tag = html.slice(start, tagEnd + 1);
  const body = html.slice(tagEnd + 1, end);
  const options: number[] = [];
  let selected: number | null = null;
  for (const match of body.matchAll(/<option\b([^>]*)>/gi)) {
    const attrs = match[1];
    const year = parseYear(/\bvalue\s*=\s*["']?([^"'\s>]*)/i.exec(attrs)?.[1]);
    if (year === null) continue;
    options.push(year);
    if (/\bselected\b/i.test(attrs)) selected = year;
  }
  if (selected === null) selected = options[0] ?? null;
  if (selected === null) return null;
  return { selected, options, disabled: /\bdisabled\b/i.test(tag) };
}

/** Danish school years start in August: Aug 2026 – Jul 2027 is 2026/27. */
export function schoolYearForDate(now: Date): number {
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

/**
 * The year that counts as "current" for this menu. Normally the calendar
 * school year; around the summer rollover Lectio may not offer it yet (then
 * the newest offered year that isn't in the future counts) or may already
 * offer next year (which is then ignored).
 */
export function currentSchoolYear(info: Pick<SchoolYearInfo, 'options'>, now: Date): number {
  const expected = schoolYearForDate(now);
  if (info.options.length === 0 || info.options.includes(expected)) return expected;
  const notFuture = info.options.filter((year) => year <= expected);
  return notFuture.length > 0 ? Math.max(...notFuture) : Math.min(...info.options);
}

export type SchoolYearStatus =
  | { kind: 'current'; selected: number }
  | { kind: 'other'; selected: number; current: number }
  | { kind: 'unknown' };

/**
 * `other` when the page proves a non-current school year is selected in the
 * Lectio session. Pages without the menu, or with Lectio's disabled
 * single-year menu, are `unknown`.
 */
export function schoolYearStatus(info: SchoolYearInfo | null, now: Date): SchoolYearStatus {
  if (!info || info.disabled) return { kind: 'unknown' };
  const current = currentSchoolYear(info, now);
  return info.selected === current
    ? { kind: 'current', selected: info.selected }
    : { kind: 'other', selected: info.selected, current };
}

/** Convenience: does this parsed page show a non-current school year? */
export function isOtherSchoolYearSelected(doc: Pick<Document, 'getElementById'> | null | undefined, now = new Date()): boolean {
  return schoolYearStatus(readSchoolYear(doc), now).kind === 'other';
}

/** Convenience for raw HTML. */
export function isOtherSchoolYearSelectedInHtml(html: string, now = new Date()): boolean {
  return schoolYearStatus(readSchoolYearFromHtml(html), now).kind === 'other';
}

/** "2025/26" label for a start year. */
export function schoolYearLabel(year: number): string {
  return `${year}/${String((year + 1) % 100).padStart(2, '0')}`;
}
