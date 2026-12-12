// Day notes (dagsbemærkninger) on the SkemaNy week grid.
//
// Lectio renders them in the info row above the grid as
//   td.s2infoHeader > div > a.s2skemabrik.s2dagsbemaerkning (no href)
//     .separator-value (optional time) + .separator-undervalue (text)
// with the full text plus "d/M-yyyy Hele dagen" in data-tooltip. Older weeks
// use the same shape without the s2dagsbemaerkning class. The info row also
// holds real all-day *activities* (href + data-brikid); those are lessons and
// are left alone.
//
// The user picks a mode (Settings → Udseende → Skema, `schedule.dayNotes`):
//   full    – every note with its full text at the top of the day (default)
//   compact – one chip per day ("2 noter" / the single note) that expands
//   hidden  – nothing in the row; a small badge in the day header reveals them
// Every mode is pure CSS over one DOM structure, so switching is live.

export type DayNotesMode = 'full' | 'compact' | 'hidden';
export const DAY_NOTES_MODES: readonly DayNotesMode[] = ['full', 'compact', 'hidden'];

export interface DayNote {
  text: string;
  time: string;
  /** Tooltip lines beyond the text and the date line. */
  details: string[];
}

export interface DayNotesLabels {
  /** e.g. n => `${n} noter` */
  count: (n: number) => string;
  /** aria-label / title for the header badge */
  badgeTitle: (n: number) => string;
}

const DATE_LINE = /^\d{1,2}\/\d{1,2}-\d{4}(\s|$)/;
const MODE_CLASSES = DAY_NOTES_MODES.map((mode) => `il-daynotes-${mode}`);

export function isDayNotesMode(value: unknown): value is DayNotesMode {
  return typeof value === 'string' && (DAY_NOTES_MODES as readonly string[]).includes(value);
}

/** A day note is an info-row brick that is not a clickable activity. */
export function isDayNoteBrick(brick: Element): boolean {
  if (!brick.classList.contains('s2skemabrik')) return false;
  if (brick.classList.contains('s2dagsbemaerkning')) return true;
  return !brick.getAttribute('href') && !brick.getAttribute('data-brikid');
}

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function parseDayNote(brick: Element): DayNote {
  const undervalue = brick.querySelector('.separator-undervalue');
  const content = brick.querySelector('.s2skemabrikcontent');
  let text = clean(undervalue?.textContent);
  if (!text) {
    // Fallback (no separator classes): the last non-empty span, else all text.
    const spans = Array.from(content?.querySelectorAll('span') ?? []).map((s) => clean(s.textContent)).filter(Boolean);
    text = spans[spans.length - 1] ?? clean(content?.textContent ?? brick.textContent);
  }
  let time = clean(brick.querySelector('.separator-value')?.textContent);
  if (/^\.+-\.+$/.test(time)) time = '';

  const tooltip = brick.getAttribute('data-tooltip') ?? '';
  const lines = tooltip.split(/\r?\n/).map((line) => line.trim());
  const details: string[] = [];
  let skippedText = false;
  for (const line of lines) {
    if (!line) {
      if (details.length > 0 && details[details.length - 1] !== '') details.push('');
      continue;
    }
    if (!skippedText && clean(line) === text) {
      skippedText = true;
      continue;
    }
    if (DATE_LINE.test(line)) continue;
    details.push(line);
  }
  while (details.length > 0 && details[details.length - 1] === '') details.pop();
  return { text, time, details };
}

function headerCellFor(table: Element, columnIndex: number): HTMLElement | null {
  const headerRow = table.querySelector('tr.s2dayHeader');
  return (headerRow?.children[columnIndex] as HTMLElement | undefined) ?? null;
}

function chevron(doc: Document): SVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'il-day-notes-chip-icon');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 6l4 4 4-4');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg as SVGElement;
}

function renderNote(brick: HTMLElement, note: DayNote): void {
  const doc = brick.ownerDocument;
  brick.classList.add('il-day-note');
  brick.textContent = '';
  const line = doc.createElement('span');
  line.className = 'il-day-note-line';
  if (note.time) {
    const time = doc.createElement('span');
    time.className = 'il-day-note-time';
    time.textContent = note.time;
    line.appendChild(time);
  }
  const text = doc.createElement('span');
  text.className = 'il-day-note-text';
  text.textContent = note.text;
  line.appendChild(text);
  brick.appendChild(line);
  if (note.details.length > 0) {
    const details = doc.createElement('span');
    details.className = 'il-day-note-details';
    details.textContent = note.details.join('\n');
    brick.appendChild(details);
  }
}

/**
 * Restructure the info row's day notes. Idempotent; returns the number of
 * notes found. Native anchors are moved (not cloned) so Lectio's own tooltip
 * attribute stays where its scripts expect it.
 */
export function enhanceDayNotes(table: HTMLElement, mode: DayNotesMode, labels: DayNotesLabels): number {
  const doc = table.ownerDocument;
  applyDayNotesMode(table, mode);
  let total = 0;
  const infoRow = Array.from(table.querySelectorAll('tr')).find((tr) => tr.querySelector('.s2infoHeader'));
  if (!infoRow) return 0;

  Array.from(infoRow.children).forEach((cell, columnIndex) => {
    if (!cell.classList.contains('s2infoHeader')) return;
    const existing = cell.querySelector('.il-day-notes');
    if (existing) {
      total += existing.querySelectorAll('.il-day-note').length;
      return;
    }
    const notes = Array.from(cell.querySelectorAll<HTMLElement>('a.s2skemabrik')).filter(isDayNoteBrick);
    if (notes.length === 0) return;
    total += notes.length;

    const parsed = notes.map(parseDayNote);
    const wrap = doc.createElement('div');
    wrap.className = 'il-day-notes';

    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.className = 'il-day-notes-chip';
    chip.setAttribute('aria-expanded', 'false');
    const chipLabel = doc.createElement('span');
    chipLabel.className = 'il-day-notes-chip-label';
    chipLabel.textContent = notes.length === 1 ? parsed[0].text : labels.count(notes.length);
    chip.title = parsed.map((note) => note.text).join('\n');
    chip.appendChild(chipLabel);
    chip.appendChild(chevron(doc));

    const list = doc.createElement('div');
    list.className = 'il-day-notes-list';
    notes.forEach((brick, idx) => {
      renderNote(brick, parsed[idx]);
      list.appendChild(brick);
    });

    const toggle = (open?: boolean) => {
      const next = open ?? !wrap.classList.contains('il-day-notes-open');
      wrap.classList.toggle('il-day-notes-open', next);
      chip.setAttribute('aria-expanded', String(next));
      badge?.setAttribute('aria-expanded', String(next));
    };
    chip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });

    wrap.appendChild(chip);
    wrap.appendChild(list);
    const host = (cell.firstElementChild as HTMLElement | null) ?? (cell as HTMLElement);
    host.insertBefore(wrap, host.firstChild);

    let badge: HTMLButtonElement | null = null;
    const header = headerCellFor(table, columnIndex);
    if (header && !header.querySelector('.il-day-notes-badge')) {
      badge = doc.createElement('button');
      badge.type = 'button';
      badge.className = 'il-day-notes-badge';
      badge.setAttribute('aria-expanded', 'false');
      badge.setAttribute('aria-label', labels.badgeTitle(notes.length));
      badge.title = `${labels.badgeTitle(notes.length)}\n${parsed.map((note) => note.text).join('\n')}`;
      badge.textContent = labels.count(notes.length);
      badge.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle();
      });
      header.appendChild(badge);
    }
  });
  return total;
}

/** Switch modes live (settings change). Collapses anything opened by hand. */
export function applyDayNotesMode(table: HTMLElement, mode: DayNotesMode): void {
  for (const cls of MODE_CLASSES) table.classList.remove(cls);
  table.classList.add(`il-daynotes-${mode}`);
  for (const wrap of Array.from(table.querySelectorAll('.il-day-notes-open'))) {
    wrap.classList.remove('il-day-notes-open');
  }
  for (const control of Array.from(table.querySelectorAll('.il-day-notes-chip, .il-day-notes-badge'))) {
    control.setAttribute('aria-expanded', 'false');
  }
}
