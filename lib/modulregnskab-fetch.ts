import { lectioFetch } from '@/lib/lectio-fetch';
export interface ModulregnskabRow {
  kind: 'hold' | 'uden-kreditering' | 'teacher' | 'unknown';
  label: string;
  undervisningAfholdt: number | null;
  undervisningPlanlagt: number | null;
  andenAfholdt: number | null;
  andenPlanlagt: number | null;
  total: number | null;
  norm: number | null;
  afvigelse: string;
}

export interface ModulregnskabData {
  holdelementId: string;
  holdName: string;
  holdRow: ModulregnskabRow | null;
  breakdown: ModulregnskabRow[];
}

export interface HoldListing {
  holdelementId: string;
  holdName: string;
}

const STUDIEPLAN_CACHE_PREFIX = 'bl-modulregnskab-hold-list-v1';
// v2: v1 rows were read by column position, which shifted at schools with other columns.
const MODULREGNSKAB_CACHE_PREFIX = 'bl-modulregnskab-data-v2';

export const MODULREGNSKAB_FRESH_MS = 1000 * 60 * 60 * 24;

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

function readEntry<T>(key: string): CacheEntry<T> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.fetchedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeEntry<T>(key: string, value: T): void {
  try {
    const envelope: CacheEntry<T> = { value, fetchedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(envelope));
  } catch {
    /* ignore quota errors */
  }
}

/** First number in a cell ("56", "5,4", "56 / 56" → 56). Null for empty or non-numeric text. */
function toNumber(text: string): number | null {
  const match = text.replace(/−/g, '-').match(/-?\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0].replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function cellText(cell: Element): string {
  return (cell.textContent ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

type ColumnKey =
  | 'label'
  | 'undervisningAfholdt'
  | 'undervisningPlanlagt'
  | 'andenAfholdt'
  | 'andenPlanlagt'
  | 'total'
  | 'norm'
  | 'afvigelse';

/** The layout every school had until now; only used when the header can't be read. */
const LEGACY_COLUMNS: ColumnKey[] = [
  'label',
  'undervisningAfholdt',
  'undervisningPlanlagt',
  'andenAfholdt',
  'andenPlanlagt',
  'total',
  'norm',
  'afvigelse',
];

function spanOf(cell: Element, attr: 'colspan' | 'rowspan'): number {
  const n = Number(cell.getAttribute(attr) ?? '1');
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 50) : 1;
}

/**
 * Lay the `<th>` rows out on a grid (rowspan/colspan aware) and return one
 * combined label per column, top to bottom: "Undervisning Afholdt",
 * "Anden aktivitet Planlagt", "Holdnorm / Lærernorm", …
 */
function headerLabels(headerRows: HTMLTableRowElement[]): string[] {
  const grid: string[][] = [];
  headerRows.forEach((row, r) => {
    grid[r] ??= [];
    let col = 0;
    for (const cell of Array.from(row.children)) {
      if (cell.tagName.toLowerCase() !== 'th' && cell.tagName.toLowerCase() !== 'td') continue;
      while (grid[r][col] !== undefined) col++;
      const text = cellText(cell);
      const rs = spanOf(cell, 'rowspan');
      const cs = spanOf(cell, 'colspan');
      for (let dr = 0; dr < rs; dr++) {
        const target = (grid[r + dr] ??= []);
        for (let dc = 0; dc < cs; dc++) target[col + dc] = text;
      }
      col += cs;
    }
  });
  const width = Math.max(0, ...grid.map((row) => row.length));
  const labels: string[] = [];
  for (let c = 0; c < width; c++) {
    const parts: string[] = [];
    for (const row of grid) {
      const text = row[c] ?? '';
      if (text && parts[parts.length - 1] !== text) parts.push(text);
    }
    labels.push(parts.join(' '));
  }
  return labels;
}

function classifyHeader(label: string): ColumnKey | null {
  const v = label.toLowerCase();
  if (v.includes('afvigelse')) return 'afvigelse';
  if (v.includes('norm')) return 'norm';
  if (v.includes('total') || v.includes('i alt')) return 'total';
  const held = v.includes('afholdt');
  const planned = v.includes('planlagt');
  if (v.includes('anden')) {
    if (held) return 'andenAfholdt';
    if (planned) return 'andenPlanlagt';
    return null;
  }
  if (held) return 'undervisningAfholdt';
  if (planned) return 'undervisningPlanlagt';
  if (v.includes('holdelement') || v === 'hold' || v.includes('navn') || v.includes('lærer')) return 'label';
  return null;
}

/**
 * Column index per field, by header text (never by position: a school with an
 * extra or missing column would otherwise shift every value). Null when the
 * header doesn't name the columns we need.
 */
export function resolveModulregnskabColumns(headerRows: HTMLTableRowElement[]): Partial<Record<ColumnKey, number>> | null {
  const labels = headerLabels(headerRows);
  const columns: Partial<Record<ColumnKey, number>> = {};
  labels.forEach((label, index) => {
    const key = classifyHeader(label);
    if (key && columns[key] === undefined) columns[key] = index;
  });
  if (columns.afvigelse === undefined && columns.total === undefined) return null;
  columns.label ??= 0;
  return columns;
}

/** Data cells with colspans repeated so indices line up with the header grid. */
function expandedCells(row: HTMLTableRowElement): Element[] {
  const out: Element[] = [];
  for (const cell of Array.from(row.children)) {
    if (cell.tagName.toLowerCase() !== 'td') continue;
    const span = spanOf(cell, 'colspan');
    for (let i = 0; i < span; i++) out.push(cell);
  }
  return out;
}

function isIndented(cell: Element): boolean {
  if (cell.querySelector('.IndentedBlock, .indentedblock, .ls-indent')) return true;
  const style = (cell.querySelector('div, span')?.getAttribute('style') ?? '').toLowerCase();
  return /(padding|margin)-left\s*:\s*[1-9]/.test(style);
}

function classifyRow(firstCell: Element, label: string): ModulregnskabRow['kind'] {
  const italicText = firstCell.querySelector('i, em')?.textContent?.trim().toLowerCase() ?? '';
  const uncredited = italicText.includes('uden lærerkreditering') || label.toLowerCase().includes('uden lærerkreditering');
  if (uncredited) return 'uden-kreditering';
  return isIndented(firstCell) ? 'teacher' : 'hold';
}

export function parseModulregnskab(
  html: string,
  holdelementId: string,
): ModulregnskabData | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return parseModulregnskabDocument(doc, holdelementId);
}

export function parseModulregnskabDocument(doc: Document, holdelementId: string): ModulregnskabData {
  const title = doc.querySelector('#s_m_HeaderContent_MainTitle')?.textContent?.trim() ?? '';
  const holdName = title.replace(/^Holdet\s+/i, '').replace(/\s*-\s*Modulregnskab.*$/i, '').trim() || holdelementId;

  const table = doc.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_afholdtelektionertbl, table[id$="afholdtelektionertbl"]',
  );
  if (!table) {
    return { holdelementId, holdName, holdRow: null, breakdown: [] };
  }

  const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tr'));
  const headerRows = rows.filter((r) => {
    const cells = Array.from(r.children).filter((c) => /^t[hd]$/i.test(c.tagName));
    return cells.length > 0 && cells.every((c) => c.tagName.toLowerCase() === 'th');
  });
  const columns = resolveModulregnskabColumns(headerRows);

  let holdRow: ModulregnskabRow | null = null;
  const breakdown: ModulregnskabRow[] = [];

  for (const row of rows) {
    if (headerRows.includes(row)) continue;
    const cells = expandedCells(row);
    if (cells.length === 0) continue;

    let read: (key: ColumnKey) => string;
    if (columns) {
      read = (key) => {
        const index = columns[key];
        return index === undefined || index >= cells.length ? '' : cellText(cells[index]);
      };
    } else {
      // Unreadable header: only trust rows shaped exactly like the classic layout.
      if (cells.length !== LEGACY_COLUMNS.length) continue;
      read = (key) => cellText(cells[LEGACY_COLUMNS.indexOf(key)]);
    }

    const labelCell = cells[columns?.label ?? 0] ?? cells[0];
    const label = cellText(labelCell);
    if (!label) continue;
    const kind = classifyRow(labelCell, label);
    const record: ModulregnskabRow = {
      kind,
      label,
      undervisningAfholdt: toNumber(read('undervisningAfholdt')),
      undervisningPlanlagt: toNumber(read('undervisningPlanlagt')),
      andenAfholdt: toNumber(read('andenAfholdt')),
      andenPlanlagt: toNumber(read('andenPlanlagt')),
      total: toNumber(read('total')),
      norm: toNumber(read('norm')),
      afvigelse: read('afvigelse'),
    };
    if (kind === 'hold') {
      // The hold total is the first non-indented row; anything after it is not.
      if (!holdRow) holdRow = record;
      else breakdown.push({ ...record, kind: 'unknown' });
    } else {
      breakdown.push(record);
    }
  }

  return { holdelementId, holdName, holdRow, breakdown };
}

/** "5,4%", "-12,5 %", "−3%" → number. Null when the text holds no percentage. */
export function parsePercentText(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.replace(/−/g, '-').replace(/\s+/g, '').match(/^([+-]?\d+(?:[.,]\d+)?)%?$/);
  if (!match) return null;
  const n = Number(match[1].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export type AfvigelseStatus =
  /** A real deviation from a real norm. */
  | 'ok'
  /** The hold has no norm (missing or 0): a percentage would be meaningless. */
  | 'no-norm'
  /** No modules held or planned yet: Lectio would say −100 %. */
  | 'no-modules'
  /** Nothing usable in the row. */
  | 'no-data';

export interface AfvigelseInfo {
  value: number | null;
  status: AfvigelseStatus;
}

/**
 * The deviation to show for a hold total row. Lectio's own percentage wins,
 * but only when there is a norm to deviate from: schools that don't enter a
 * holdnorm get a meaningless 100 % from Lectio for every hold.
 */
export function afvigelseInfo(row: ModulregnskabRow | null | undefined): AfvigelseInfo {
  if (!row) return { value: null, status: 'no-data' };
  if (row.norm === null || row.norm <= 0) return { value: null, status: 'no-norm' };
  const held = (row.undervisningAfholdt ?? 0) + (row.andenAfholdt ?? 0);
  const planned = (row.undervisningPlanlagt ?? 0) + (row.andenPlanlagt ?? 0);
  const total = row.total ?? (held + planned);
  if (total <= 0) return { value: null, status: 'no-modules' };
  const fromLectio = parsePercentText(row.afvigelse);
  if (fromLectio !== null) return { value: fromLectio, status: 'ok' };
  return { value: ((total - row.norm) / row.norm) * 100, status: 'ok' };
}

export async function fetchHoldListFromStudieplan(schoolId: string): Promise<HoldListing[]> {
  const url = new URL(`/lectio/${schoolId}/studieplan.aspx`, window.location.origin).href;
  const response = await lectioFetch(url, { credentials: 'include', lane: 'page' });
  if (!response.ok) throw new Error(`Kunne ikke hente studieplan (${response.status})`);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const seen = new Map<string, string>();
  const anchors = doc.querySelectorAll<HTMLAnchorElement>('a[href*="holdelementid="]');
  anchors.forEach((a) => {
    const href = a.getAttribute('href') ?? '';
    const match = href.match(/holdelementid=(\d+)/i);
    if (!match) return;
    const id = match[1];
    const name = a.textContent?.trim() ?? '';
    if (!name) return;
    if (!seen.has(id)) seen.set(id, name);
  });

  const listings: HoldListing[] = Array.from(seen.entries()).map(([holdelementId, holdName]) => ({
    holdelementId,
    holdName,
  }));

  writeEntry(`${STUDIEPLAN_CACHE_PREFIX}:${schoolId}`, listings);
  return listings;
}

export async function fetchModulregnskab(
  schoolId: string,
  holdelementId: string,
): Promise<ModulregnskabData> {
  const url = new URL(
    `/lectio/${schoolId}/subnav/modulregnskab.aspx?holdelementid=${holdelementId}`,
    window.location.origin,
  ).href;
  const response = await lectioFetch(url, { credentials: 'include', lane: 'page' });
  if (!response.ok) throw new Error(`Kunne ikke hente modulregnskab (${response.status})`);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const parsed = parseModulregnskabDocument(doc, holdelementId);
  // A login or error page has no table: show "no data" now, but never cache it
  // for a day as if the hold had no modulregnskab.
  if (doc.querySelector('table[id$="afholdtelektionertbl"]')) {
    writeEntry(`${MODULREGNSKAB_CACHE_PREFIX}:${schoolId}:${holdelementId}`, parsed);
  }
  return parsed;
}

export async function fetchAllModulregnskaber(
  schoolId: string,
): Promise<{ listings: HoldListing[]; data: ModulregnskabData[] }> {
  const listings = await fetchHoldListFromStudieplan(schoolId);
  const results = await Promise.all(
    listings.map(async (l) => {
      try {
        const data = await fetchModulregnskab(schoolId, l.holdelementId);
        return { ...data, holdName: data.holdName || l.holdName };
      } catch {
        return {
          holdelementId: l.holdelementId,
          holdName: l.holdName,
          holdRow: null,
          breakdown: [],
        } satisfies ModulregnskabData;
      }
    }),
  );
  return { listings, data: results };
}

export interface CachedModulregnskaber {
  data: ModulregnskabData[];
  fetchedAt: number;
  complete: boolean;
}

export function getCachedAllModulregnskaber(schoolId: string): CachedModulregnskaber | null {
  const listEntry = readEntry<HoldListing[]>(`${STUDIEPLAN_CACHE_PREFIX}:${schoolId}`);
  if (!listEntry || !Array.isArray(listEntry.value) || listEntry.value.length === 0) return null;

  const data: ModulregnskabData[] = [];
  let oldest = listEntry.fetchedAt;
  let complete = true;
  for (const l of listEntry.value) {
    const entry = readEntry<ModulregnskabData>(
      `${MODULREGNSKAB_CACHE_PREFIX}:${schoolId}:${l.holdelementId}`,
    );
    if (entry) {
      data.push({ ...entry.value, holdName: entry.value.holdName || l.holdName });
      if (entry.fetchedAt < oldest) oldest = entry.fetchedAt;
    } else {
      data.push({
        holdelementId: l.holdelementId,
        holdName: l.holdName,
        holdRow: null,
        breakdown: [],
      });
      complete = false;
    }
  }
  return { data, fetchedAt: oldest, complete };
}
