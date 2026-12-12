import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { applyDayNotesMode, enhanceDayNotes, isDayNoteBrick, parseDayNote } from './schedule-day-notes';

// Synthetic markup in the live 2026-12 shape. Texts are invented.
const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/\n/g, '&#10;');

function note(text: string, tooltip: string, opts: { time?: string; cls?: string } = {}) {
  return `<a class='s2skemabrik s2normal ${opts.cls ?? 's2dagsbemaerkning'}' style='width:9.09em;' data-tooltip='${attr(tooltip)}'>
<div><div class="s2skema-top-separator s2skemabrikcontent"><div class='separator-dot'> • </div><span class='separator-value'>${opts.time ?? ''}</span> <span class='separator-undervalue'>${text}</span></div></div></a>`;
}

const activity = `<a href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=5" class="s2skemabrik s2normal s2brik" data-brikid="ABS5" data-tooltip="Tur&#10;14/12-2026 06:30 til 18/12-2026 15:00"><div><div class="s2skema-top-separator s2skemabrikcontent"><span class="separator-value">...-...</span> <span class="separator-undervalue">Tur</span></div></div></a>`;

function week(cells: string[]) {
  const { document } = parseHTML(`<html><body><table class="s2skema"><tbody>
  <tr class="s2dayHeader"><td></td>${cells.map((_, i) => `<td>Dag ${i}</td>`).join('')}</tr>
  <tr><td class="s2infoHeader"></td>${cells.map((c) => `<td class="s2infoHeader s2skemabrikcontainer"><div style="position:relative;">${c}</div></td>`).join('')}</tr>
  <tr><td></td>${cells.map((_, i) => `<td data-date="2026-12-1${4 + i}"></td>`).join('')}</tr>
  </tbody></table></body></html>`);
  return document.querySelector('table') as unknown as HTMLElement;
}

const labels = { count: (n: number) => `${n} noter`, badgeTitle: (n: number) => `${n} dagsnoter` };

describe('day note parsing', () => {
  test('text, time and extra tooltip lines', () => {
    const t = week([note('Juleafslutning', 'Juleafslutning\n18/12-2026 Hele dagen\n\nMød i hallen\nkl. 9', { time: '09:00' })]);
    const brick = t.querySelector('a') as Element;
    expect(isDayNoteBrick(brick)).toBe(true);
    expect(parseDayNote(brick)).toEqual({ text: 'Juleafslutning', time: '09:00', details: ['Mød i hallen', 'kl. 9'] });
  });

  test('older class-less notes count, activities do not', () => {
    const t = week([note('Temauge', 'Temauge\n14/9-2026 Hele dagen', { cls: '' }) + activity]);
    const [a, b] = Array.from(t.querySelectorAll('a'));
    expect(isDayNoteBrick(a)).toBe(true);
    expect(isDayNoteBrick(b)).toBe(false);
  });
});

describe('enhanceDayNotes', () => {
  test('wraps notes per day, leaves activities, adds header badges', () => {
    const t = week([
      note('A', 'A\n14/12-2026 Hele dagen'),
      '',
      note('B', 'B\n16/12-2026 Hele dagen') + note('C', 'C\n16/12-2026 Hele dagen') + activity,
    ]);
    expect(enhanceDayNotes(t, 'compact', labels)).toBe(3);
    const wraps = t.querySelectorAll('.il-day-notes');
    expect(wraps).toHaveLength(2);
    expect(wraps[0].querySelector('.il-day-notes-chip-label')?.textContent).toBe('A');
    expect(wraps[1].querySelector('.il-day-notes-chip-label')?.textContent).toBe('2 noter');
    expect(wraps[1].querySelectorAll('.il-day-note')).toHaveLength(2);
    // The activity stays outside the notes block.
    const activityEl = Array.from(t.querySelectorAll('a')).find((a) => a.getAttribute('data-brikid'));
    expect(activityEl?.closest('.il-day-notes')).toBeNull();
    // Badges sit in the matching day-header columns (1 and 3).
    const headers = t.querySelector('tr.s2dayHeader')!.children;
    expect(headers[1].querySelector('.il-day-notes-badge')?.textContent).toBe('1 noter');
    expect(headers[2].querySelector('.il-day-notes-badge')).toBeNull();
    expect(headers[3].querySelector('.il-day-notes-badge')).not.toBeNull();
    expect(t.classList.contains('il-daynotes-compact')).toBe(true);
  });

  test('is idempotent and modes switch live', () => {
    const t = week([note('A', 'A\n14/12-2026 Hele dagen')]);
    enhanceDayNotes(t, 'full', labels);
    expect(enhanceDayNotes(t, 'full', labels)).toBe(1);
    expect(t.querySelectorAll('.il-day-notes')).toHaveLength(1);
    expect(t.querySelectorAll('.il-day-notes-badge')).toHaveLength(1);
    const wrap = t.querySelector('.il-day-notes')!;
    wrap.classList.add('il-day-notes-open');
    applyDayNotesMode(t, 'hidden');
    expect(t.classList.contains('il-daynotes-hidden')).toBe(true);
    expect(t.classList.contains('il-daynotes-full')).toBe(false);
    expect(wrap.classList.contains('il-day-notes-open')).toBe(false);
  });

  test('a week without info row or notes is a no-op', () => {
    const t = week(['', '']);
    expect(enhanceDayNotes(t, 'full', labels)).toBe(0);
    expect(t.querySelector('.il-day-notes')).toBeNull();
  });
});
