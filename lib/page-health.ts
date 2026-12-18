// Parser health contracts.
//
// Every redesigned page parses Lectio's native DOM before rendering. When
// Lectio changes its markup, the parser usually doesn't throw — it silently
// returns [] or empty fields, and BetterLectio shows an empty or wrong page.
// That is worse than plain Lectio, which still shows the data.
//
// Each check below compares the parsed result with cheap, independent signals
// from the native page ("the native table has 12 data rows"). If the parser
// clearly missed content, the check fails and the injector falls back to the
// native page (see `safeInject` in entrypoints/content.tsx).
//
// Rules for writing checks:
// - Native signals should not reuse the parser's exact anchor only. Prefer a
//   second route (header text, a broader selector) so an ID rename is caught.
// - Only fail on clear evidence. An empty native page must still pass, so
//   students with no homework/messages see BetterLectio's empty state.
// - Never include personal data in reasons. Reasons are short static codes.

export type PageHealth = { ok: true } | { ok: false; reason: string };

export const HEALTHY: PageHealth = { ok: true };

export function unhealthy(reason: string): PageHealth {
  return { ok: false, reason };
}

/** Thrown by an injector when its parsed data fails the health contract. */
export class PageHealthError extends Error {
  readonly page: string;
  readonly reason: string;

  constructor(page: string, reason: string) {
    super(`BetterLectio ${page} parser health check failed: ${reason}`);
    this.name = 'PageHealthError';
    this.page = page;
    this.reason = reason;
  }
}

export function isPageHealthError(value: unknown): value is PageHealthError {
  return (
    value instanceof PageHealthError ||
    (!!value && typeof value === 'object' && (value as { name?: unknown }).name === 'PageHealthError')
  );
}

/** Throw a PageHealthError when `result` is not healthy. */
export function assertPageHealth(page: string, result: PageHealth): void {
  if (!result.ok) throw new PageHealthError(page, result.reason);
}

// ── Native DOM signals ──────────────────────────────────────────────────

import { headerMatches, type HeaderSpec } from './header-match';

type Root = Document | Element;

/** Rows that belong to `table` itself (not to a nested table). */
export function ownRows(table: Element): Element[] {
  return Array.from(table.querySelectorAll('tr')).filter(
    (row) => row.closest('table') === table,
  );
}

function isHeaderRow(row: Element): boolean {
  const cells = Array.from(row.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
  return cells.length > 0 && cells.every((c) => c.tagName === 'TH');
}

/**
 * Number of data rows in a table: rows that aren't pure header rows and have
 * at least `minFilledCells` cells with text.
 */
export function dataRowCount(table: Element | null | undefined, minFilledCells = 2): number {
  if (!table) return 0;
  let count = 0;
  for (const row of ownRows(table)) {
    if (isHeaderRow(row)) continue;
    const filled = Array.from(row.children).filter(
      (c) => (c.tagName === 'TD' || c.tagName === 'TH') && (c.textContent || '').trim().length > 0,
    ).length;
    if (filled >= minFilledCells) count++;
  }
  return count;
}

/**
 * Tables whose header row has a cell that exactly equals each wanted header
 * (case/space-insensitive, see `lib/header-match.ts`). Exact, not substring:
 * "Karakter" must never match "Karaktertype". A header given as a list
 * accepts any of its exact alternatives.
 */
export function findTablesByHeaders(root: Root, headers: readonly HeaderSpec[]): Element[] {
  return Array.from(root.querySelectorAll('table')).filter((table) => {
    const headerRow = ownRows(table).find((row) => row.querySelector('th'));
    if (!headerRow) return false;
    const labels = Array.from(headerRow.querySelectorAll('th')).map((th) => th.textContent);
    return headers.every((wanted) => labels.some((label) => headerMatches(label, wanted)));
  });
}

function byId(root: Root, id: string): Element | null {
  const doc = (root as Document).getElementById ? (root as Document) : null;
  return doc ? doc.getElementById(id) : root.querySelector(`#${id}`);
}

interface NativeRowsOptions {
  ids?: string[];
  headers?: readonly HeaderSpec[];
  minFilledCells?: number;
}

/** Max data-row count among tables found by ID or by header text. */
export function nativeTableRows(root: Root, opts: NativeRowsOptions): number {
  const tables: Element[] = [];
  for (const id of opts.ids ?? []) {
    const el = byId(root, id);
    if (el) tables.push(el.tagName === 'TABLE' ? el : el.querySelector('table') ?? el);
  }
  if (opts.headers?.length) tables.push(...findTablesByHeaders(root, opts.headers));
  let max = 0;
  for (const table of tables) max = Math.max(max, dataRowCount(table, opts.minFilledCells ?? 2));
  return max;
}

/**
 * Compare parsed item count with the native count. Fails when the native page
 * clearly has content and the parser got nothing, or got less than half of a
 * reasonably sized list.
 */
export function coverage(what: string, parsed: number, native: number): PageHealth {
  if (native > 0 && parsed === 0) return unhealthy(`${what}_empty`);
  if (native >= 4 && parsed < native * 0.5) return unhealthy(`${what}_partial`);
  return HEALTHY;
}

function isValidDate(value: unknown): boolean {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function firstFailure(...results: PageHealth[]): PageHealth {
  return results.find((r) => !r.ok) ?? HEALTHY;
}

// ── Page contracts ──────────────────────────────────────────────────────

export function checkLektier(
  root: Root,
  entries: Array<{ date: Date; activityUrl: string }>,
): PageHealth {
  const rowsWithBricks = new Set<Element>();
  for (const brick of Array.from(root.querySelectorAll('table a.s2skemabrik'))) {
    const row = brick.closest('tr');
    if (row) rowsWithBricks.add(row);
  }
  const native = Math.max(
    rowsWithBricks.size,
    nativeTableRows(root, {
      ids: ['s_m_Content_Content_MaterialLektieOverblikGV'],
      // Lectio 2026 labels the column "Note & Lektier"; older pages said "Lektier".
      headers: ['dato', 'aktivitet', ['note & lektier', 'lektier']],
    }),
  );
  return firstFailure(
    coverage('lektier', entries.length, native),
    entries.every((e) => isValidDate(e.date)) ? HEALTHY : unhealthy('lektier_invalid_date'),
  );
}

export function checkOpgaver(
  root: Root,
  entries: Array<{ title: string; deadline: Date }>,
): PageHealth {
  const native = nativeTableRows(root, {
    ids: ['s_m_Content_Content_ExerciseGV'],
    headers: ['opgavetitel', 'frist'],
    minFilledCells: 3,
  });
  const invalid = entries.filter((e) => !e.title || !isValidDate(e.deadline)).length;
  return firstFailure(
    coverage('opgaver', entries.length, native),
    entries.length > 0 && invalid > entries.length / 2 ? unhealthy('opgaver_fields_missing') : HEALTHY,
  );
}

export function checkKarakterer(
  root: Root,
  data: { columns: unknown[]; grades: unknown[] },
): PageHealth {
  const native = nativeTableRows(root, {
    ids: ['s_m_Content_Content_karakterView_KarakterGV'],
    headers: ['hold', 'fag', 'årskarakter'],
  });
  if (native > 0 && data.columns.length === 0) return unhealthy('karakterer_no_columns');
  return coverage('karakterer', data.grades.length, native);
}

export function checkBeskeder(
  root: Root,
  data: { threads: unknown[]; folders: unknown[] },
): PageHealth {
  const nativeThreads = nativeTableRows(root, {
    ids: ['s_m_Content_Content_threadGV_ctl00', 's_m_Content_Content_threadGV'],
    headers: ['emne', 'seneste besked'],
    minFilledCells: 3,
  });
  const nativeFolders = root.querySelectorAll('[lec-role="treeviewnodecontainer"]').length;
  return firstFailure(
    coverage('beskeder_threads', data.threads.length, nativeThreads),
    nativeFolders > 0 && data.folders.length === 0 ? unhealthy('beskeder_folders_empty') : HEALTHY,
  );
}

export function checkBeskederThread(
  root: Root,
  data: { messages: Array<{ senderName?: string }> },
): PageHealth {
  const gridRows = Array.from(root.querySelectorAll('[id="GridRowMessage"]')).filter(
    (el) => !(el.getAttribute('class') || '').includes('noprint'),
  ).length;
  const senders = root.querySelectorAll('.message-thread-message-sender').length;
  const native = Math.max(gridRows, senders);
  const noSender = data.messages.filter((m) => !m.senderName).length;
  return firstFailure(
    coverage('thread_messages', data.messages.length, native),
    data.messages.length > 0 && noSender === data.messages.length
      ? unhealthy('thread_sender_missing')
      : HEALTHY,
  );
}

export function checkMembers(root: Root, members: unknown[]): PageHealth {
  const rows = new Set<Element>();
  for (const cell of Array.from(root.querySelectorAll('td[data-lectiocontextcard]'))) {
    const card = cell.getAttribute('data-lectiocontextcard') || '';
    if (!/^[ST]/.test(card)) continue;
    const row = cell.closest('tr');
    if (row) rows.add(row);
  }
  const native = Math.max(
    rows.size,
    nativeTableRows(root, {
      ids: ['s_m_Content_Content_laerereleverpanel_alm_gv', 'm_Content_Content_laerereleverpanel_alm_gv'],
      headers: ['fornavn', 'efternavn'],
    }),
  );
  return coverage('members', members.length, native);
}

export function checkDokumenter(
  root: Root,
  data: { files: unknown[]; folders: unknown[] },
): PageHealth {
  const nativeFiles = nativeTableRows(root, {
    ids: ['s_m_Content_Content_DocumentGridView', 's_m_Content_Content_DocumentGridView_ctl00'],
  });
  const nativeFolders = root.querySelectorAll('[lec-role="treeviewnodecontainer"]').length;
  return firstFailure(
    coverage('dokumenter_files', data.files.length, nativeFiles),
    nativeFolders > 0 && data.folders.length === 0 ? unhealthy('dokumenter_folders_empty') : HEALTHY,
  );
}

export function checkProfil(
  data: {
    firstName: string;
    lastName: string;
    fullName: string;
    email: string;
    phone: string;
    address: string;
  },
): PageHealth {
  // A student's own profile always has a name. If every field is empty, the
  // parser didn't find the form at all.
  const anyField = [data.firstName, data.lastName, data.fullName, data.email, data.phone, data.address]
    .some((v) => (v || '').trim().length > 0);
  if (!anyField) return unhealthy('profil_all_fields_empty');
  if (!data.firstName && !data.lastName && !data.fullName) return unhealthy('profil_name_missing');
  return HEALTHY;
}

/**
 * Fravær combines the current page with a fetched sibling page. Only the
 * current document is checked against native signals: it is the one the
 * student would see if we fall back.
 */
export function checkFravaer(
  root: Root,
  data: { holds: unknown[]; records: unknown[]; missingReasons: unknown[] },
  isOversigt: boolean,
): PageHealth {
  if (isOversigt) {
    const native = Math.max(
      nativeTableRows(root, {
        ids: ['s_m_Content_Content_ElevUpdatePanel_FravaerOversigt_SFTabStudentAbsenceDataTable'],
        headers: ['hold', 'almindeligt fravær'],
      }),
      // Anchor-free route: every hold row links its hold through a context
      // card (data-lectiocontextcard="HE…"). Catches an id rename + header
      // rename together, even on a first visit (no was-non-empty memory yet).
      contextCardTableRows(root, 'HE'),
    );
    return coverage('fravaer_holds', data.holds.length, native);
  }
  const native = nativeTableRows(root, {
    ids: ['s_m_Content_Content_FatabAbsenceFravaerGV'],
    headers: ['uge', 'aktivitet', 'registreret'],
    minFilledCells: 3,
  });
  const nativeMissing = nativeTableRows(root, {
    ids: ['s_m_Content_Content_FatabMissingAarsagerGV'],
    minFilledCells: 3,
  });
  // Lectio repeats every missing-reason row in the full registrations table,
  // but the parser keeps each registration once: rows without a reason go to
  // `missingReasons` only and are removed from `records` (see
  // parseFravaersaarsager). So `records` covers the native registration rows
  // minus the missing-reason rows. Comparing it with the full native count
  // sent every student whose missing reasons were over half of their
  // registrations back to native Lectio. If a missing row is ever absent from
  // the full table, this count is only lower, so the check only gets milder.
  const nativeRecordsOnly = Math.max(0, native - nativeMissing);
  return firstFailure(
    coverage('fravaer_records', data.records.length, nativeRecordsOnly),
    coverage('fravaer_missing_reasons', data.missingReasons.length, nativeMissing),
  );
}

/**
 * Max, over tables, of rows whose first data cell carries a context card
 * (data-lectioContextCard) whose id starts with `prefix` (HE = hold,
 * S = student, T = teacher). This is the "one row per hold/person" shape of
 * a listing table, found without relying on table ids or header text.
 *
 * Deliberately narrow, because a count that is too high would make a healthy
 * parse look partial and send the student back to plain Lectio:
 * - only the row's first cell counts (the name column of a listing),
 * - cards inside schedule bricks (.s2skemabrik / .s2brik) never count: a
 *   registration or lesson list names the hold of each module, so it has
 *   one HE card per registration, not per hold,
 * - each nested table counts its own rows only.
 * If Lectio ever adds a leading column, this returns 0 and the caller's
 * id/header signal decides alone, so a miss here is harmless.
 */
export function contextCardTableRows(root: Root, prefix: string): number {
  const want = prefix.toUpperCase();
  // Lectio writes the attribute as data-lectioContextCard. Browsers lowercase
  // attribute names, DOM shims (linkedom in tests) don't, so read both.
  const cardOf = (el: Element) =>
    el.getAttribute('data-lectiocontextcard') ?? el.getAttribute('data-lectioContextCard') ?? '';
  const perTable = new Map<Element, number>();
  for (const row of Array.from(root.querySelectorAll('tr'))) {
    const first = Array.from(row.children).find((c) => c.tagName.toUpperCase() === 'TD');
    if (!first) continue;
    const hit = [first, ...Array.from(first.querySelectorAll('a, span'))].some(
      (el) =>
        el.closest('tr') === row &&
        !el.closest('.s2skemabrik, .s2brik') &&
        cardOf(el).toUpperCase().startsWith(want),
    );
    if (!hit) continue;
    const table = row.closest('table');
    if (table) perTable.set(table, (perTable.get(table) ?? 0) + 1);
  }
  let max = 0;
  for (const rows of perTable.values()) max = Math.max(max, rows);
  return max;
}

const FORSIDE_ISLANDS = {
  aktuel: 's_m_Content_Content_AktuelInformationIsland_pa',
  lektier: 's_m_Content_Content_LektierIsland_pa',
  opgaver: 's_m_Content_Content_ElevOpgaveAfleveringerIsland_pa',
  beskeder: 's_m_Content_Content_kommIsland_pa',
} as const;

function islandRowsWithLinks(root: Root, id: string): number {
  const island = byId(root, id);
  if (!island) return 0;
  return Array.from(island.querySelectorAll('tr')).filter((row) => !!row.querySelector('a[href]')).length;
}

export function checkForside(
  root: Root,
  parsed: { aktuelInfo: unknown[]; lektier: unknown[]; opgaver: unknown[]; beskeder: unknown[] },
): PageHealth {
  // Aktuel information rows have no links; real entries carry a priority
  // bullet icon, while an empty-state row does not.
  const aktuelIsland = byId(root, FORSIDE_ISLANDS.aktuel);
  const nativeAktuel = aktuelIsland
    ? aktuelIsland.querySelectorAll('td[class*="bullit"], td.infoCol').length
    : 0;
  return firstFailure(
    coverage('forside_aktuel', parsed.aktuelInfo.length, nativeAktuel),
    coverage('forside_lektier', parsed.lektier.length, islandRowsWithLinks(root, FORSIDE_ISLANDS.lektier)),
    coverage('forside_opgaver', parsed.opgaver.length, islandRowsWithLinks(root, FORSIDE_ISLANDS.opgaver)),
    coverage('forside_beskeder', parsed.beskeder.length, islandRowsWithLinks(root, FORSIDE_ISLANDS.beskeder)),
  );
}
