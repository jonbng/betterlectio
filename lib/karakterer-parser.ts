// Pure parser for Lectio's grade_report.aspx. Kept free of UI imports so the
// background notification poller can reuse it (components/KaraktererPage.tsx
// re-exports everything here).

// ── Types ──────────────────────────────────────────────────────────────

export interface GradeInfo {
  grade: string;
  tooltip: string;
}

export interface GradeEntry {
  hold: string;
  fag: string;
  grades: Record<string, GradeInfo | undefined>;
}

export interface GradeNote {
  hold: string;
  type: string;
  grade: string;
  dateInitials: string;
  note: string;
}

export interface Remark {
  dato: string;
  initialer: string;
  type: string;
  elevnote: string;
}

export interface DiplomaLine {
  fag: string;
  aarsVaegt: string;
  aarsKarakter: string;
  aarsECTS: string;
  eksVaegt: string;
  eksKarakter: string;
  eksECTS: string;
}

/** A single "Bevistype" (e.g. "STX v2") with its diploma lines + average. */
export interface DiplomaType {
  name: string;
  lines: DiplomaLine[];
  average: string;
}

/** A grade column parsed from the live table header (order + identity vary by school/term). */
export interface GradeColumn {
  /** Canonical key used to look up values in {@link GradeEntry.grades}. */
  key: string;
  /** Full Danish header label (used for tooltips). */
  label: string;
}

export interface ProtocolLine {
  termin: string;
  type: string;
  medtaeller: string;
  xprsFag: string;
  evalueringsform: string;
  hold: string;
  vaegt: string;
  karakter: string;
  skala: string;
}

export interface KaraktererData {
  /** Grade columns in the exact order the live table presents them. */
  columns: GradeColumn[];
  grades: GradeEntry[];
  notes: GradeNote[];
  remarks: Remark[];
  diplomaTypes: DiplomaType[];
  protocolLines: ProtocolLine[];
  alerts: string[];
}

// ── Column header normalization ────────────────────────────────────────
// Lectio varies which grade columns appear (and in what order) per school
// and term. We MUST derive columns from the live header row rather than
// assume a fixed set — otherwise values shift and årskarakter/eksamen get
// swapped. `canonicalColumnKey` maps a header label to a stable key so the
// rest of the UI can recognise the well-known columns.

//
// Matching is exact on the whole (normalized) label — never substring or
// prefix — so a future column like "Årskaraktertype" or "Eksamensform" can't
// be silently read as a grade column. Unknown labels keep a slug key: the
// column still renders with its own label, it just isn't used by insights.
const KNOWN_GRADE_COLUMNS: Record<string, string> = {
  'årskarakter': 'årskarakter',
  'eksamenskarakter': 'eksamenskarakter',
  'eksamen': 'eksamenskarakter',
  'eksamens-/årsprøvekarakter': 'eksamenskarakter',
  'eksamens-/ årsprøvekarakter': 'eksamenskarakter',
  'afsluttende års-/standpunktskarakter': 'afsluttende',
  'afsluttende års-/ standpunktskarakter': 'afsluttende',
  'afsluttende årskarakter': 'afsluttende',
  'afsluttende standpunktskarakter': 'afsluttende',
  'intern prøve': 'intern prøve',
  'intern prøvekarakter': 'intern prøve',
  'interne prøver': 'intern prøve',
};

export function canonicalColumnKey(raw: string): string {
  const t = raw.replace(/\u00ad/g, '').toLocaleLowerCase('da-DK').replace(/\s+/g, ' ').trim();
  const standpunkt = /^([123])\.?\s*standpunkt(?:skarakter)?$/.exec(t);
  if (standpunkt) return `${standpunkt[1]}.standpunkt`;
  const known = KNOWN_GRADE_COLUMNS[t];
  if (known) return known;
  return t.replace(/[^a-z0-9æøå]+/g, '-').replace(/^-+|-+$/g, '') || raw;
}

// ── DOM Parser ─────────────────────────────────────────────────────────

export function parseKaraktererFromDOM(doc: Document = document): KaraktererData {
  const columns: GradeColumn[] = [];
  const grades: GradeEntry[] = [];
  const notes: GradeNote[] = [];
  const remarks: Remark[] = [];
  const diplomaTypes: DiplomaType[] = [];
  const protocolLines: ProtocolLine[] = [];
  const alerts: string[] = [];

  // ── Alerts ──
  const alertIds = [
    's_m_Content_Content_karakterView_WrittenProtokolBlockLit',
    's_m_Content_Content_karakterView_OralProtokolBlockLit',
  ];
  for (const id of alertIds) {
    const el = doc.getElementById(id);
    if (el) {
      const text = el.textContent?.trim();
      if (text) alerts.push(text);
    }
  }

  // ── Main grades table ──
  // The grade columns (and their order) vary per school/term — Lectio has
  // added columns like "Afsluttende års-/standpunktskarakter" mid-table. We
  // read the header row to learn the columns instead of assuming a fixed set,
  // otherwise every value after a new column shifts and årskarakter/eksamen
  // are silently swapped.
  const gradeTable = doc.getElementById('s_m_Content_Content_karakterView_KarakterGV');
  if (gradeTable) {
    const rows = gradeTable.querySelectorAll('tr');

    // Header row → column definitions. First two desktop <th> are Hold + Fag.
    const headerCells = rows[0]?.querySelectorAll('th.OnlyDesktop');
    if (headerCells) {
      for (let h = 2; h < headerCells.length; h++) {
        const label = headerCells[h].textContent?.replace(/\s+/g, ' ').trim() || '';
        if (!label) continue;
        columns.push({ key: canonicalColumnKey(label), label });
      }
    }

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i].querySelectorAll('td.OnlyDesktop');
      // hold + fag + one cell per column
      if (cells.length < 2 + columns.length) continue;

      const hold = cells[0].textContent?.trim() || '';
      const fag = cells[1].textContent?.trim() || '';

      const gradeMap: Record<string, GradeInfo | undefined> = {};
      for (let c = 0; c < columns.length; c++) {
        const cell = cells[c + 2];
        if (!cell) continue;
        const div = cell.querySelector('div');
        const gradeText = div?.textContent?.trim() || cell.textContent?.trim() || '';
        if (gradeText) {
          gradeMap[columns[c].key] = {
            grade: gradeText,
            tooltip: div?.getAttribute('title') || '',
          };
        }
      }

      grades.push({ hold, fag, grades: gradeMap });
    }
  }

  // ── Karakternoter table ──
  const noteTable = doc.getElementById('s_m_Content_Content_karakterView_KarakterNoterGrid');
  if (noteTable) {
    const rows = noteTable.querySelectorAll('tr');
    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i].querySelectorAll('td.OnlyDesktop, td.wrap.OnlyDesktop');
      if (cells.length < 5) continue;

      const allCells = rows[i].querySelectorAll('td');
      const desktopCells: Element[] = [];
      for (const cell of allCells) {
        if (cell.classList.contains('OnlyDesktop') || (cell.classList.contains('wrap') && cell.classList.contains('OnlyDesktop'))) {
          desktopCells.push(cell);
        }
      }
      if (desktopCells.length < 4) continue;

      const hold = desktopCells[0].textContent?.trim() || '';
      const type = desktopCells[1].textContent?.trim() || '';
      const grade = desktopCells[2].textContent?.trim() || '';
      const dateInitials = desktopCells[3].textContent?.trim() || '';
      const noteCell = desktopCells[desktopCells.length - 1];
      const noteText = noteCell?.innerHTML
        ?.replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .trim() || '';

      notes.push({ hold, type, grade, dateInitials, note: noteText });
    }
  }

  // ── Bemærkninger table ──
  const remarksTable = doc.getElementById('s_m_Content_Content_remarks_grid') ||
    doc.querySelector('[id*="remarks_grid"]');
  if (remarksTable) {
    const rows = remarksTable.querySelectorAll('tr');
    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i].querySelectorAll('td');
      if (cells.length === 1 && cells[0].querySelector('.norecord, .noRecord')) continue;
      if (cells.length < 4) continue;

      remarks.push({
        dato: cells[0].textContent?.trim() || '',
        initialer: cells[1].textContent?.trim() || '',
        type: cells[2].textContent?.trim() || '',
        elevnote: cells[3].textContent?.trim() || '',
      });
    }
  }

  // ── Diploma lines (one block per "Bevistype") ──
  // Lectio renders these inside a repeater, so element ids are prefixed with
  // the repeater control (e.g. `..._ctl00_printareaDiplomaLines`). Match by id
  // suffix rather than the bare id — Lectio changed from `printareaDiplomaLines`
  // to the prefixed form, which silently broke the old exact-id lookup.
  const cleanAverage = (htmlStr: string): string =>
    htmlStr
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&[a-z]+;/gi, '')
      .replace(/[ \t]+/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');

  const parseDiplomaTable = (area: Element): DiplomaLine[] => {
    const lines: DiplomaLine[] = [];
    const table = area.querySelector('table');
    if (!table) return lines;
    // Only the table's own rows and cells: each line also carries an
    // `OnlyMobile` cell holding nested mobile tables ("Årskarakter
    // Karakter:7 Vægt:1 ECTS:C"), whose rows and cells a plain
    // querySelectorAll would pick up as extra, duplicated lines.
    const rows = Array.from(table.querySelectorAll('tr')).filter((row) => row.closest('table') === table);
    for (const row of rows) {
      if (row.classList.contains('OnlyMobile') || row.closest('.OnlyMobile')) continue;
      const cells = Array.from(row.children).filter(
        (cell) => cell.tagName === 'TD' && !cell.classList.contains('OnlyMobile'),
      );
      if (cells.length < 7) continue;
      lines.push({
        fag: cells[0].textContent?.trim() || '',
        aarsVaegt: cells[1].textContent?.trim() || '',
        aarsKarakter: cells[2].textContent?.trim() || '',
        aarsECTS: cells[3].textContent?.trim() || '',
        eksVaegt: cells[4].textContent?.trim() || '',
        eksKarakter: cells[5].textContent?.trim() || '',
        eksECTS: cells[6].textContent?.trim() || '',
      });
    }
    return lines;
  };

  // Iterate the always-present printarea elements (one per repeater item). The
  // "Bevistype:" label span is optional, so we look it up per item but don't
  // depend on it. Falls back to the legacy bare `printareaDiplomaLines` id.
  const printAreas = doc.querySelectorAll<HTMLElement>(
    '[id*="DiplomaTypeRepeater"][id$="_printareaDiplomaLines"]',
  );
  const areaList: Element[] = printAreas.length > 0
    ? Array.from(printAreas)
    : [doc.getElementById('printareaDiplomaLines'), doc.querySelector('[id$="printareaDiplomaLines"]')]
        .filter((el): el is Element => !!el)
        .slice(0, 1);

  for (const area of areaList) {
    // Only a repeater-scoped id (`..._ctlNN_printareaDiplomaLines`) yields a
    // usable prefix for sibling lookups; the legacy bare id does not.
    const prefix = /_printareaDiplomaLines$/.test(area.id)
      ? area.id.replace(/_printareaDiplomaLines$/, '')
      : '';
    const nameSpan = prefix ? doc.getElementById(`${prefix}_DiplomaTypeText`) : null;
    const name = (nameSpan?.textContent || '').replace(/^\s*Bevistype:\s*/i, '').trim();
    const lines = parseDiplomaTable(area);
    const avgLabel = prefix
      ? doc.getElementById(`${prefix}_GradeAverageLabel`)
      : doc.querySelector('[id$="GradeAverageLabel"]');
    const average = avgLabel ? cleanAverage(avgLabel.innerHTML) : '';
    if (lines.length > 0 || average) {
      diplomaTypes.push({ name, lines, average });
    }
  }

  // ── Protocol lines ──
  const protoTable = doc.getElementById('s_m_Content_Content_ProtokolLinierGrid');
  if (protoTable) {
    const rows = protoTable.querySelectorAll('tr');
    for (let i = 1; i < rows.length; i++) {
      const allCells = rows[i].querySelectorAll('td');
      const desktopCells: Element[] = [];
      for (const cell of allCells) {
        if (cell.classList.contains('OnlyDesktop')) {
          desktopCells.push(cell);
        }
      }
      if (desktopCells.length < 9) continue;

      protocolLines.push({
        termin: desktopCells[0].textContent?.trim() || '',
        type: desktopCells[1].textContent?.trim() || '',
        medtaeller: desktopCells[2].textContent?.trim() || '',
        xprsFag: desktopCells[3].textContent?.trim() || '',
        evalueringsform: desktopCells[4].textContent?.trim() || '',
        hold: desktopCells[5].textContent?.trim() || '',
        vaegt: desktopCells[6].textContent?.trim() || '',
        karakter: desktopCells[7].textContent?.trim() || '',
        skala: desktopCells[8].textContent?.trim() || '',
      });
    }
  }

  return { columns, grades, notes, remarks, diplomaTypes, protocolLines, alerts };
}
