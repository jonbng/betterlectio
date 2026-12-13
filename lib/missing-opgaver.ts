/**
 * Shared module for fetching assignment status from OpgaverElev.aspx.
 * Used by ForsideGreeting and ForsideOpgaverCard on the forside.
 * Caches the result so we only fetch once per page load.
 */

import { getExerciseIdFromUrl } from '@/lib/opgaver-ignored';
import { lectioFetch } from '@/lib/lectio-fetch';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import type { OpgaveRow } from '@/lib/opgaver-parser';

export interface MissingOpgave {
  title: string;
  hold: string;
  deadline: Date;
  deadlineText: string;
  url: string;
}

export interface OpgaverScan {
  missing: MissingOpgave[];
  /** Exercise IDs of assignments the student has already submitted (status "afleveret"). */
  submittedIds: Set<string>;
}

const _cachedPromiseBySchool = new Map<string, Promise<OpgaverScan>>();

// Same thresholds as OpgaverPage — 0 elevtimer assignments are low-importance
const MAX_AGE_DAYS = 60;
const MAX_AGE_ZERO_TIME_DAYS = 7;

/**
 * Detect missing status from a status cell.
 * Lectio uses either the `.exercisemissing` class OR plain text like
 * "Ikke afleveret", "Mangler", "Ej afleveret" — we must check both.
 */
function isMissingCell(cell: HTMLTableCellElement): boolean {
  if (cell.querySelector('.exercisemissing')) return true;
  const text = cell.textContent?.trim().toLowerCase() || '';
  return text.includes('ikke afleveret') || text.includes('mangler') || text.includes('ej afleveret');
}

function parseStudentHours(raw: string): number {
  const parsed = Number.parseFloat(raw.trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isSubmittedCell(cell: HTMLTableCellElement): boolean {
  const text = cell.textContent?.trim().toLowerCase() || '';
  if (!text) return false;
  if (text.includes('ikke afleveret') || text.includes('ej afleveret')) return false;
  return text.includes('afleveret');
}

/**
 * Parse assignment rows from an OpgaverElev.aspx Document.
 * Returns missing assignments (with OpgaverPage's age/importance filter) plus
 * a set of submitted exercise IDs for any submitted rows in the table.
 */
function parseScanFromDoc(doc: Document): OpgaverScan {
  const table = doc.querySelector<HTMLTableElement>('#s_m_Content_Content_ExerciseGV');
  if (!table) return { missing: [], submittedIds: new Set() };

  const now = new Date();
  const missing: MissingOpgave[] = [];
  const submittedIds = new Set<string>();
  const rows = table.querySelectorAll('tr');

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row.querySelector('th')) continue;
    const cells = row.querySelectorAll<HTMLTableCellElement>('td.OnlyDesktop');
    if (cells.length < 11) continue;

    const titleLink = cells[2].querySelector<HTMLAnchorElement>('a');
    const linkUrl = titleLink?.getAttribute('href') || '';

    if (isSubmittedCell(cells[5])) {
      const id = getExerciseIdFromUrl(linkUrl);
      if (id) submittedIds.add(id);
      continue;
    }

    if (!isMissingCell(cells[5])) continue;

    const hold = cells[1].textContent?.trim() || '';
    const title = titleLink?.textContent?.trim() || cells[2].textContent?.trim() || '';
    const deadlineText = cells[3].textContent?.trim() || '';
    const dMatch = deadlineText.match(/^(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{2}):(\d{2})$/);
    if (!dMatch) continue;

    const deadline = new Date(
      parseInt(dMatch[3]),
      parseInt(dMatch[2]) - 1,
      parseInt(dMatch[1]),
      parseInt(dMatch[4]),
      parseInt(dMatch[5]),
    );

    // Age filter: match OpgaverPage's isActiveMissingForUpcoming logic
    const studentHours = parseStudentHours(cells[4].textContent || '');
    const maxAgeDays = studentHours <= 0 ? MAX_AGE_ZERO_TIME_DAYS : MAX_AGE_DAYS;
    const ageMs = now.getTime() - deadline.getTime();
    if (ageMs > maxAgeDays * 24 * 60 * 60 * 1000) continue;

    missing.push({ title, hold, deadline, deadlineText, url: linkUrl });
  }

  return { missing, submittedIds };
}

/**
 * Add "mangler" rows from an already-cached full assignment list (written by
 * the Opgaver page) that the default-filtered GET didn't show. Same age rule
 * as parseScanFromDoc; rows the GET marked as submitted, or already listed,
 * are skipped. Pure.
 */
export function mergeCachedMissing(
  scan: OpgaverScan,
  cached: readonly Pick<OpgaveRow, 'title' | 'hold' | 'deadline' | 'deadlineText' | 'url' | 'status' | 'studentTime'>[] | null,
  now = new Date(),
): OpgaverScan {
  if (!cached || cached.length === 0) return scan;
  const known = new Set(scan.missing.map((m) => getExerciseIdFromUrl(m.url) ?? m.url));
  const missing = [...scan.missing];
  for (const row of cached) {
    if (row.status !== 'mangler') continue;
    const id = getExerciseIdFromUrl(row.url) ?? row.url;
    if (known.has(id) || scan.submittedIds.has(id)) continue;
    const deadline = row.deadline instanceof Date ? row.deadline : new Date(row.deadline);
    if (Number.isNaN(deadline.getTime()) || deadline.getTime() > now.getTime()) continue;
    const maxAgeDays = parseStudentHours(row.studentTime || '') <= 0 ? MAX_AGE_ZERO_TIME_DAYS : MAX_AGE_DAYS;
    if (now.getTime() - deadline.getTime() > maxAgeDays * 24 * 60 * 60 * 1000) continue;
    known.add(id);
    missing.push({ title: row.title, hold: row.hold, deadline, deadlineText: row.deadlineText, url: row.url });
  }
  return { missing, submittedIds: scan.submittedIds };
}

/**
 * Fetch assignment scan from OpgaverElev.aspx with a single GET.
 *
 * We deliberately do NOT post back to untick Lectio's "Vis kun aktuelle"
 * filter here: this runs automatically on the forside, and flipping the
 * student's Lectio filter is something only they should do (it's a real
 * postback against their account). Missing assignments that the default
 * filter hides are filled in from the Opgaver page's cached full list when
 * the student has opened it recently.
 *
 * Results are cached per page load — safe to call from multiple components.
 */
export function fetchOpgaverScan(schoolId: string): Promise<OpgaverScan> {
  const existing = _cachedPromiseBySchool.get(schoolId);
  if (existing) return existing;

  const request = (async (): Promise<OpgaverScan> => {
    try {
      const pageUrl = `${window.location.origin}/lectio/${schoolId}/OpgaverElev.aspx`;
      const resp = await lectioFetch(pageUrl, { credentials: 'include', lane: 'page' });
      if (!resp.ok) return { missing: [], submittedIds: new Set() };

      const html = await resp.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      // Another skoleår is selected in the Lectio session: its list is last
      // year's work. Fall back to the (current-year) cached list only.
      if (isOtherSchoolYearSelected(doc)) {
        return mergeCachedMissing({ missing: [], submittedIds: new Set() }, getCachedOpgaver(schoolId));
      }
      return mergeCachedMissing(parseScanFromDoc(doc), getCachedOpgaver(schoolId));
    } catch {
      return { missing: [], submittedIds: new Set() };
    }
  })();

  _cachedPromiseBySchool.set(schoolId, request);
  return request;
}

/** Backwards-compatible wrapper returning only missing assignments. */
export async function fetchMissingOpgaver(schoolId: string): Promise<MissingOpgave[]> {
  return (await fetchOpgaverScan(schoolId)).missing;
}
