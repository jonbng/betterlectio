import { describe, expect, test } from 'bun:test';
import { buildRecipientDirectory, foldDanish, searchRecipients, splitRecipientTitle } from './beskeder-recipient-search';

// DropDown.aspx item shape: [title, key, …, shortName (7), longName (8)].
const item = (title: string, key: string, short = '', long = '') => [title, key, null, null, null, null, null, short, long];

const dir = buildRecipientDirectory([
  item('Lars Hansen (LH)', 'T100', 'LH', 'Lars Hansen'),
  item('Søren Ågård (SÅ)', 'T101', 'SÅ', 'Søren Ågård'),
  item('Lise Holm 2x (2025 2x)', 'S200'),
  item('Æble Ørsted 1g', 'S201'),
  item('Holdet 3x Ma', 'H300'),
  item('Gruppen Kor', 'G400'),
  item('Lars Hansen (LH)', 'T100', 'LH', 'Lars Hansen'), // duplicate key
]);

describe('recipient search', () => {
  test('folds Danish letters', () => {
    expect(foldDanish('Søren Ågård Æble')).toBe('soren aagaard aeble');
  });
  test('teacher initials match the short name first [1e262c0d]', () => {
    expect(searchRecipients(dir, 'lh')[0].key).toBe('T100');
    expect(searchRecipients(dir, 'SÅ')[0].key).toBe('T101');
    expect(searchRecipients(dir, 'sa')[0].key).toBe('T101');
  });
  test('accent-folded and every word must match', () => {
    expect(searchRecipients(dir, 'soren aga').map((o) => o.key)).toEqual(['T101']);
    expect(searchRecipients(dir, 'aeble orsted').map((o) => o.key)).toEqual(['S201']);
    expect(searchRecipients(dir, 'lars holm')).toEqual([]);
  });
  test('prefix matches rank above substring matches', () => {
    const keys = searchRecipients(dir, 'hol').map((o) => o.key);
    expect(keys.slice(0, 2).sort()).toEqual(['H300', 'S200']);
  });
  test('dedupes, excludes chosen recipients and caps at 8', () => {
    expect(dir.filter((o) => o.key === 'T100')).toHaveLength(1);
    expect(searchRecipients(dir, 'lars', { exclude: new Set(['T100']) })).toEqual([]);
    const many = buildRecipientDirectory(Array.from({ length: 20 }, (_, i) => item(`Elev Nr${i}`, `S${i}`)));
    expect(searchRecipients(many, 'elev')).toHaveLength(8);
  });
  test('kinds from the key prefix', () => {
    expect(dir.map((o) => o.kind)).toEqual(['teacher', 'teacher', 'student', 'student', 'hold', 'group']);
  });
  test('aliases (preferred names) are searchable', () => {
    expect(searchRecipients(dir, 'lissi', { aliases: (o) => (o.key === 'S200' ? ['Lissi Holm'] : []) })[0].key).toBe('S200');
  });
});

describe('splitRecipientTitle', () => {
  test('strips the "(k)" marker (even without a space) and keeps the class as detail', () => {
    expect(splitRecipientTitle('Anna Bang-Olsen(k) (2y 04)')).toEqual({ name: 'Anna Bang-Olsen', detail: '2y 04' });
    expect(splitRecipientTitle('Anna Bang-Olsen (k) (2y 04)')).toEqual({ name: 'Anna Bang-Olsen', detail: '2y 04' });
  });

  test('teacher initials become the detail', () => {
    expect(splitRecipientTitle('Lars Hansen (LH)')).toEqual({ name: 'Lars Hansen', detail: 'LH' });
  });

  test('a bare "(k)" leaves no detail', () => {
    expect(splitRecipientTitle('Mia Holm(k)')).toEqual({ name: 'Mia Holm', detail: '' });
  });

  test('titles without parentheses are unchanged', () => {
    expect(splitRecipientTitle('2y Matematik')).toEqual({ name: '2y Matematik', detail: '' });
  });
});
