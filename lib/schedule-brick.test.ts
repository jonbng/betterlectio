import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { brickAccessibleLabel, parseBrickParts, renderEnhancedBrick, titleLinesForHeight } from './schedule-brick';

// Synthetic markup mirroring the live 2026-12 SkemaNy brick shapes. Names,
// ids and rooms are invented.

function brick(cls: string, inner: string, style = 'position:absolute; top:0.64em; left:0.55em;height:6.36em;width:9.09em;') {
  const { document } = parseHTML(`<html><body><a class="s2skemabrik s2bgbox ${cls} s2brik" style="${style}" data-tooltip="x">
<div class="s2skemabrikInnerContainer">${inner}</div></a></body></html>`);
  const a = document.querySelector('a') as unknown as HTMLElement;
  return { a, inner: a.querySelector('.s2skemabrikInnerContainer') as HTMLElement, content: a.querySelector('.s2skemabrikcontent') as HTMLElement };
}

const holdLine = `<span data-lectioContextCard="HE111">1x Ab</span> • <span data-lectioContextCard="T222">XY</span> • R12`;

describe('parseBrickParts', () => {
  test('plain lesson: hold, teacher, room; no title', () => {
    const { content } = brick('s2normal', `<div class="s2skemabrikcontent">\n${holdLine}</div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('');
    expect(p.holdEls.map((e) => e.textContent)).toEqual(['1x Ab']);
    expect(p.teacherEls.map((e) => e.textContent)).toEqual(['XY']);
    expect(p.room).toBe('R12');
  });

  test('title before the hold line keeps the room (regression: room was read from line 1)', () => {
    const { content } = brick('s2normal', `<div class="s2skemabrikcontent">
<span style='word-wrap:break-word;'>Temadag og så videre</span>
<span data-lectioContextCard="HE1">Fælles 1</span> <span data-lectioContextCard="HE2">Fælles 2</span> • <span data-lectioContextCard="T1">AA</span> <span data-lectioContextCard="T2">BB</span> • Aula</div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('Temadag og så videre');
    expect(p.holdEls).toHaveLength(2);
    expect(p.teacherEls).toHaveLength(2);
    expect(p.room).toBe('Aula');
  });

  test('changed brick with the title after the hold line', () => {
    const { content } = brick('s2changed', `<div class="s2skemabrikcontent">\n${holdLine}\n<span style='word-wrap:break-word;'>Omlagt: projekt</span></div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('Omlagt: projekt');
    expect(p.room).toBe('R12');
  });

  test('no room when the last segment is a context card', () => {
    const { content } = brick('s2normal', `<div class="s2skemabrikcontent">
<span style='word-wrap:break-word;'>Husmøde</span>
<span data-lectioContextCard="HE9">Kost</span> • <span data-lectioContextCard="T9">QQ</span></div>`);
    expect(parseBrickParts(content).room).toBe('');
  });

  test('exam brick: title and bold room', () => {
    const { content } = brick('s2bgboxeksamen s2normal', `<div class="s2timeline">09:00-15:00</div><div class="s2skemabrikcontent">
<span style='word-wrap:break-word;'>1x Ab skr. prv.</span>
<b>HAL</b></div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('1x Ab skr. prv.');
    expect(p.holdEls).toHaveLength(0);
    expect(p.room).toBe('HAL');
  });

  test('forside one-line shape with title in the middle', () => {
    const { content } = brick('s2normal', `<div class="s2skemabrikcontent">09:50-10:05 - <span style='white-space:nowrap;'>Morgensang</span> - <span data-lectioContextCard="HE5">Alle</span> • <span data-lectioContextCard="T5">KK</span> • FE</div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('Morgensang');
    expect(p.room).toBe('FE');
  });

  test('forside module shape without title', () => {
    const { content } = brick('s2cancelled', `<div class="s2skemabrikcontent">1. modul - ${holdLine}</div>`);
    const p = parseBrickParts(content);
    expect(p.title).toBe('');
    expect(p.room).toBe('R12');
  });

  test('tooltip room fallback', () => {
    const { content } = brick('s2normal', `<div class="s2skemabrikcontent"><span style='word-wrap:break-word;'>Ekskursion</span></div>`);
    expect(parseBrickParts(content, 'Ekskursion\n1/1-2027 08:00 til 15:00\nLokale: Museum\n\nNote:\nLokale: andet').room).toBe('Museum');
  });
});

describe('titleLinesForHeight', () => {
  test('scales with brick height and stays within 1..5', () => {
    expect(titleLinesForHeight(null)).toBe(2);
    expect(titleLinesForHeight(6.36)).toBeGreaterThanOrEqual(2);
    expect(titleLinesForHeight(22.9)).toBe(5);
    expect(titleLinesForHeight(2.55, true)).toBeGreaterThanOrEqual(1);
    expect(titleLinesForHeight(2.55, true)).toBeLessThanOrEqual(2);
  });
});

describe('renderEnhancedBrick', () => {
  const holdName = (code: string) => (code === '1x Ab' ? 'Abfag' : code);

  test('titled brick: title first, holds after, status badge in the bottom row', () => {
    const { a, inner, content } = brick('s2changed', `<span class="s2skemabrikIcons"><span class="ls-fonticon ls-note">sms</span></span><div class="s2skemabrikcontent">\n${holdLine}\n<span style='word-wrap:break-word;'>Prøve i kapitel 3</span></div>`);
    const parts = parseBrickParts(content);
    const icons = inner.querySelector('.s2skemabrikIcons') as HTMLElement;
    renderEnhancedBrick(a, inner, parts, { holdName, icons });
    const title = inner.querySelector('.il-brick-title');
    expect(title?.textContent).toBe('Prøve i kapitel 3');
    expect(inner.firstElementChild?.contains(title as Node)).toBe(true);
    expect(inner.querySelector('.il-brick-room')?.textContent).toBe('R12');
    const row = inner.querySelector('.il-brick-holds-row');
    expect(row?.querySelector('.il-brick-changed-badge')?.textContent).toBe('Ændret');
    expect(row?.querySelector('.il-brick-holds')?.textContent).toBe('Abfag · XY');
    expect(row?.querySelector('.il-brick-icons')).not.toBeNull();
    expect(a.classList.contains('il-titled')).toBe(true);
    expect(inner.style.getPropertyValue('--il-title-lines')).not.toBe('');
    // Context-card spans are moved, not recreated.
    expect(parts.holdEls[0].parentElement?.closest('.il-brick-holds-row')).not.toBeNull();
  });

  test('untitled brick keeps subject-first layout and every hold', () => {
    const { a, inner, content } = brick('s2normal s2optional', `<div class="s2skemabrikcontent">
<span data-lectioContextCard="HE1">1x Ab</span> <span data-lectioContextCard="HE2">2y Cd</span> • <span data-lectioContextCard="T1">XY</span> • R1</div>`);
    renderEnhancedBrick(a, inner, parseBrickParts(content), { holdName });
    expect(inner.querySelector('.il-brick-subject')?.textContent).toBe('Abfag, 2y Cd');
    expect(inner.querySelector('.il-brick-optional-badge')?.textContent).toBe('Valgfri');
    expect(inner.querySelector('.il-brick-meta')?.textContent).toBe('XY');
    expect(a.classList.contains('il-titled')).toBe(false);
  });

  test('short titled brick is marked il-short', () => {
    const { a, inner, content } = brick('s2normal', `<div class="s2skemabrikcontent"><span style='word-wrap:break-word;'>Morgensang</span>\n${holdLine}</div>`, 'top:7em;height:2.55em;width:4.36em;');
    renderEnhancedBrick(a, inner, parseBrickParts(content), { holdName });
    expect(a.classList.contains('il-short')).toBe(true);
  });

  test('narrow-safe: title lines reserve a line for the room badge, aria-label carries the tooltip', () => {
    const { a, inner, content } = brick('s2normal', `<div class="s2skemabrikcontent"><span style='word-wrap:break-word;'>Fællessang i salen</span>\n${holdLine}</div>`);
    a.setAttribute('data-tooltip', 'Fællessang i salen\n14/12-2026 09:50 til 10:05\nHold: Alle\nLokale: R12\n\nNote:\nlang tekst');
    renderEnhancedBrick(a, inner, parseBrickParts(content), { holdName });
    const lines = Number(inner.style.getPropertyValue('--il-title-lines'));
    expect(Number(inner.style.getPropertyValue('--il-title-lines-tight'))).toBe(Math.max(1, lines - 1));
    expect(a.getAttribute('aria-label')).toBe('Fællessang i salen, 14/12-2026 09:50 til 10:05, Hold: Alle, Lokale: R12');
  });

  test('cancelled wins over changed', () => {
    const { a, inner, content } = brick('s2cancelled s2changed', `<div class="s2skemabrikcontent">${holdLine}</div>`);
    renderEnhancedBrick(a, inner, parseBrickParts(content), { holdName });
    expect(inner.querySelector('.il-brick-cancelled-badge')).not.toBeNull();
    expect(inner.querySelector('.il-brick-changed-badge')).toBeNull();
  });
});

describe('brickAccessibleLabel', () => {
  test('first tooltip block only, whitespace collapsed', () => {
    expect(brickAccessibleLabel('A  b\r\n1/1 08:10 til 09:50\n\nLektier:\n- x')).toBe('A b, 1/1 08:10 til 09:50');
    expect(brickAccessibleLabel('')).toBe('');
  });
});
