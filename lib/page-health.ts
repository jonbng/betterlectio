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
//
// Every failure is structured: `check` (what was compared, e.g.
// "fravaer_records"), `kind` (how it failed) and `nativeRows` (the native
// count it was compared with, null when no count applies). `reason` is the
// legacy flat code that telemetry, the admin school-health page and remote
// kill-switch keys already use. It is always `${check}_${kind}`, except for
// the two field-shape codes in LEGACY_REASONS, which keep their old spelling.
// The corpus contract test (tools/corpus/contracts.test.ts) runs every check
// against every fixture and against mutated copies of them.

/** How a contract failed. Shared with `parser_run` telemetry (schema 2). */
export type HealthKind = 'empty' | 'partial' | 'missing' | 'was_nonempty' | 'sibling_missing';

export const HEALTH_KINDS: readonly HealthKind[] = ['empty', 'partial', 'missing', 'was_nonempty', 'sibling_missing'];

export interface HealthFailure {
  ok: false;
  /** Legacy flat code, `${check}_${kind}` (see LEGACY_REASONS). Never contains personal data. */
  reason: string;
  /** What was compared, `[a-z0-9_]{1,40}`. */
  check: string;
  kind: HealthKind;
  /** Native count the parse was compared with, or null when no count applies. */
  nativeRows: number | null;
}

export type PageHealth = { ok: true } | HealthFailure;

export const HEALTHY: PageHealth = { ok: true };

/**
 * Reasons that predate the `${check}_${kind}` scheme. They are kept
 * byte-identical because remote config keys (`contract:<page>:<reason>`) and
 * dashboards match on them.
 */
export const LEGACY_REASONS: Readonly<Record<string, { check: string; kind: HealthKind }>> = {
  karakterer_no_columns: { check: 'karakterer_columns', kind: 'missing' },
  lektier_invalid_date: { check: 'lektier_date', kind: 'missing' },
};

const CHECK_RE = /^[a-z0-9_]{1,40}$/;

/** Build a failure from its parts. `reason` is `${check}_${kind}`. */
export function healthFailure(check: string, kind: HealthKind, nativeRows: number | null = null): HealthFailure {
  return { ok: false, reason: `${check}_${kind}`, check, kind, nativeRows: normaliseRows(nativeRows) };
}

function normaliseRows(rows: number | null | undefined): number | null {
  return rows == null || !Number.isFinite(rows) || rows < 0 ? null : Math.round(rows);
}

/**
 * Split a flat reason into check + kind. Legacy codes use their fixed
 * mapping; anything else is split on its longest known kind suffix. Unknown
 * shapes keep the whole reason as the check, with kind `missing`.
 */
export function splitReason(reason: string): { check: string; kind: HealthKind } {
  const legacy = LEGACY_REASONS[reason];
  if (legacy) return legacy;
  const kinds = [...HEALTH_KINDS].sort((a, b) => b.length - a.length);
  for (const kind of kinds) {
    const suffix = `_${kind}`;
    if (reason.endsWith(suffix) && reason.length > suffix.length) {
      return { check: reason.slice(0, -suffix.length), kind };
    }
  }
  return { check: reason, kind: 'missing' };
}

/**
 * Failure from a flat reason code (legacy callers). The structured fields are
 * derived with `splitReason`, so `reason` is always kept as given.
 */
export function unhealthy(reason: string, nativeRows: number | null = null): HealthFailure {
  const { check, kind } = splitReason(reason);
  return { ok: false, reason, check, kind, nativeRows: normaliseRows(nativeRows) };
}

/** True when `check` is a valid telemetry check name. */
export function isValidCheckName(check: string): boolean {
  return CHECK_RE.test(check);
}

/** Thrown by an injector when its parsed data fails the health contract. */
export class PageHealthError extends Error {
  readonly page: string;
  readonly reason: string;
  readonly check: string;
  readonly kind: HealthKind;
  readonly nativeRows: number | null;

  constructor(page: string, reason: string, detail?: { check?: string; kind?: HealthKind; nativeRows?: number | null }) {
    super(`BetterLectio ${page} parser health check failed: ${reason}`);
    this.name = 'PageHealthError';
    this.page = page;
    this.reason = reason;
    const split = splitReason(reason);
    this.check = detail?.check ?? split.check;
    this.kind = detail?.kind ?? split.kind;
    this.nativeRows = normaliseRows(detail?.nativeRows);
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
  if (!result.ok) {
    throw new PageHealthError(page, result.reason, {
      check: result.check,
      kind: result.kind,
      nativeRows: result.nativeRows,
    });
  }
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
  return Array.from(root.querySelectorAll('table')).filter((table) => tableHasHeaders(table, headers));
}

/** True when the table's first header row has every wanted header (exact). */
export function tableHasHeaders(table: Element, headers: readonly HeaderSpec[]): boolean {
  const headerRow = ownRows(table).find((row) => row.querySelector('th'));
  if (!headerRow) return false;
  const labels = Array.from(headerRow.querySelectorAll('th')).map((th) => th.textContent);
  return headers.every((wanted) => labels.some((label) => headerMatches(label, wanted)));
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
  if (native > 0 && parsed === 0) return healthFailure(what, 'empty', native);
  if (native >= 4 && parsed < native * 0.5) return healthFailure(what, 'partial', native);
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
    entries.every((e) => isValidDate(e.date)) ? HEALTHY : unhealthy('lektier_invalid_date', native),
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
    entries.length > 0 && invalid > entries.length / 2 ? healthFailure('opgaver_fields', 'missing', native) : HEALTHY,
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
  if (native > 0 && data.columns.length === 0) return unhealthy('karakterer_no_columns', native);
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
    nativeFolders > 0 && data.folders.length === 0 ? healthFailure('beskeder_folders', 'empty', nativeFolders) : HEALTHY,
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
      ? healthFailure('thread_sender', 'missing', native)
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
    nativeFolders > 0 && data.folders.length === 0 ? healthFailure('dokumenter_folders', 'empty', nativeFolders) : HEALTHY,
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
  if (!anyField) return healthFailure('profil_all_fields', 'empty');
  if (!data.firstName && !data.lastName && !data.fullName) return healthFailure('profil_name', 'missing');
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
    ids: [FRAVAER_MAIN_ID],
    headers: ['uge', 'aktivitet', 'registreret'],
    minFilledCells: 3,
  });
  const nativeMissing = missingReasonRows(root);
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

const FRAVAER_MAIN_ID = 's_m_Content_Content_FatabAbsenceFravaerGV';
const FRAVAER_MISSING_ID = 's_m_Content_Content_FatabMissingAarsagerGV';

/**
 * Data rows of the "missing reasons" table. By id; if the id is gone, by
 * header shape: the missing table has Uge/Aktivitet/Bemærkning like the full
 * registrations table, but no "Registreret" column. The full table (by id or
 * by that header) is never counted, so a renamed missing table can't make
 * the parser's silently empty `missingReasons` look healthy.
 */
function missingReasonRows(root: Root): number {
  const byIdTable = byId(root, FRAVAER_MISSING_ID);
  if (byIdTable) return nativeTableRows(root, { ids: [FRAVAER_MISSING_ID], minFilledCells: 3 });
  const main = byId(root, FRAVAER_MAIN_ID);
  let max = 0;
  for (const table of findTablesByHeaders(root, ['uge', 'aktivitet', 'bemærkning'])) {
    if (table === main || tableHasHeaders(table, ['registreret'])) continue;
    max = Math.max(max, dataRowCount(table, 3));
  }
  return max;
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

// ── Forside ─────────────────────────────────────────────────────────────

/** Each forside card: Lectio's island wrapper and the block the parser reads. */
export const FORSIDE_CARDS = {
  aktuel: {
    island: 's_m_Content_Content_AktuelInformationIsland_pa',
    block: 's_m_Content_Content_AktuelInformationDashboardBlock',
  },
  lektier: {
    island: 's_m_Content_Content_LektierIsland_pa',
    block: 's_m_Content_Content_LektierDashBoardBlock',
  },
  opgaver: {
    island: 's_m_Content_Content_ElevOpgaveAfleveringerIsland_pa',
    block: 's_m_Content_Content_ElevOpgaveAfleveringerDBB',
  },
  beskeder: {
    island: 's_m_Content_Content_kommIsland_pa',
    block: 's_m_Content_Content_BeskederInfo',
  },
} as const;

type ForsideCard = keyof typeof FORSIDE_CARDS;

function rowsWithLinks(container: Element): number {
  return Array.from(container.querySelectorAll('tr')).filter((row) => !!row.querySelector('a[href]')).length;
}

function aktuelRows(container: Element): number {
  // Aktuel information rows have no links; real entries carry a priority
  // bullet icon, while an empty-state row does not.
  return container.querySelectorAll('td[class*="bullit"], td.infoCol').length;
}

/**
 * Lowercase id stems of each card's own containers. They survive the renames
 * we expect (`…Island_pa_v2`, `…DashBoardBlockV2`), so a renamed island of the
 * card still counts as its own in the anchor-free route.
 */
const FORSIDE_CARD_STEMS: Record<ForsideCard, readonly string[]> = {
  aktuel: ['aktuel'],
  lektier: ['lektier'],
  opgaver: ['opgave'],
  beskeder: ['komm', 'besked'],
};

/** Ids of Lectio's forside containers: islands and dashboard blocks. */
const FORSIDE_CONTAINER_ID = /island_pa|dashboardblock|dbb|beskederinfo/i;

/**
 * True when the row sits inside a forside container that belongs to something
 * else: another card, Registreringer, Skema, Hold/grupper or any island we
 * don't know. The anchor-free route must not count those rows: a Registreringer
 * bullet ("Lektioner mangler fraværsårsag") is not an Aktuel item.
 */
function inForeignForsideContainer(row: Element, card: ForsideCard): boolean {
  const stems = FORSIDE_CARD_STEMS[card];
  for (let el: Element | null = row; el; el = el.parentElement) {
    const id = el.id;
    if (!id || !FORSIDE_CONTAINER_ID.test(id)) continue;
    const lower = id.toLowerCase();
    if (!stems.some((stem) => lower.includes(stem))) return true;
  }
  return false;
}

/** Links to fravær pages belong to Registreringer, never to Aktuel. */
function linksToFravaer(row: Element): boolean {
  return Array.from(row.querySelectorAll('a[href]')).some((a) => /fravaer/i.test(a.getAttribute('href') ?? ''));
}

/**
 * Content-area rows that hold one forside item, found by what the row links
 * to rather than by any id. Only used when both the island and the block are
 * gone (an id rename, or Lectio leaving the card out), so it never
 * second-guesses a page the anchors explain. Rows in another card's (or any
 * other) forside container are skipped first.
 */
const FORSIDE_ITEM_ROWS: Record<ForsideCard, (row: Element) => boolean> = {
  aktuel: (row) => !!row.querySelector('td[class*="bullit"]') && !row.querySelector('td.timeCol') && !linksToFravaer(row),
  lektier: (row) => !!row.querySelector('a[href*="aktivitetforside"]:not(.s2skemabrik)') && !row.closest('table.s2skema'),
  opgaver: (row) => !!row.querySelector('a[href*="ElevAflevering.aspx"][href*="exerciseid="]'),
  beskeder: (row) => !!row.querySelector('a[href*="type=visbesked"]'),
};

/** Native item count for one forside card (see FORSIDE_ITEM_ROWS). */
export function forsideNativeRows(root: Root, card: ForsideCard): number {
  const { island, block } = FORSIDE_CARDS[card];
  const count = card === 'aktuel' ? aktuelRows : rowsWithLinks;
  const islandEl = byId(root, island);
  const blockEl = byId(root, block);
  if (islandEl || blockEl) {
    return Math.max(islandEl ? count(islandEl) : 0, blockEl ? count(blockEl) : 0);
  }
  const rows = new Set<Element>();
  for (const row of Array.from(contentArea(root).querySelectorAll('tr'))) {
    if (isOutsideLectioContent(row) || inForeignForsideContainer(row, card)) continue;
    if (FORSIDE_ITEM_ROWS[card](row)) rows.add(row);
  }
  return rows.size;
}

export function checkForside(
  root: Root,
  parsed: { aktuelInfo: unknown[]; lektier: unknown[]; opgaver: unknown[]; beskeder: unknown[] },
): PageHealth {
  return firstFailure(
    coverage('forside_aktuel', parsed.aktuelInfo.length, forsideNativeRows(root, 'aktuel')),
    coverage('forside_lektier', parsed.lektier.length, forsideNativeRows(root, 'lektier')),
    coverage('forside_opgaver', parsed.opgaver.length, forsideNativeRows(root, 'opgaver')),
    coverage('forside_beskeder', parsed.beskeder.length, forsideNativeRows(root, 'beskeder')),
  );
}

// ── Schedule (SkemaNy) ──────────────────────────────────────────────────

/** Lessons below this share of the native bricks on a day fail the check. */
export const SCHEDULE_MIN_DAY_COVERAGE = 0.9;

/**
 * Schedule contract. Lectio draws every lesson as an `a.s2skemabrik` inside
 * its day column (`td[data-date]`), and all-day ("Hele dagen") chips in the
 * info row cell above that column. Each day must have at least 90% as many
 * parsed lessons as native bricks, and no day may lose all of them. A
 * multi-day brick repeats in every column it covers and is parsed once per
 * day, so a healthy parse has as many lessons as bricks (or more: bricks
 * without a readable time are skipped only when the tooltip has none).
 *
 * Reasons: `skema_bricks_empty` (bricks on the page, nothing parsed),
 * `skema_day_empty` (one day lost every brick), `skema_bricks_partial` (a day
 * under 90%). `nativeRows` is the total brick count.
 */
export function checkSchedule(
  root: Root,
  parsed: ReadonlyArray<{ lesson_date?: string | null; date?: string | null }>,
): PageHealth {
  const nativePerDay = new Map<string, number>();
  for (const day of Array.from(root.querySelectorAll('td[data-date]'))) {
    const date = day.getAttribute('data-date') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    let bricks = day.querySelectorAll('a.s2skemabrik').length;
    // All-day chips sit in the info row above the grid, in the same column.
    const row = day.parentElement;
    const info = row?.previousElementSibling?.children[row ? Array.from(row.children).indexOf(day) : -1];
    if (info && (info.getAttribute('class') || '').split(/\s+/).includes('s2infoHeader')) {
      bricks += Array.from(info.querySelectorAll('a.s2skemabrik')).filter((a) =>
        (a.getAttribute('data-tooltip') || '').includes('Hele dagen'),
      ).length;
    }
    nativePerDay.set(date, (nativePerDay.get(date) ?? 0) + bricks);
  }
  const parsedPerDay = new Map<string, number>();
  for (const lesson of parsed) {
    const date = lesson.lesson_date ?? lesson.date ?? '';
    parsedPerDay.set(date, (parsedPerDay.get(date) ?? 0) + 1);
  }
  let native = 0;
  for (const n of nativePerDay.values()) native += n;
  if (native > 0 && parsed.length === 0) return healthFailure('skema_bricks', 'empty', native);
  let partial = false;
  for (const [date, n] of nativePerDay) {
    if (n === 0) continue;
    const got = parsedPerDay.get(date) ?? 0;
    if (got === 0) return healthFailure('skema_day', 'empty', native);
    if (got < n * SCHEDULE_MIN_DAY_COVERAGE) partial = true;
  }
  return partial ? healthFailure('skema_bricks', 'partial', native) : HEALTHY;
}

// ── Parser anchors ──────────────────────────────────────────────────────

/**
 * The element ids each guarded parser starts from. `parserAnchorFound` tells
 * the was-non-empty guard (lib/parser-health.ts) whether an empty parse is a
 * present-but-empty page (anchor there: trust the 0) or a page whose anchor
 * disappeared (Lectio renamed it: suspicious). Keys are guard layout keys.
 * Ids are matched exactly, except entries ending in `$`, which match an id
 * suffix like the parser does.
 */
export const PARSER_ANCHORS: Readonly<Record<string, readonly string[]>> = {
  opgaver: ['s_m_Content_Content_ExerciseGV'],
  karakterer: ['s_m_Content_Content_karakterView_KarakterGV'],
  'fravaer:oversigt': ['_SFTabStudentAbsenceDataTable$'],
  'fravaer:aarsager': ['s_m_Content_Content_FatabAbsenceFravaerGV', 's_m_Content_Content_FatabMissingAarsagerGV'],
  lektier: ['s_m_Content_Content_MaterialLektieOverblikGV'],
  beskeder: ['s_m_Content_Content_threadGV_ctl00'],
  dokumenter: ['s_m_Content_Content_DocumentGridView', 's_m_Content_Content_DocumentGridView_ctl00'],
  forside: Object.values(FORSIDE_CARDS).flatMap((card) => [card.island, card.block]),
};

/**
 * Whether any anchor of `layout` is on the page. Returns null for a layout
 * without registered anchors (the guard then cannot tell, see parser-health).
 */
export function parserAnchorFound(layout: string, root: Root): boolean | null {
  const anchors = PARSER_ANCHORS[layout];
  if (!anchors) return null;
  return anchors.some((id) =>
    id.endsWith('$') ? !!root.querySelector(`[id$="${id.slice(0, -1)}"]`) : !!byId(root, id),
  );
}

// ── Content area ────────────────────────────────────────────────────────

/** Lectio's content area (falls back to the whole root). */
export function contentArea(root: Root): Root {
  const doc = (root as Document).getElementById ? (root as Document) : null;
  return (doc ? doc.getElementById('masterContent') ?? doc.getElementById('contenttable') : null) ?? root;
}

/**
 * True for elements in Lectio's page header/subnav or in BetterLectio's own
 * UI (ids starting with `il-`, except the wrappers around Lectio's content).
 */
export function isOutsideLectioContent(el: Element): boolean {
  return !!el.closest(
    '[id^="s_m_HeaderContent"], [id^="m_HeaderContent"], [id^="il-"]:not(#il-original-content):not(#il-lectio-content)',
  );
}

// ── Fravær sibling ──────────────────────────────────────────────────────

export type SiblingStatus = 'ok' | 'missing' | 'unhealthy';

export interface SiblingHealth {
  status: SiblingStatus;
  /** Null when ok. `fravaer_sibling_missing`, or `sibling_<check>_<kind>`. */
  reason: string | null;
  /** Structured failure (check/kind/nativeRows) when not ok. */
  failure: HealthFailure | null;
}

/**
 * Check the fravær page fetched next to the current one. The combined view
 * takes holds from the oversigt page and registrations from the årsager
 * page, so a sibling that failed to load or changed its markup would show up
 * as silently missing data.
 *
 * - `doc` null (fetch failed, not OK, login page): `missing`, reason
 *   `fravaer_sibling_missing` (check `fravaer`, kind `sibling_missing`).
 * - The sibling's own contract fails: `unhealthy`, reason `sibling_` + the
 *   contract's reason (check `sibling_` + its check, same kind).
 */
export function checkFravaerSibling(
  doc: Root | null,
  data: { holds: unknown[]; records: unknown[]; missingReasons: unknown[] },
  siblingIsOversigt: boolean,
): SiblingHealth {
  if (!doc) {
    const failure = healthFailure('fravaer', 'sibling_missing');
    return { status: 'missing', reason: failure.reason, failure };
  }
  const health = checkFravaer(doc, data, siblingIsOversigt);
  if (health.ok) return { status: 'ok', reason: null, failure: null };
  const check = `sibling_${health.check}`.slice(0, 40);
  const failure: HealthFailure = { ...health, check, reason: `sibling_${health.reason}` };
  return { status: 'unhealthy', reason: failure.reason, failure };
}
