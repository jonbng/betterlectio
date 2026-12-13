// Switch Lectio's selected school year ("skoleår") on the student's request.
//
// Lectio keeps the selected year in the SERVER session (see lib/school-year.ts):
// picking 2025/26 makes every page show that year until the student switches
// back. So this is never automatic. It only runs when the student picks a year
// in our UI, and it goes through Lectio's own control: the header select
// `#s_m_ChooseTerm_term` gets the new value and the form posts back exactly
// like Lectio's inline `onchange="__doPostBack('s$m$ChooseTerm$term','')"`.
//
// Session safety: the postback is a full navigation, so it runs as one
// `user`-lane slot in the shared Lectio queue (lib/lectio-fetch.ts). The queue
// first lets any in-flight extension request finish, then the background lane
// is paused for the rest of this document and the slot is held until the page
// unloads, so no extension request overlaps the postback.

import { lectioExclusive, getLectioQueue } from '@/lib/lectio-fetch';
import { submitPostBack } from '@/lib/aspnet-postback';
import { readSchoolYear } from '@/lib/school-year';

const SELECT_ID = 's_m_ChooseTerm_term';
/** Lectio's postback target for the select (live markup, 2026-12-12). */
const DEFAULT_EVENT_TARGET = 's$m$ChooseTerm$term';
/** Release the queue slot if the navigation never happens. */
const UNLOAD_WAIT_MS = 15_000;

export type SchoolYearSwitchResult =
  | 'submitted'
  | 'unchanged'
  | 'unavailable'
  | 'invalid-year'
  | 'busy'
  | 'failed';

export interface SchoolYearSwitchDeps {
  doc: Document;
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  pauseBackground: (reason: string) => void;
  submit: (eventTarget: string) => boolean;
  waitForUnload: () => Promise<void>;
}

function defaultDeps(): SchoolYearSwitchDeps {
  return {
    doc: document,
    exclusive: (task) => lectioExclusive(task, { lane: 'user' }),
    pauseBackground: (reason) => getLectioQueue().pauseBackground(reason),
    submit: (target) => submitPostBack(target),
    waitForUnload: () => new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); window.removeEventListener('pagehide', done); resolve(); };
      const timer = setTimeout(done, UNLOAD_WAIT_MS);
      window.addEventListener('pagehide', done);
    }),
  };
}

function findSelect(doc: Document): HTMLSelectElement | null {
  const el = doc.getElementById(SELECT_ID);
  if (!el || el.tagName.toLowerCase() !== 'select') return null;
  return el as HTMLSelectElement;
}

function eventTargetFor(select: HTMLSelectElement): string {
  const name = select.getAttribute('name') ?? '';
  return /\$ChooseTerm\$term$/.test(name) ? name : DEFAULT_EVENT_TARGET;
}

/**
 * True when this page has Lectio's enabled year menu inside the ASP.NET form,
 * so a switch can be posted from here. Year-independent pages (forside,
 * beskeder) render it disabled.
 */
export function canSwitchSchoolYear(doc: Document = document): boolean {
  const select = findSelect(doc);
  if (!select || select.hasAttribute('disabled')) return false;
  const form = select.closest('form');
  return Boolean(form && form.id === 'aspnetForm');
}

function selectYear(select: HTMLSelectElement, year: string): void {
  const options = Array.from(select.querySelectorAll('option'));
  // Property first (what a real browser submits), then the attribute (what
  // readSchoolYear reads back), so both agree in any DOM implementation.
  try { select.value = year; } catch { /* non-browser DOM */ }
  for (const option of options) {
    const match = option.getAttribute('value') === year;
    try { option.selected = match; } catch { /* non-browser DOM */ }
  }
  for (const option of options) {
    if (option.getAttribute('value') === year) option.setAttribute('selected', 'selected');
    else option.removeAttribute('selected');
  }
}

let inFlight = false;

/** Test hook. */
export function resetSchoolYearSwitchForTests(): void {
  inFlight = false;
}

/**
 * Post Lectio's own school-year change for `year` (start year, 2025 = 2025/26).
 * Only call this from an explicit student action.
 */
export async function switchSchoolYear(
  year: number,
  deps: SchoolYearSwitchDeps = defaultDeps(),
): Promise<SchoolYearSwitchResult> {
  if (inFlight) return 'busy';
  if (!canSwitchSchoolYear(deps.doc)) return 'unavailable';
  const info = readSchoolYear(deps.doc);
  if (!info || !info.options.includes(year)) return 'invalid-year';
  if (info.selected === year) return 'unchanged';

  inFlight = true;
  let submitted = false;
  try {
    return await deps.exclusive(async () => {
      // Re-check inside the slot: the page may have changed while queued.
      const select = findSelect(deps.doc);
      const now = readSchoolYear(deps.doc);
      if (!select || !canSwitchSchoolYear(deps.doc) || !now || !now.options.includes(year)) return 'unavailable';
      if (now.selected === year) return 'unchanged';
      const previous = String(now.selected);
      selectYear(select, String(year));
      deps.pauseBackground('school-year-switch');
      if (!deps.submit(eventTargetFor(select))) {
        selectYear(select, previous);
        return 'failed';
      }
      submitted = true;
      // Hold the slot until the page unloads so nothing overlaps the postback.
      await deps.waitForUnload();
      return 'submitted';
    });
  } catch {
    return submitted ? 'submitted' : 'failed';
  } finally {
    inFlight = false;
  }
}
