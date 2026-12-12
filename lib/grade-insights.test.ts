import { describe, expect, test } from 'bun:test';
import {
  applyWhatIf,
  buildProjection,
  countALevels,
  educationFromDiplomas,
  EXCLUDE,
  parseOfficialExamResult,
  reconcileWithOfficial,
  requiredOnOpenGrades,
  sanitizeWhatIf,
  splitSubject,
  summarize,
  type InsightColumn,
  type InsightGradeRow,
  type ProjectionItem,
} from './grade-insights';

// Synthetic data only — shapes mirror KaraktererPage's parsed grade report.
const COLS: InsightColumn[] = [
  { key: '1.standpunkt', label: '1.standpunkt' },
  { key: '2.standpunkt', label: '2.standpunkt' },
  { key: 'intern prøve', label: 'Intern prøve' },
  { key: 'årskarakter', label: 'Årskarakter' },
  { key: 'eksamenskarakter', label: 'Eksamenskarakter' },
];

const cell = (grade: string, weight?: string, xprs = '') => ({
  grade,
  tooltip: `${xprs ? `XPRSFag: ${xprs} ` : ''}Kilde: Karakter${weight ? ` Vægt: ${weight}` : ''}`,
});

function row(hold: string, fag: string, grades: InsightGradeRow['grades']): InsightGradeRow {
  return { hold, fag, grades };
}

describe('splitSubject', () => {
  test('separates subject, level and variant', () => {
    expect(splitSubject('Dansk A, Skriftlig')).toEqual({ subject: 'Dansk', level: 'A', variant: 'Skriftlig' });
    expect(splitSubject('Engelsk B, Mundtlig')).toEqual({ subject: 'Engelsk', level: 'B', variant: 'Mundtlig' });
    expect(splitSubject('Almen sprogforståelse, skr.')).toEqual({ subject: 'Almen sprogforståelse', level: null, variant: 'Skriftlig' });
    expect(splitSubject('Billedkunst C')).toEqual({ subject: 'Billedkunst', level: 'C', variant: '' });
  });
});

describe('buildProjection', () => {
  test('finished subject: årskarakter + eksamen with Lectio weights', () => {
    const items = buildProjection(
      [row('1g sa', 'Samfundsfag C, Mundtlig', { 'årskarakter': cell('7', '1'), eksamenskarakter: cell('10', '1') })],
      COLS,
    );
    expect(items).toHaveLength(2);
    expect(items.map((i) => [i.slot, i.source, i.value, i.weight, i.weightSource])).toEqual([
      ['aars', 'final', 7, 1, 'lectio'],
      ['eksamen', 'final', 10, 1, 'lectio'],
    ]);
  });

  test('unfinished subject uses the latest standpunkt as an estimate', () => {
    const items = buildProjection(
      [row('2x ma', 'Matematik A', { '1.standpunkt': cell('4', '2'), '2.standpunkt': cell('7', '2') })],
      COLS,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: 'standpunkt', column: '2.standpunkt', value: 7, weight: 2 });
  });

  test('without Lectio weights, § 66 level weights are split between skr/mdt', () => {
    const items = buildProjection(
      [
        row('2x da', 'Dansk A, Skriftlig', { '1.standpunkt': cell('7') }),
        row('2x da', 'Dansk A, Mundtlig', { '1.standpunkt': cell('10') }),
        row('2x ke', 'Kemi B', { '1.standpunkt': cell('4') }),
      ],
      COLS,
    );
    expect(items.map((i) => [i.subject, i.variant, i.weight, i.weightSource])).toEqual([
      ['Dansk', 'Skriftlig', 1, 'rule'],
      ['Dansk', 'Mundtlig', 1, 'rule'],
      ['Kemi', '', 1.5, 'rule'],
    ]);
  });

  test('level from the XPRS code when the name has none', () => {
    const items = buildProjection([row('1g me', 'Mediefag', { '1.standpunkt': cell('7', undefined, '5887C') })], COLS);
    expect(items[0].level).toBe('C');
    expect(items[0].weight).toBe(1);
  });

  test('intern prøve (NV) defaults to 0,25', () => {
    const items = buildProjection(
      [row('1g nv', 'Naturvidenskabeligt grundforløb', { 'intern prøve': cell('10') })],
      COLS,
    );
    expect(items).toEqual([
      expect.objectContaining({ slot: 'intern', value: 10, weight: 0.25, level: null }),
    ]);
  });

  test('årsprøve in a continuing subject is NOT on the bevis', () => {
    const cols = COLS.map((c) => (c.key === 'eksamenskarakter' ? { ...c, label: 'Eksamens-/årsprøvekarakter' } : c));
    const items = buildProjection(
      [row('1g bi', 'Biologi B', { '1.standpunkt': cell('7'), eksamenskarakter: cell('12') })],
      cols,
    );
    expect(items.map((i) => i.slot)).toEqual(['aars']);
  });

  test('…but with an årskarakter, the same column counts as the exam', () => {
    const cols = COLS.map((c) => (c.key === 'eksamenskarakter' ? { ...c, label: 'Eksamens-/årsprøvekarakter' } : c));
    const items = buildProjection(
      [row('1g bi', 'Biologi C', { 'årskarakter': cell('7'), eksamenskarakter: cell('12') })],
      cols,
    );
    expect(items.map((i) => i.slot)).toEqual(['aars', 'eksamen']);
  });

  test('"afsluttende" counts as the final årskarakter', () => {
    const items = buildProjection(
      [row('3x fy', 'Fysik B', { afsluttende: cell('10'), '2.standpunkt': cell('7') })],
      [...COLS, { key: 'afsluttende', label: 'Afsluttende års-/standpunktskarakter' }],
    );
    expect(items).toEqual([expect.objectContaining({ source: 'final', column: 'afsluttende', value: 10 })]);
  });

  test('bestået and placeholders: pass/fail kept but without value, dashes dropped', () => {
    const items = buildProjection(
      [
        row('1g id', 'Idræt C', { 'årskarakter': cell('Bestået') }),
        row('1g mu', 'Musik C', { '1.standpunkt': cell('-'), '2.standpunkt': cell('–') }),
      ],
      COLS,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ grade: 'Bestået', value: null });
  });

  test('bevis lines fill in subjects missing from the table, without double counting', () => {
    const items = buildProjection(
      [row('1g sa', 'Samfundsfag C, Mundtlig', { 'årskarakter': cell('7', '1') })],
      COLS,
      [
        { fag: 'Samfundsfag C', aarsVaegt: '1', aarsKarakter: '7', eksVaegt: '1', eksKarakter: '10' },
        { fag: 'Billedkunst C', aarsVaegt: '1', aarsKarakter: '12', eksVaegt: '-', eksKarakter: '' },
        { fag: 'Almen sprogforståelse, skr.', aarsVaegt: '0,25', aarsKarakter: '02', eksVaegt: '-', eksKarakter: '-' },
      ],
    );
    expect(items.map((i) => [i.subject, i.source, i.value, i.weight])).toEqual([
      ['Samfundsfag', 'final', 7, 1],
      ['Billedkunst', 'diploma', 12, 1],
      ['Almen sprogforståelse', 'diploma', 2, 0.25],
    ]);
  });

  test('empty input → empty projection', () => {
    expect(buildProjection([], [], [])).toEqual([]);
  });
});

function item(partial: Partial<ProjectionItem>): ProjectionItem {
  return {
    id: partial.id ?? Math.random().toString(36),
    subject: 'Fag',
    level: 'B',
    variant: '',
    hold: '',
    slot: 'aars',
    source: 'final',
    column: 'årskarakter',
    grade: '7',
    value: 7,
    weight: 1.5,
    weightSource: 'rule',
    ...partial,
  };
}

describe('summarize', () => {
  test('overall, per level and kvotient', () => {
    const items = [
      item({ subject: 'Dansk', level: 'A', value: 12, weight: 2 }),
      item({ subject: 'Kemi', level: 'B', value: 7, weight: 1.5 }),
      item({ subject: 'Musik', level: 'C', value: 4, weight: 1 }),
      item({ subject: 'NV', level: null, slot: 'intern', value: -3, weight: 0.25 }),
    ];
    const s = summarize(items, 'stx');
    // (24 + 10.5 + 4 - 0.75) / 4.75 = 7.947…
    expect(s.overall!.raw).toBeCloseTo(37.75 / 4.75, 6);
    expect(s.overall!.rounded).toBe(7.9);
    expect(s.byLevel.A!.raw).toBe(12);
    expect(s.byLevel.B!.raw).toBe(7);
    expect(s.byLevel.C!.raw).toBe(4);
    expect(s.byLevel.other!.raw).toBe(-3);
    expect(s.kvotient).toBe(7.9);
    expect(s.bonusFactor).toBe(1);
    expect(s.passes).toBe(true);
    expect(s.estimatedItems).toBe(0);
  });

  test('five distinct A-levels on stx gives × 1,03', () => {
    const subjects = ['Dansk', 'Matematik', 'Engelsk', 'Fysik', 'Kemi'];
    const items = subjects.flatMap((subject) => [
      item({ subject, level: 'A', value: 7, weight: 1, variant: 'Skriftlig' }),
      item({ subject, level: 'A', value: 7, weight: 1, variant: 'Mundtlig' }),
    ]);
    expect(countALevels(items)).toBe(5);
    const s = summarize(items, 'stx');
    expect(s.bonusFactor).toBe(1.03);
    expect(s.kvotient).toBe(7.2); // 7.0 × 1.03 = 7.21
    expect(s.nextBonus).toEqual({ needed: 1, factor: 1.06 });
  });

  test('pass/fail items are counted separately and never averaged', () => {
    const s = summarize([item({ value: 10 }), item({ grade: 'Bestået', value: null })], 'stx');
    expect(s.overall!.raw).toBe(10);
    expect(s.passFailItems).toBe(1);
    expect(s.countedItems).toBe(1);
  });

  test('failing average under 2,0 is flagged', () => {
    const s = summarize([item({ value: 0 }), item({ value: 2 }), item({ value: 4, weight: 0.5 })], 'stx');
    expect(s.overall!.raw).toBeLessThan(2);
    expect(s.passes).toBe(false);
  });

  test('no grades → nulls, not NaN', () => {
    const s = summarize([], 'unknown');
    expect(s.overall).toBeNull();
    expect(s.kvotient).toBeNull();
    expect(s.passes).toBeNull();
    expect(s.byLevel.A).toBeNull();
  });

  test('examOnly / finalOnly', () => {
    const s = summarize(
      [
        item({ slot: 'eksamen', value: 12 }),
        item({ source: 'standpunkt', value: 2 }),
        item({ value: 7 }),
      ],
      'stx',
    );
    expect(s.examOnly!.raw).toBe(12);
    expect(s.finalOnly!.raw).toBeCloseTo(9.5, 6);
    expect(s.estimatedItems).toBe(1);
  });
});

describe('what-if', () => {
  const base = [
    item({ id: 'a', subject: 'Dansk', level: 'A', value: 7, grade: '7', weight: 2 }),
    item({ id: 'b', subject: 'Kemi', level: 'B', value: 4, grade: '4', weight: 1.5, source: 'standpunkt' }),
  ];

  test('override replaces a grade and marks it', () => {
    const out = applyWhatIf(base, { overrides: { b: '12' }, added: [] });
    expect(out[1]).toMatchObject({ value: 12, grade: '12', overridden: true, originalGrade: '4' });
    expect(out[0].overridden).toBeUndefined();
  });

  test('EXCLUDE drops an item; invalid overrides are ignored', () => {
    expect(applyWhatIf(base, { overrides: { a: EXCLUDE }, added: [] }).map((i) => i.id)).toEqual(['b']);
    expect(applyWhatIf(base, { overrides: { a: 'banana' }, added: [] })[0].value).toBe(7);
  });

  test('added hypothetical grades use level weights', () => {
    const out = applyWhatIf(base, {
      overrides: {},
      added: [
        { id: 'h1', subject: 'Filosofi', level: 'C', slot: 'aars', grade: '10' },
        { id: 'h2', subject: 'SRP', level: null, slot: 'eksamen', grade: '12' },
        { id: 'h3', subject: '', level: 'A', slot: 'aars', grade: '12' }, // no name → ignored
        { id: 'h4', subject: 'X', level: 'A', slot: 'aars', grade: 'Bestået' }, // no value → ignored
      ],
    });
    expect(out.slice(2).map((i) => [i.subject, i.weight, i.source])).toEqual([
      ['Filosofi', 1, 'hypothetical'],
      ['SRP', 2, 'hypothetical'],
    ]);
  });

  test('average changes live with overrides', () => {
    const before = summarize(base, 'stx').overall!.raw;
    const after = summarize(applyWhatIf(base, { overrides: { b: '12' }, added: [] }), 'stx').overall!.raw;
    expect(before).toBeCloseTo((14 + 6) / 3.5, 6);
    expect(after).toBeCloseTo((14 + 18) / 3.5, 6);
  });

  test('sanitizeWhatIf drops stale ids and junk from storage', () => {
    const state = sanitizeWhatIf(
      {
        overrides: { a: '10', gone: '12', b: 'nope', c: EXCLUDE },
        added: [
          { id: 'h', subject: 'Filosofi', level: 'C', slot: 'aars', grade: '7' },
          { id: 'x', subject: 'Bad', level: 'Z', slot: 'weird', grade: '99' },
          null,
          'string',
        ],
      },
      new Set(['a', 'b', 'c']),
    );
    expect(state.overrides).toEqual({ a: '10', c: EXCLUDE });
    expect(state.added).toEqual([{ id: 'h', subject: 'Filosofi', level: 'C', slot: 'aars', grade: '7', weight: undefined }]);
    expect(sanitizeWhatIf(null, new Set())).toEqual({ overrides: {}, added: [] });
    expect(sanitizeWhatIf('garbage', new Set())).toEqual({ overrides: {}, added: [] });
  });
});

describe('requiredOnOpenGrades', () => {
  test('average needed on standpunkt-only subjects to hit a target', () => {
    const items = [
      item({ value: 10, weight: 2, source: 'final' }),
      item({ value: 4, weight: 2, source: 'standpunkt' }),
    ];
    // target 11: (11*4 - 20) / 2 = 12
    expect(requiredOnOpenGrades(items, 11, 1)).toBe(12);
    // with bonus 1.03 the foreløbige target shrinks
    expect(requiredOnOpenGrades(items, 10.3, 1.03)!).toBeCloseTo(10, 6);
  });

  test('null when nothing is open', () => {
    expect(requiredOnOpenGrades([item({ value: 7 })], 9, 1)).toBeNull();
  });

  test('a what-if override counts as decided', () => {
    const items = applyWhatIf([item({ id: 'x', grade: '4', value: 4, weight: 2, source: 'standpunkt' })], {
      overrides: { x: '7' },
      added: [],
    });
    expect(requiredOnOpenGrades(items, 9, 1)).toBeNull();
  });
});

describe('educationFromDiplomas', () => {
  test('first recognised name wins', () => {
    expect(educationFromDiplomas(['', 'STX v2'])).toBe('stx');
    expect(educationFromDiplomas([])).toBe('unknown');
  });
});

describe("reconcileWithOfficial (Lectio's Eksamensresultat wins)", () => {
  // Mirrors the real case: Lectio counts only the final bevis lines (6,6),
  // our projection also counts standpunkt guesses for unfinished subjects (6,8).
  const final = [
    item({ id: 'bk', subject: 'Billedkunst', level: 'C', value: 7, weight: 1, source: 'diploma' }),
    item({ id: 'sa', subject: 'Samfundsfag', level: 'C', value: 7, weight: 1, source: 'diploma' }),
    item({ id: 'sae', subject: 'Samfundsfag', level: 'C', slot: 'eksamen', value: 7, weight: 1, source: 'diploma' }),
    item({ id: 'asf', subject: 'Almen sprogforståelse', level: null, value: 4, weight: 0.25, source: 'diploma' }),
    item({ id: 'nv', subject: 'Naturvidenskabeligt grundforløb', level: null, value: 4, weight: 0.25, source: 'diploma' }),
  ];
  const guesses = [
    item({ id: 'fy', subject: 'Fysik', level: 'C', value: 10, weight: 1, source: 'standpunkt' }),
    item({ id: 'ke', subject: 'Kemi', level: 'B', value: 10, weight: 1.5, source: 'standpunkt' }),
  ];
  const official = { ekskl: 6.6, inkl: null };

  test('our final-only average matches Lectio (sanity check of the weights)', () => {
    expect(summarize(final, 'stx').overall!.rounded).toBe(6.6);
  });

  test('official result is the headline; ours is a labelled standpunkt estimate', () => {
    const s = summarize([...final, ...guesses], 'stx');
    const v = reconcileWithOfficial(s, official, false)!;
    expect(v.headline).toBe(6.6);
    expect(v.headlineSource).toBe('lectio');
    expect(v.estimate).toBe(s.overall!.rounded);
    expect(v.estimate).not.toBe(6.6);
    expect(v.estimateReason).toBe('standpunkt');
    expect(v.kvotientIsEstimate).toBe(true);
    expect(v.kvotient).toBe(s.kvotient);
  });

  test('everything final: no second number, kvotient from Lectio', () => {
    const s = summarize(final, 'stx');
    const v = reconcileWithOfficial(s, official, false)!;
    expect(v.headline).toBe(6.6);
    expect(v.estimate).toBeNull();
    expect(v.estimateReason).toBeNull();
    expect(v.kvotient).toBe(6.6);
    expect(v.kvotientIsEstimate).toBe(false);
  });

  test('everything final but our rule weights disagree: Lectio still wins, ours hidden', () => {
    const s = summarize([item({ value: 12, weight: 2 }), item({ value: 2, weight: 1 })], 'stx');
    const v = reconcileWithOfficial(s, { ekskl: 7.0, inkl: null }, false)!;
    expect(v.headline).toBe(7.0);
    expect(v.estimate).toBeNull();
  });

  test("Lectio's own inkl. bonus is used for the kvotient when shown", () => {
    const s = summarize(final, 'stx');
    expect(reconcileWithOfficial(s, { ekskl: 6.6, inkl: 6.8 }, false)!.kvotient).toBe(6.8);
  });

  test('what-if changes show as an estimate under the official headline', () => {
    const s = summarize(final, 'stx');
    const v = reconcileWithOfficial(s, official, true)!;
    expect(v.headline).toBe(6.6);
    expect(v.estimateReason).toBe('whatif');
    expect(v.estimate).toBe(6.6);
  });

  test('no official result: our projection is the headline, flagged as estimate', () => {
    const s = summarize([...final, ...guesses], 'stx');
    const v = reconcileWithOfficial(s, null, false)!;
    expect(v.headlineSource).toBe('estimate');
    expect(v.headline).toBe(s.overall!.rounded);
    expect(v.estimate).toBeNull();
    expect(v.kvotientIsEstimate).toBe(true);
  });

  test('nothing to show → null', () => {
    expect(reconcileWithOfficial(summarize([], 'stx'), null, false)).toBeNull();
  });
});

describe('parseOfficialExamResult', () => {
  test('plain and ekskl/inkl forms', () => {
    expect(parseOfficialExamResult('Eksamensresultat: 6,6')).toEqual({ ekskl: 6.6, inkl: null });
    expect(parseOfficialExamResult('Eksamensresultat ekskl. bonus: 6,9 Eksamensresultat inkl. evt. bonus: 7,2')).toEqual({ ekskl: 6.9, inkl: 7.2 });
    expect(parseOfficialExamResult('ekskl. bonus: 6,9 inkl. evt. bonus: 6,9')).toEqual({ ekskl: 6.9, inkl: null });
  });
  test('empty / no number → null', () => {
    expect(parseOfficialExamResult('')).toBeNull();
    expect(parseOfficialExamResult('Eksamensresultat')).toBeNull();
  });
});
