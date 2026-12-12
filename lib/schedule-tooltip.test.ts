import { describe, expect, test } from 'bun:test';
import { parseTooltip } from './schedule-tooltip';

// Synthetic tooltips in Lectio's 2026-12 order (Lektier, Øvrigt indhold,
// Note last). Names and texts are invented.

describe('parseTooltip', () => {
  test('cancelled prefix is a flag, not the title', () => {
    const d = parseTooltip('Aflyst!\n8/12-2026 10:05 til 11:45\nHold: 1x Ab\nLærer: Test Person (TP)\nLokale: R1\n\nNote:\nTP er censor');
    expect(d.cancelled).toBe(true);
    expect(d.changed).toBe(false);
    expect(d.title).toBe('');
    expect(d.room).toBe('R1');
    expect(d.note).toBe('TP er censor');
  });

  test('note after homework is kept (regression: dropped when Lektier came first)', () => {
    const d = parseTooltip([
      '7/12-2026 10:05 til 11:45',
      'Hold: 1x Ab',
      'Lærer: Test Person (TP)',
      'Lokale: 23',
      '',
      'Lektier:',
      '- Bog, 22-23',
      '    (læs side 23)',
      '',
      'Note:',
      'lav mindmap færdig',
    ].join('\n'));
    expect(d.homework).toEqual([{ label: 'Bog, 22-23', description: 'læs side 23' }]);
    expect(d.note).toBe('lav mindmap færdig');
  });

  test('multi-paragraph note and øvrigt indhold before it', () => {
    const d = parseTooltip([
      'Ændret!',
      'Klar til prøve',
      '9/12-2026 12:25 til 14:05',
      'Hold: 1x Ab',
      'Lærere: AA, BB',
      'Lokaler: R1, R2',
      '',
      'Øvrigt indhold:',
      '- Sæt.pdf [...]',
      '',
      'Note:',
      'Vi regner opgaver.',
      '',
      'En ekstra lærer hjælper.',
    ].join('\n'));
    expect(d.changed).toBe(true);
    expect(d.title).toBe('Klar til prøve');
    expect(d.teachers).toEqual(['AA', 'BB']);
    expect(d.room).toBe('R1, R2');
    expect(d.otherContent).toEqual([{ label: 'Sæt.pdf [...]', description: '' }]);
    expect(d.homework).toEqual([]);
    expect(d.note).toBe('Vi regner opgaver.\n\nEn ekstra lærer hjælper.');
  });

  test('homework then øvrigt indhold stay separate, wrapped descriptions join', () => {
    const d = parseTooltip([
      '7/12-2026 12:25 til 14:05',
      'Hold: 1x Ke',
      '',
      'Lektier:',
      '- Opgave 3.1 [...]',
      '    (Hvis du ikke',
      '    blev færdig)',
      '- Medbring høretelefoner [...]',
      '',
      'Øvrigt indhold:',
      '- Video 1 [...]',
      '    (varighed 9:06)',
    ].join('\n'));
    expect(d.homework.map((h) => h.label)).toEqual(['Opgave 3.1 [...]', 'Medbring høretelefoner [...]']);
    expect(d.homework[0].description).toBe('Hvis du ikke blev færdig');
    expect(d.otherContent).toEqual([{ label: 'Video 1 [...]', description: 'varighed 9:06' }]);
  });

  test('exam note with embedded meta-looking lines stays in the note', () => {
    const d = parseTooltip('1x Ab skr. prv.\n10/12-2026 09:00 til 15:00\nLokale: HAL\n\nNote:\nSkriftlig prøve\nLokale: HAL\nElever: Someone (1x 1)');
    expect(d.title).toBe('1x Ab skr. prv.');
    expect(d.room).toBe('HAL');
    expect(d.students).toBe('');
    expect(d.note).toBe('Skriftlig prøve\nLokale: HAL\nElever: Someone (1x 1)');
  });
});
