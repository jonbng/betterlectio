// ── Fravær Page Parser ─────────────────────────────────────────────────
// Parses both "Oversigt" and "Fraværsårsager" pages from Lectio DOM.
// Supports fetch-and-parse for combining data from both pages.

import { captureException } from './posthog';
import { lectioFetch } from '@/lib/lectio-fetch';
import { headerMatches } from './header-match';
import { findPostbackError, normalizeFormValue, type WriteOutcome } from './write-verify';
import { checkFravaerSibling, type SiblingStatus } from './page-health';

// ── Types ──────────────────────────────────────────────────────────────

export interface FravaerHoldEntry {
  hold: string;
  holdUrl: string;
  holdelementId: string | null;
  almPeriodePct: string;
  almPeriodeModuler: string;
  almOpgjortPct: string;
  almOpgjortModuler: string;
  almAarPct: string;
  almAarModuler: string;
  skrPeriodePct: string;
  skrPeriodeTid: string;
  skrOpgjortPct: string;
  skrOpgjortTid: string;
  skrAarPct: string;
  skrAarTid: string;
}

export interface FravaerTotals {
  almPeriodePct: string;
  almPeriodeModuler: string;
  almOpgjortPct: string;
  almOpgjortModuler: string;
  almAarPct: string;
  almAarModuler: string;
  skrPeriodePct: string;
  skrPeriodeTid: string;
  skrOpgjortPct: string;
  skrOpgjortTid: string;
  skrAarPct: string;
  skrAarTid: string;
}

interface ParsedMetric {
  pct: string;
  fraction: string;
}

interface ParsedMetricGroup {
  period: ParsedMetric;
  assessed: ParsedMetric;
  year: ParsedMetric;
}

const emptyMetric = (): ParsedMetric => ({ pct: '', fraction: '' });

function metricFromTooltip(tooltip: string, label: string): ParsedMetric | null {
  const nextLabel = '(?=Opgjort:|Periode:|For året:|$)';
  const match = tooltip.match(new RegExp(
    `${label}:\\s*(?:(\\d+(?:[.,]\\d+)?)%\\s+(\\d+(?:[.,]\\d+)?\\s*\\/\\s*\\d+(?:[.,]\\d+)?)|${nextLabel})`,
    'i',
  ));
  if (!match) return null;
  return {
    pct: match[1] ? `${match[1]}%` : '',
    fraction: match[2]?.replace(/\s+/g, '') || '',
  };
}

function metricTooltip(cells: HTMLTableCellElement[]): string {
  for (const cell of cells) {
    const titled = cell.matches('[title]') ? cell : cell.querySelector<HTMLElement>('[title]');
    const title = titled?.getAttribute('title') || '';
    if (/Opgjort:|Periode:|For året:/i.test(title)) return title;
  }
  return '';
}

function parseModernMetricGroup(
  cells: HTMLTableCellElement[],
  columnLabels: string[] = [],
): ParsedMetricGroup {
  const texts = cells.map(cell => cell.textContent?.replace(/\s+/g, ' ').trim() || '');
  const tooltip = metricTooltip(cells);
  const result: ParsedMetricGroup = {
    period: metricFromTooltip(tooltip, 'Periode') || emptyMetric(),
    assessed: metricFromTooltip(tooltip, 'Opgjort') || emptyMetric(),
    year: metricFromTooltip(tooltip, 'For året') || emptyMetric(),
  };

  const isPct = (value: string) => /^\d+(?:[.,]\d+)?\s*%$/.test(value);
  const isFraction = (value: string) => /^\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?$/.test(value);

  // Single-column group (Lectio 24.092: "Skriftligt fravær" only has "Opgjort").
  // Use the header-row label so a lone fraction lands on the right metric.
  if (cells.length === 1) {
    const label = columnLabels[0] || '';
    const target = headerMatches(label, 'opgjort')
      ? result.assessed
      : headerMatches(label, 'periode')
        ? result.period
        : headerMatches(label, 'for året')
          ? result.year
          : null;
    if (target) {
      if (!target.fraction && isFraction(texts[0])) target.fraction = texts[0].replace(/\s+/g, '');
      if (!target.pct && isPct(texts[0])) target.pct = texts[0];
      return result;
    }
  }

  // Compact: Periode fraction | Opgjort percent.
  // Expanded: Periode fraction | Periode percent | Opgjort fraction | Opgjort percent.
  if (!result.period.fraction) result.period.fraction = texts.find(isFraction) || '';
  if (!result.assessed.pct) result.assessed.pct = [...texts].reverse().find(isPct) || '';
  if (cells.length >= 4) {
    if (!result.period.pct) result.period.pct = texts.slice(0, 2).find(isPct) || '';
    if (!result.assessed.fraction) {
      result.assessed.fraction = texts.slice(2).find(isFraction) || '';
    }
  }

  return result;
}

export interface FravaerRecord {
  uge: string;
  date: string;
  /** ISO date string (yyyy-mm-dd) for filtering/sorting */
  dateISO: string;
  hold: string;
  teacher: string;
  room: string;
  module: string;
  activityUrl: string;
  activityBrikHtml: string;
  absid: string;
  fravaerPct: number;
  fravaerType: 'fravaer' | 'godskrevet';
  registreret: string;
  bemaerkning: string;
  aarsag: string;
  note: string;
  editUrl: string;
}

export interface FravaerWarning {
  dato: string;
  initialer: string;
  type: string;
  note: string;
}

export interface FravaerPeriod {
  start: string;
  end: string;
}

/**
 * Health of the fravær page fetched next to the current one (holds come from
 * the oversigt page, registrations from the årsager page). Not `ok` means the
 * data from that page is missing or suspect, so the view is partial: the UI
 * must say so instead of showing an empty list as if there were no data.
 */
export interface FravaerSiblingState {
  status: SiblingStatus;
  /** Null when ok; `fravaer_sibling_missing` or `sibling_<check>_<kind>`. Static code, no personal data. */
  reason: string | null;
  /** True when the sibling's half of the data (holds or registrations) can't be trusted. */
  partial: boolean;
}

export interface FravaerPageData {
  studentName: string;
  period: FravaerPeriod;
  holds: FravaerHoldEntry[];
  totals: FravaerTotals | null;
  records: FravaerRecord[];
  missingReasons: FravaerRecord[];
  warnings: FravaerWarning[];
  chartImageUrl: string | null;
  /** Set by the fetchers that load the sibling page; absent for current-page-only data. */
  sibling?: FravaerSiblingState;
}

// ── Oversigt Parser ────────────────────────────────────────────────────

export function parseFravaerOverview(root: Document | Element): Partial<FravaerPageData> {
  const holds: FravaerHoldEntry[] = [];
  let totals: FravaerTotals | null = null;

  // Extract student name from title
  const titleEl = root.querySelector('#s_m_HeaderContent_MainTitle');
  const studentName = titleEl?.textContent?.trim()?.replace(/\s*-\s*Fravær.*$/i, '') || '';

  // Extract period — match by ID suffix so we tolerate Lectio's UpdatePanel wrappers
  // (e.g. `s_m_Content_Content_ElevUpdatePanel_PeriodePicker_start__date_tb`).
  const startInput = root.querySelector<HTMLInputElement>(
    '[id$="_PeriodePicker_start__date_tb"]'
  );
  const endInput = root.querySelector<HTMLInputElement>(
    '[id$="_PeriodePicker_end__date_tb"]'
  );
  const period: FravaerPeriod = {
    start: startInput?.value || '',
    end: endInput?.value || '',
  };

  // Parse main absence table
  const table = root.querySelector<HTMLTableElement>(
    '[id$="_SFTabStudentAbsenceDataTable"]'
  );
  if (table) {
    const rows = Array.from(table.querySelectorAll('tr'));
    // Exact header labels, not substrings of the joined header text.
    const headerLabels = Array.from(table.querySelectorAll('th')).map(header => header.textContent);
    const isModernLayout = headerLabels.some(label => headerMatches(label, 'periode'))
      && headerLabels.some(label => headerMatches(label, 'opgjort'));
    const topGroupHeaders = Array.from(table.querySelectorAll('tr'))[0]
      ?.querySelectorAll<HTMLTableCellElement>('th') || [];
    const ordinaryColspan = Number(topGroupHeaders[1]?.getAttribute('colspan')) || 0;
    const writtenColspan = Number(topGroupHeaders[2]?.getAttribute('colspan')) || 0;
    // Per-data-column labels from the second header row (Periode / Opgjort / For året).
    const columnLabels: string[] = [];
    for (const th of Array.from(rows[1]?.querySelectorAll<HTMLTableCellElement>('th') || [])) {
      const label = th.textContent?.replace(/\s+/g, ' ').trim() || '';
      const span = Math.max(1, Number(th.getAttribute('colspan')) || 1);
      for (let i = 0; i < span; i++) columnLabels.push(label);
    }

    for (const row of rows) {
      const cells = Array.from(row.querySelectorAll<HTMLTableCellElement>('td'));
      // Lectio's table has two layouts:
      //   - Legacy 9-col: hold | almPct | almModuler | almAarPct | almAarModuler | skrPct | skrTid | skrAarPct | skrAarTid
      //   - 2026-05 5-col: hold | almPeriode(moduler) | almOpgjort% | skrPeriode(elevtid) | skrOpgjort%
      //     The newer layout groups each absence type into a "Periode" column
      //     (a `count/total` fraction — modules for almindeligt, elevtid for
      //     skriftligt) and an "Opgjort" column (the assessed year percentage).
      //     It dropped the separate "år" percent column entirely. We classify
      //     each cell by its content (% vs fraction) instead of trusting a
      //     fixed index, since Lectio keeps reshuffling these columns.
      const isLegacy = !isModernLayout && cells.length >= 9;
      // Accept any modern row with the hold cell plus every data column the
      // group headers announce (Lectio 24.092 shrank "Skriftligt fravær" to a
      // single column, so rows can have just 4 cells).
      const isModern = isModernLayout && cells.length >= 1 + Math.max(2, (ordinaryColspan + writtenColspan) || 4);
      if (!isLegacy && !isModern) continue;

      const holdCell = cells[0];
      const holdLink = holdCell.querySelector<HTMLAnchorElement>('a');
      const holdText = holdLink?.textContent?.trim() || holdCell.textContent?.trim() || '';

      // Skip "Ej hold" row
      if (holdText.toLowerCase().includes('ej hold')) continue;

      const isTotalRow = !!row.querySelector('b') && holdText.toLowerCase().includes('samlet');

      const cellTexts = cells.map(c => c.textContent?.trim() || '');

      const entry: FravaerTotals = isLegacy
        ? {
            almPeriodePct: '',
            almPeriodeModuler: '',
            almOpgjortPct: cellTexts[1],
            almOpgjortModuler: cellTexts[2],
            almAarPct: cellTexts[3],
            almAarModuler: cellTexts[4],
            skrPeriodePct: '',
            skrPeriodeTid: '',
            skrOpgjortPct: cellTexts[5],
            skrOpgjortTid: cellTexts[6],
            skrAarPct: cellTexts[7],
            skrAarTid: cellTexts[8],
          }
        : (() => {
            const dataCells = cells.slice(1);
            const ordinaryCount = ordinaryColspan || Math.floor(dataCells.length / 2);
            const writtenCount = writtenColspan || dataCells.length - ordinaryCount;
            const ordinary = parseModernMetricGroup(
              dataCells.slice(0, ordinaryCount),
              columnLabels.slice(0, ordinaryCount),
            );
            const written = parseModernMetricGroup(
              dataCells.slice(ordinaryCount, ordinaryCount + writtenCount),
              columnLabels.slice(ordinaryCount, ordinaryCount + writtenCount),
            );
            return {
              almPeriodePct: ordinary.period.pct,
              almPeriodeModuler: ordinary.period.fraction,
              almOpgjortPct: ordinary.assessed.pct,
              almOpgjortModuler: ordinary.assessed.fraction,
              almAarPct: ordinary.year.pct,
              almAarModuler: ordinary.year.fraction,
              skrPeriodePct: written.period.pct,
              skrPeriodeTid: written.period.fraction,
              skrOpgjortPct: written.assessed.pct,
              skrOpgjortTid: written.assessed.fraction,
              skrAarPct: written.year.pct,
              skrAarTid: written.year.fraction,
            };
          })();

      if (isTotalRow) {
        totals = entry;
      } else {
        const holdUrl = holdLink?.getAttribute('href') || '';
        const contextCard = holdLink?.getAttribute('data-lectioContextCard') ||
          holdLink?.getAttribute('data-lectiocontextcard') || '';
        const holdelementMatch = holdUrl.match(/holdelementid=(\d+)/i);
        const holdelementId = holdelementMatch?.[1] || contextCard.replace(/^HE/, '') || null;

        holds.push({
          hold: holdText,
          holdUrl,
          holdelementId,
          ...entry,
        });
      }
    }

    // Lectio's visible summary island is its authoritative assessed total.
    const summary = root.querySelector('[id$="_FravaerSamlet_Samletfravaer_pa"]');
    const summaryValues = Array.from(summary?.querySelectorAll('.title-large') || [])
      .map(value => value.textContent?.trim() || '');
    if (totals && summaryValues.length >= 2) {
      totals.almOpgjortPct = summaryValues[0];
      totals.skrOpgjortPct = summaryValues[1];
    }
  }

  // Chart image
  const chartImg = root.querySelector<HTMLImageElement>(
    '[id$="_SFTabAbsenceimg"]'
  );
  const chartImageUrl = chartImg?.getAttribute('src') || null;

  // Warnings (Bemærkninger)
  const warnings: FravaerWarning[] = [];
  const warningTable = root.querySelector<HTMLTableElement>(
    '[id$="_SFTabWarningGV"]'
  );
  if (warningTable && !warningTable.querySelector('.noRecord')) {
    const warnRows = Array.from(warningTable.querySelectorAll('tr'));
    for (const row of warnRows) {
      const wCells = Array.from(row.querySelectorAll('td'));
      if (wCells.length >= 3) {
        warnings.push({
          dato: wCells[0].textContent?.trim() || '',
          initialer: wCells[1]?.textContent?.trim() || '',
          type: wCells[2]?.textContent?.trim() || '',
          note: wCells[3]?.textContent?.trim() || '',
        });
      }
    }
  }

  return { studentName, period, holds, totals, chartImageUrl, warnings };
}

// ── Fraværsårsager Parser ──────────────────────────────────────────────

export function absenceRecordKey(record: FravaerRecord): string {
  const registrationId = record.editUrl.match(/[?&]id=([^&#]+)/i)?.[1];
  return registrationId || record.editUrl || record.absid ||
    `${record.dateISO}|${record.module}|${record.hold}`;
}

export function parseFravaersaarsager(root: Document | Element): {
  records: FravaerRecord[];
  missingReasons: FravaerRecord[];
  totals?: Partial<FravaerTotals>;
} {
  const records: FravaerRecord[] = [];
  const missingReasons: FravaerRecord[] = [];

  // Parse "Samlet fravær" summary if on this page
  let totals: Partial<FravaerTotals> | undefined;
  const almSpan = root.querySelector('#s_m_Content_Content_FremmoedeFravaer');
  const skrSpan = root.querySelector('#s_m_Content_Content_SkriftligFravaer');
  if (almSpan || skrSpan) {
    totals = {
      almPeriodePct: '',
      almPeriodeModuler: '',
      almOpgjortPct: almSpan?.textContent?.trim() || '',
      almOpgjortModuler: '',
      almAarPct: '',
      almAarModuler: '',
      skrPeriodePct: '',
      skrPeriodeTid: '',
      skrOpgjortPct: skrSpan?.textContent?.trim() || '',
      skrOpgjortTid: '',
      skrAarPct: '',
      skrAarTid: '',
    };
  }

  // Parse missing reasons table
  const missingTable = root.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_FatabMissingAarsagerGV'
  );
  if (missingTable && !missingTable.querySelector('.noRecord')) {
    parseRecordTable(missingTable, missingReasons);
  }

  // Parse main records table
  const recordsTable = root.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_FatabAbsenceFravaerGV'
  );
  if (recordsTable) {
    parseRecordTable(recordsTable, records);
  }

  // Lectio repeats every missing-reason row in the complete registrations
  // table. Keep it in the actionable missing list only, keyed by the edit
  // endpoint's stable registration id rather than the lesson activity id.
  const missingKeys = new Set(missingReasons.map(absenceRecordKey));
  return {
    records: records.filter(record => !missingKeys.has(absenceRecordKey(record))),
    missingReasons,
    totals,
  };
}

function parseRecordTable(table: HTMLTableElement, out: FravaerRecord[]) {
  const isMissingReasonsTable = table.id.includes('FatabMissingAarsagerGV');
  const rows = Array.from(table.querySelectorAll('tr'));

  for (const row of rows) {
    // Skip header rows
    if (row.querySelector('th')) continue;

    const desktopCells = Array.from(
      row.querySelectorAll<HTMLTableCellElement>('td')
    ).filter(td => !td.classList.contains('OnlyMobile'));

    // Anchor on the activity brick and the edit link rather than fixed indices.
    // Lectio's 2026 layout dropped the standalone "type" (Godskrevet) column and
    // merged it into the Fravær cell, so every column after Fravær shifted left
    // by one. Mapping by content keeps us robust to that and to future shuffles.
    // Column order (desktop): Uge | Aktivitet | Fravær | Registreret | Bemærkning | Fraværsårsag | (edit).
    // The missing-årsag table is shorter: Uge | Aktivitet | Fravær | Bemærkning | (edit).
    const activityCell = desktopCells.find(c => c.querySelector('a.s2skemabrik'));
    const editCell = [...desktopCells].reverse().find(c =>
      c.querySelector('a[href*="fravaer_aarsag"]')
    );
    if (!activityCell || !editCell) continue;

    const activityIdx = desktopCells.indexOf(activityCell);
    const editIdx = desktopCells.indexOf(editCell);

    const uge = desktopCells[0]?.textContent?.trim() || '';

    const activityLink = activityCell?.querySelector<HTMLAnchorElement>('a.s2skemabrik');
    const activityUrl = activityLink?.getAttribute('href') || '';
    const activityBrikHtml = activityLink?.outerHTML || '';

    // Extract date and details from brik content
    const brikContent = activityLink?.querySelector('.s2skemabrikcontent.OnlyDesktop');
    const brikText = brikContent?.textContent?.replace(/\s+/g, ' ').trim() || '';

    // Parse "on 17/9 3. modul - 1g3 da • GS • Lokale"
    const dateMatch = brikText.match(/^(\w+\s+\d+\/\d+)\s*/);
    const date = dateMatch?.[1] || '';

    // Extract full date from tooltip. For lessons without a title the tooltip
    // starts with `17/9-2025 12:25 til 14:05`, but when the lesson has a title
    // (or `Ændret!` banner) the date appears on a later line. Match anywhere
    // and require the trailing `HH:MM til` so we don't accidentally pick up
    // some other date that might appear in the body (e.g. lektier).
    const tooltip = activityLink?.getAttribute('data-tooltip') || '';
    const fullDateMatch = tooltip.match(/(\d{1,2})\/(\d{1,2})-(\d{4})\s+\d{1,2}:\d{2}\s+til\b/);
    let dateISO = '';
    if (fullDateMatch) {
      const [, dd, mm, yyyy] = fullDateMatch;
      dateISO = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }

    // Extract hold from context card span
    const holdSpan = activityLink?.querySelector<HTMLElement>(
      'span[data-lectioContextCard^="HE"], span[data-lectiocontextcard^="HE"]'
    );
    const hold = holdSpan?.textContent?.trim() || '';

    // Extract teacher
    const teacherSpan = activityLink?.querySelector<HTMLElement>(
      'span[data-lectioContextCard^="T"], span[data-lectiocontextcard^="T"]'
    );
    const teacher = teacherSpan?.textContent?.trim() || '';

    // Module from brik text
    const moduleMatch = brikText.match(/(\d+)\.\s*modul/i);
    const module = moduleMatch ? `${moduleMatch[1]}. modul` : '';

    // Room — last part after last bullet
    const parts = brikText.split('\u2022').map(s => s.trim());
    const room = parts.length >= 3 ? parts[parts.length - 1] : '';

    // Absid from data-brikid
    const brikId = activityLink?.getAttribute('data-brikid') || '';
    const absid = brikId.replace(/^ABS/, '');

    // Fravær cell (right after the activity). Lectio now renders the type and
    // percentage together as "Fravær 100%" / "Godskrevet 100%", so pull the
    // number out with a regex and detect godskrevet from the text (the old
    // ok.gif image column is gone).
    const fravaerCell = desktopCells[activityIdx + 1];
    const fravaerText = fravaerCell?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const pctMatch = fravaerText.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const fravaerPct = pctMatch ? parseFloat(pctMatch[1].replace(',', '.')) : 0;
    const hasGodskrevet =
      /godskrevet/i.test(fravaerText) || !!fravaerCell?.querySelector('img[src*="ok.gif"]');
    const fravaerType: 'fravaer' | 'godskrevet' = hasGodskrevet ? 'godskrevet' : 'fravaer';

    // Columns between Fravær and the edit link. For the main table these are
    // [Registreret, Bemærkning, Fraværsårsag]; the missing-årsag table only has
    // [Bemærkning] (and årsag is, by definition, absent).
    const middleCells = desktopCells.slice(activityIdx + 2, editIdx);

    let registreret = '';
    let bemaerkning = '';
    let aarsag = '';
    let note = '';
    if (isMissingReasonsTable) {
      bemaerkning = middleCells[0]?.textContent?.trim() || '';
    } else {
      registreret = middleCells[0]?.textContent?.trim() || '';
      bemaerkning = middleCells[1]?.textContent?.trim() || '';
      const aarsagCell = middleCells[2];
      if (aarsagCell) {
        const aarsagParts = aarsagCell.innerHTML.split(/<br\s*\/?>/i);
        aarsag = aarsagParts[0]?.replace(/<[^>]*>/g, '').trim() || '';
        note = aarsagParts.slice(1).join(' ').replace(/<[^>]*>/g, '').trim() || '';
      }
    }

    const editLink = editCell?.querySelector<HTMLAnchorElement>('a[href*="fravaer_aarsag"]');
    const editUrl = editLink?.getAttribute('href') || '';

    out.push({
      uge,
      date,
      dateISO,
      hold,
      teacher,
      room,
      module,
      activityUrl,
      activityBrikHtml,
      absid,
      fravaerPct,
      fravaerType,
      registreret,
      bemaerkning,
      aarsag,
      note,
      editUrl,
    });
  }
}

// ── Fetch and Parse ────────────────────────────────────────────────────

/**
 * URL of the other fravær tab for the page at `location`. The query string
 * is kept: `elevid` says whose fravær it is (a teacher or parent viewing a
 * student, or a student viewing another), and any period state lives there
 * too. Dropping it would merge one student's holds with another's
 * registrations.
 */
export function siblingFravaerUrl(location: { pathname: string; search?: string; origin: string }): string {
  const isFravaersaarsager = /fravaerelev_fravaersaarsager/i.test(location.pathname);
  const otherPath = isFravaersaarsager
    ? location.pathname.replace(/fravaerelev_fravaersaarsager/i, 'fravaerelev')
    : location.pathname.replace(/fravaerelev\.aspx/i, 'fravaerelev_fravaersaarsager.aspx');
  const url = new URL(otherPath, location.origin);
  url.search = location.search ?? '';
  return url.href;
}

/**
 * Fetch the other fravær tab's page. Null when it can't be used: network
 * error, non-OK status, or Lectio answered with its login page.
 */
async function fetchOtherPage(location: { pathname: string; search?: string; origin: string }): Promise<Document | null> {
  try {
    const response = await lectioFetch(siblingFravaerUrl(location), { credentials: 'include', lane: 'page' });
    if (!response.ok) return null;

    const html = await response.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    return isLoginDocument(doc) ? null : doc;
  } catch (err) {
    captureException(err, undefined, { source: 'fravaer-parse', action: 'fetch-other-page' });
    return null;
  }
}

/**
 * Run the sibling page's own health contract. `siblingIsOversigt` is true
 * when the sibling is the oversigt page (we are on årsager).
 */
export function assessFravaerSibling(
  otherDoc: Document | null,
  siblingIsOversigt: boolean,
): FravaerSiblingState {
  let data = { holds: [] as unknown[], records: [] as unknown[], missingReasons: [] as unknown[] };
  if (otherDoc) {
    data = siblingIsOversigt
      ? { ...data, holds: parseFravaerOverview(otherDoc).holds ?? [] }
      : { ...data, ...parseFravaersaarsager(otherDoc) };
  }
  const health = checkFravaerSibling(otherDoc, data, siblingIsOversigt);
  return { status: health.status, reason: health.reason, partial: health.status !== 'ok' };
}

// ── Public API ─────────────────────────────────────────────────────────

/**
 * Parse fravær data from the current page DOM only.
 */
export function parseFravaerFromDOM(): Partial<FravaerPageData> {
  const isOversigt = /\/subnav\/fravaerelev\.aspx/i.test(window.location.pathname);
  const isFravaersaarsager = /\/subnav\/fravaerelev_fravaersaarsager\.aspx/i.test(
    window.location.pathname
  );

  if (isOversigt) {
    return parseFravaerOverview(document);
  } else if (isFravaersaarsager) {
    const { records, missingReasons, totals } = parseFravaersaarsager(document);
    const titleEl = document.querySelector('#s_m_HeaderContent_MainTitle');
    return {
      studentName: titleEl?.textContent?.trim()?.replace(/\s*-\s*Fravær.*$/i, '') || '',
      records,
      missingReasons,
      totals: totals as FravaerTotals | null,
    };
  }

  return {};
}

/**
 * Fetch and parse both fravær pages, combining all data.
 */
export async function fetchCombinedFravaerData(): Promise<FravaerPageData> {
  const isOversigt = /\/subnav\/fravaerelev\.aspx/i.test(window.location.pathname);

  let oversigtData: Partial<FravaerPageData>;
  let recordsData: { records: FravaerRecord[]; missingReasons: FravaerRecord[] };

  let sibling: FravaerSiblingState;

  if (isOversigt) {
    oversigtData = parseFravaerOverview(document);
    const otherDoc = await fetchOtherPage(window.location);
    sibling = assessFravaerSibling(otherDoc, false);
    if (otherDoc) {
      const parsed = parseFravaersaarsager(otherDoc);
      recordsData = { records: parsed.records, missingReasons: parsed.missingReasons };
    } else {
      recordsData = { records: [], missingReasons: [] };
    }
  } else {
    const parsed = parseFravaersaarsager(document);
    recordsData = { records: parsed.records, missingReasons: parsed.missingReasons };
    const otherDoc = await fetchOtherPage(window.location);
    sibling = assessFravaerSibling(otherDoc, true);
    if (otherDoc) {
      oversigtData = parseFravaerOverview(otherDoc);
    } else {
      const titleEl = document.querySelector('#s_m_HeaderContent_MainTitle');
      oversigtData = {
        studentName: titleEl?.textContent?.trim()?.replace(/\s*-\s*Fravær.*$/i, '') || '',
        holds: [],
        totals: parsed.totals as FravaerTotals | null,
        warnings: [],
      };
    }
  }

  return {
    studentName: oversigtData.studentName || '',
    period: oversigtData.period || { start: '', end: '' },
    holds: oversigtData.holds || [],
    totals: oversigtData.totals || null,
    records: recordsData.records,
    missingReasons: recordsData.missingReasons,
    warnings: oversigtData.warnings || [],
    chartImageUrl: oversigtData.chartImageUrl || null,
    sibling,
  };
}

// ── Period Form Submission ─────────────────────────────────────────────

// Cache form fields from POST responses so subsequent period changes use fresh ViewState
let cachedOversigtFields: Record<string, string> | null = null;

/**
 * Forget cached period-form fields. Instant navigation re-enters the page
 * without a reload, so the next period change must start from the freshly
 * swapped-in form instead of a ViewState from an earlier visit.
 */
export function resetFravaerFormCache(): void {
  cachedOversigtFields = null;
}

function extractFormFields(root: Document | Element): Record<string, string> | null {
  const form = root.querySelector<HTMLFormElement>('#aspnetForm');
  if (!form) return null;

  const fields: Record<string, string> = {};
  const elements = form.elements;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const name = el.getAttribute('name');
    if (!name) continue;

    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked) fields[name] = el.value || 'on';
      } else if (el.type !== 'submit' && el.type !== 'button' && el.type !== 'image') {
        fields[name] = el.value;
      }
    } else if (el instanceof HTMLSelectElement) {
      fields[name] = el.value;
    } else if (el instanceof HTMLTextAreaElement) {
      fields[name] = el.value;
    }
  }

  return fields;
}

/**
 * Submit period change and return combined data for the new range.
 */
export async function submitPeriodChange(
  start: string,
  end: string
): Promise<FravaerPageData | null> {
  const oversigtPath = window.location.pathname
    .replace(/fravaerelev_fravaersaarsager/i, 'fravaerelev');
  // Keep the query (elevid): the period must change for the student shown.
  const oversigtUrl = new URL(oversigtPath + window.location.search, window.location.origin).href;

  // Get form fields for the oversigt page specifically
  let formData: Record<string, string> | null = null;
  if (cachedOversigtFields) {
    formData = { ...cachedOversigtFields };
  } else {
    // If we're on the oversigt page, extract directly from DOM
    const isOversigt = /\/subnav\/fravaerelev\.aspx/i.test(window.location.pathname);
    if (isOversigt) {
      formData = extractFormFields(document);
    } else {
      // We're on fraværsårsager — need to GET oversigt to obtain its form fields
      try {
        const resp = await lectioFetch(oversigtUrl, { credentials: 'include', lane: 'page' });
        if (resp.ok) {
          const html = await resp.text();
          const doc = new DOMParser().parseFromString(html, 'text/html');
          formData = extractFormFields(doc);
        }
      } catch { /* fall through */ }
    }
  }
  if (!formData) return null;

  // Resolve the actual ASP.NET name prefix — Lectio recently wrapped this page
  // in an `ElevUpdatePanel`, which inserts `$ElevUpdatePanel$` between
  // `Content$Content` and the control names. Discover by suffix match so we
  // keep working if the wrapper changes again.
  const fieldNames = Object.keys(formData);
  const startName = fieldNames.find(n => n.endsWith('$PeriodePicker$start$_date$tb'))
    ?? 's$m$Content$Content$PeriodePicker$start$_date$tb';
  const endName = fieldNames.find(n => n.endsWith('$PeriodePicker$end$_date$tb'))
    ?? 's$m$Content$Content$PeriodePicker$end$_date$tb';
  const visBtnName = fieldNames.find(n => n.endsWith('$VisPeriodeBtn'))
    ?? (() => {
      // The submit button isn't always present in the extracted form fields
      // (it's rendered as a postback link, not an <input>). Fall back to deriving
      // it from another control's prefix.
      const sample = fieldNames.find(n => /\$PeriodePicker\$/.test(n));
      if (sample) return sample.replace(/\$PeriodePicker\$.*$/, '$VisPeriodeBtn');
      return 's$m$Content$Content$VisPeriodeBtn';
    })();

  // Update period inputs
  formData[startName] = start;
  formData[endName] = end;
  formData['__EVENTTARGET'] = visBtnName;
  formData['__EVENTARGUMENT'] = '';

  try {
    const response = await lectioFetch(oversigtUrl, {
      method: 'POST',
      credentials: 'include', lane: 'page',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(formData).toString(),
    });

    if (!response.ok) return null;
    const html = await response.text();
    const parser = new DOMParser();
    const oversigtDoc = parser.parseFromString(html, 'text/html');
    const oversigtData = parseFravaerOverview(oversigtDoc);

    // Cache fresh form fields from POST response for subsequent period changes
    cachedOversigtFields = extractFormFields(oversigtDoc);

    // Fetch fraværsårsager — this page has no period picker, so always returns all records.
    // Client-side filtering by period is done in the component.
    const aarsagerUrl = siblingFravaerUrl({ pathname: oversigtPath, search: window.location.search, origin: window.location.origin });

    let records: FravaerRecord[] = [];
    let missingReasons: FravaerRecord[] = [];
    let aarsagerDoc: Document | null = null;

    try {
      const aarsagerResp = await lectioFetch(aarsagerUrl, { credentials: 'include', lane: 'page' });
      if (aarsagerResp.ok) {
        const aarsagerHtml = await aarsagerResp.text();
        const doc = parser.parseFromString(aarsagerHtml, 'text/html');
        if (!isLoginDocument(doc)) {
          aarsagerDoc = doc;
          const parsed = parseFravaersaarsager(doc);
          records = parsed.records;
          missingReasons = parsed.missingReasons;
        }
      }
    } catch {
      // Continue without records; `sibling` marks the view as partial.
    }

    return {
      studentName: oversigtData.studentName || '',
      period: { start, end },
      holds: oversigtData.holds || [],
      totals: oversigtData.totals || null,
      records,
      missingReasons,
      warnings: oversigtData.warnings || [],
      chartImageUrl: oversigtData.chartImageUrl || null,
      sibling: assessFravaerSibling(aarsagerDoc, false),
    };
  } catch (err) {
    captureException(err, undefined, { source: 'fravaer-parse', action: 'submit-period-change' });
    return null;
  }
}

// ── Edit Reason ────────────────────────────────────────────────────────

export interface FravaerEditFormData {
  absid: string;
  editUrl: string;
  submitUrl: string;
  currentAarsag: string;
  currentNote: string;
  availableAarsager: Array<{ value: string; label: string }>;
  reasonFieldName: string;
  noteFieldName: string;
  saveTarget: string;
  formFields: Record<string, string>;
}

/**
 * Fetch the edit page for an absence record and extract form data.
 */
export async function fetchEditFormData(editUrl: string): Promise<FravaerEditFormData | null> {
  try {
    const resolvedEditUrl = new URL(editUrl, window.location.origin).href;
    const response = await lectioFetch(resolvedEditUrl, { credentials: 'include', lane: 'user' });
    if (!response.ok) return null;

    const html = await response.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const form = doc.querySelector<HTMLFormElement>('#aspnetForm');
    const submitUrl = new URL(
      form?.getAttribute('action') || resolvedEditUrl,
      response.url || resolvedEditUrl,
    ).href;

    // Extract reason dropdown
    const reasonSelect = doc.querySelector<HTMLSelectElement>(
      '#s_m_Content_Content_StudentReasonDD_dd, ' +
      'select[name$="$StudentReasonDD$dd"], ' +
      '#s_m_Content_Content_AarsachDD, ' +
      'select[name$="$AarsachDD"]'
    );
    const currentAarsag = reasonSelect?.value || '';
    const availableAarsager = Array.from(reasonSelect?.options || []).map(opt => ({
      value: opt.value,
      label: opt.textContent?.trim() || '',
    }));
    const reasonFieldName =
      reasonSelect?.getAttribute('name') ||
      's$m$Content$Content$StudentReasonDD$dd';

    // Extract current note
    const noteInput = doc.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      '#s_m_Content_Content_cancelStudentNote_tb, ' +
      '[name$="$cancelStudentNote$tb"], ' +
      '#s_m_Content_Content_AarsachNoteTB_tb, ' +
      '[name$="$AarsachNoteTB$tb"]'
    );
    const currentNote = noteInput?.value || '';
    const noteFieldName =
      noteInput?.getAttribute('name') ||
      's$m$Content$Content$cancelStudentNote$tb';

    const saveButton = doc.querySelector<HTMLElement>(
      '#s_m_Content_Content_savecancelapplyBtn_svbtn, ' +
      'a[id$="savecancelapplyBtn_svbtn"], ' +
      '#s_m_Content_Content_SaveBtn, ' +
      'a[id$="SaveBtn"]'
    );
    const saveOnClick = saveButton?.getAttribute('onclick') || '';
    const saveTarget =
      saveOnClick.match(/WebForm_PostBackOptions\(\s*new WebForm_PostBackOptions\("([^"]+)"/)?.[1] ||
      saveOnClick.match(/__doPostBack\("([^"]+)"/)?.[1] ||
      's$m$Content$Content$savecancelapplyBtn$svbtn';

    // Extract absid from URL
    const absidMatch = resolvedEditUrl.match(/id=(\d+)/);
    const absid = absidMatch?.[1] || '';

    // Extract all form fields
    const formFields = extractFormFields(doc) || {};

    return {
      absid,
      editUrl: resolvedEditUrl,
      submitUrl,
      currentAarsag,
      currentNote,
      availableAarsager,
      reasonFieldName,
      noteFieldName,
      saveTarget,
      formFields,
    };
  } catch (err) {
    captureException(err, undefined, { source: 'fravaer-parse', action: 'fetch-edit-form' });
    return null;
  }
}

/**
 * Did the edit form, re-read after a save, show the values we saved?
 * Lectio round-trips the note with CRLF line breaks and trimmed whitespace.
 */
export function absenceReasonMatches(
  form: Pick<FravaerEditFormData, 'currentAarsag' | 'currentNote'>,
  aarsag: string,
  note: string,
): boolean {
  return form.currentAarsag === aarsag && normalizeFormValue(form.currentNote) === normalizeFormValue(note);
}

/**
 * Submit an edited absence reason and verify it really landed. HTTP 200 is
 * not success: ASP.NET answers validation failures with 200 too. The edit
 * form is re-read and must show the saved reason/note.
 */
export async function submitEditReason(
  formData: FravaerEditFormData,
  newAarsag: string,
  newNote: string
): Promise<WriteOutcome> {
  const fields = { ...formData.formFields };
  fields[formData.reasonFieldName] = newAarsag;
  fields[formData.noteFieldName] = newNote;
  fields['__EVENTTARGET'] = formData.saveTarget;
  fields['__EVENTARGUMENT'] = '';

  try {
    const response = await lectioFetch(formData.submitUrl, {
      method: 'POST',
      credentials: 'include', lane: 'user',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    if (response.ok) {
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      // A validation message or a login page: Lectio did not save it.
      if (findPostbackError(doc) || isLoginDocument(doc)) return 'not_landed';
    }
  } catch (err) {
    // Network failure after sending: the save may have landed. Verify below.
    captureException(err, undefined, { source: 'fravaer-parse', action: 'submit-edit-reason' });
  }

  // Re-read the edit form: the real state wins over whatever the POST said.
  // A page without the reason dropdown (login, error) is unreadable, not "not saved".
  const fresh = await fetchEditFormData(formData.editUrl);
  if (fresh && fresh.availableAarsager.length > 0) {
    return absenceReasonMatches(fresh, newAarsag, newNote) ? 'landed' : 'not_landed';
  }
  return 'unknown';
}

function isLoginDocument(doc: Document): boolean {
  const action = doc.querySelector('#aspnetForm')?.getAttribute('action') || '';
  return action.includes('login.aspx') || !!doc.querySelector('#m_Content_schoolkode, #s_m_Content_schoolkode');
}
