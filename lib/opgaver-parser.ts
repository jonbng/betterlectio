// Pure parser for Lectio's OpgaverElev.aspx assignment list. Free of UI and
// network imports so the background notification poller can reuse it;
// components/OpgaverPage.tsx layers the teacher-return summary on top.

export interface OpgaveRow {
  title: string;
  url: string;
  hold: string;
  deadline: Date;
  deadlineText: string;
  studentTime: string;
  status: 'venter' | 'mangler' | 'afleveret';
  statusText: string;
  absence: string;
  awaiting: string;
  note: string;
  grade: string;
  gradeExtra: string;
  studentNote: string;
}

function classifyStatus(statusText: string, hasWaitingClass: boolean, hasMissingClass: boolean): 'venter' | 'mangler' | 'afleveret' {
  if (hasMissingClass) return 'mangler';
  if (hasWaitingClass) return 'venter';

  const text = statusText.trim().toLowerCase();
  if (!text) return 'afleveret';

  if (
    text.includes('ikke afleveret')
    || text.includes('mangler')
    || text.includes('ej afleveret')
  ) {
    return 'mangler';
  }

  if (
    text.includes('venter')
    || text.includes('afventer')
    || text.includes('under behandling')
    || text.includes('afventer rettelse')
  ) {
    return 'venter';
  }

  if (
    text.includes('afleveret')
    || text.includes('bedømt')
    || text.includes('rettet')
    || text.includes('godkendt')
  ) {
    return 'afleveret';
  }

  return 'venter';
}

// ── DOM parser ─────────────────────────────────────────────────────────

export function parseOpgaveRowsFromDOM(root: Document | Element = document): OpgaveRow[] {
  const table = root.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_ExerciseGV'
  );
  if (!table) return [];

  const entries: OpgaveRow[] = [];
  const rows = table.querySelectorAll('tr');
  const normalizeHeader = (value: string | null | undefined) => (value || '')
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('da-DK');
  const headerIndexes = new Map<string, number>();
  table.querySelectorAll<HTMLTableCellElement>('tr:first-child th.OnlyDesktop')
    .forEach((header, index) => headerIndexes.set(normalizeHeader(header.textContent), index));

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row.querySelector('th')) continue;

    const cells = row.querySelectorAll<HTMLTableCellElement>('td.OnlyDesktop');
    if (cells.length < 11) continue;
    const cellFor = (header: string, fallback: number): HTMLTableCellElement => {
      const index = headerIndexes.get(normalizeHeader(header));
      return cells[index ?? fallback] || cells[fallback];
    };

    const holdCell = cellFor('Hold', 1);
    const titleCell = cellFor('Opgavetitel', 2);
    const deadlineCell = cellFor('Frist', 3);
    const studentTimeCell = cellFor('Elevtid', 4);
    const statusCell = cellFor('Status', 5);
    const absenceCell = cellFor('Fravær', 6);
    const awaitingCell = cellFor('Afventer', 7);
    const noteCell = cellFor('Opgavenote', 8);
    const gradeCell = cellFor('Karakter', 9);
    const studentNoteCell = cellFor('Elevnote', 10);

    const hold = holdCell.textContent?.trim() || '';

    const titleLink = titleCell.querySelector<HTMLAnchorElement>('a');
    const title =
      titleLink?.textContent?.trim() || titleCell.textContent?.trim() || '';
    const url = titleLink?.getAttribute('href') || '';

    const deadlineText = deadlineCell.textContent?.trim() || '';
    const deadline = parseDeadline(deadlineText);

    const studentTime = studentTimeCell.textContent?.trim() || '';

    const statusText = statusCell.textContent?.trim() || '';
    const isWaiting = !!statusCell.querySelector('.exercisewait');
    const isMissing = !!statusCell.querySelector('.exercisemissing');

    const absence = absenceCell.textContent?.trim() || '';
    const awaiting = awaitingCell.textContent?.trim() || '';

    const status = classifyStatus(statusText, isWaiting, isMissing);
    const note = noteCell.textContent?.trim() || '';

    const gradeHtml = gradeCell.innerHTML;
    let grade = '';
    let gradeExtra = '';
    if (gradeHtml.includes('<br')) {
      const parts = gradeHtml.split(/<br\s*\/?>/i);
      grade = parts[0]?.replace(/<[^>]*>/g, '').trim() || '';
      gradeExtra =
        parts
          .slice(1)
          .join(' ')
          .replace(/<[^>]*>/g, '')
          .trim() || '';
    } else {
      grade = gradeCell.textContent?.trim() || '';
    }

    const studentNote = studentNoteCell.textContent?.trim() || '';

    entries.push({
      title,
      url,
      hold,
      deadline,
      deadlineText,
      studentTime,
      status,
      statusText,
      absence,
      awaiting,
      note,
      grade,
      gradeExtra,
      studentNote,
    });
  }

  return entries;
}

function parseDeadline(text: string): Date {
  const match = text.match(/^(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{2}):(\d{2})$/);
  if (match) {
    return new Date(
      parseInt(match[3]),
      parseInt(match[2]) - 1,
      parseInt(match[1]),
      parseInt(match[4]),
      parseInt(match[5])
    );
  }
  return new Date();
}
