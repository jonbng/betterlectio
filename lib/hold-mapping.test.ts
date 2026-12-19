import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
};
(globalThis as any).window ??= {};
(globalThis as any).window.location = { pathname: '/lectio/1/SkemaNy.aspx', origin: 'https://www.lectio.dk' };

const mapping = await import('./hold-mapping');
type SupabaseLessonMappingRow = import('./hold-mapping').SupabaseLessonMappingRow;

function row(canonicalKey: string, defaultName: string, overrideName: string | null = null): SupabaseLessonMappingRow {
  return {
    canonical_key: canonicalKey,
    default_color_hue: null,
    default_icon: null,
    default_name: defaultName,
    override_color_hue: null,
    override_display_name: overrideName,
    override_icon: null,
    display_color_hue: null,
    display_icon: null,
    display_name: overrideName ?? defaultName,
    is_overridden: overrideName !== null,
    mapping_id: `m-${canonicalKey}`,
    override_id: null,
    school_id: 1,
    student_id: 'S1',
    updated_at: '2026-12-01T00:00:00Z',
  };
}

beforeEach(() => {
  storage.clear();
  mapping.clearHoldMappings();
});

describe('ambiguous subject codes', () => {
  test('`er` is not guessed as Erhvervsøkonomi without school evidence', () => {
    mapping.registerHold('2x er');
    assert.equal(mapping.getCanonicalHoldKey('2x er'), 'er');
    assert.equal(mapping.getHoldDisplayName('2x er'), 'ER');
  });

  test('business-school subjects make `er` Erhvervsjura', () => {
    mapping.registerHold('2x vø');
    mapping.registerHold('2x er');
    assert.equal(mapping.getHoldDisplayName('2x er'), 'Erhvervsjura');
  });

  test('STX-only subjects make `er` Erhvervsøkonomi', () => {
    mapping.registerHold('1x at');
    mapping.registerHold('2x er');
    assert.equal(mapping.getHoldDisplayName('2x er'), 'Erhvervsøkonomi');
  });

  test("Lectio's own grade-report subject name wins and updates an existing row", () => {
    mapping.registerHold('1x at');
    mapping.registerHold('2x er');
    assert.equal(mapping.getHoldDisplayName('2x er'), 'Erhvervsøkonomi');
    assert.equal(mapping.learnHoldSubjectNames([{ hold: '2x er', fag: 'Erhvervsjura B, Mundtlig' }]), true);
    assert.equal(mapping.getHoldDisplayName('3x er'), 'Erhvervsjura');
    // Same canonical key, so existing per-student overrides keep applying.
    assert.equal(mapping.getCanonicalHoldKey('3x er'), 'er');
  });

  test('the shared legacy guess is ignored, a student rename is kept', () => {
    mapping.applySupabaseLessonMappings([row('er', 'Erhvervsøkonomi')]);
    assert.equal(mapping.getLessonMappingSnapshot('er')?.defaultName, 'ER');
    mapping.applySupabaseLessonMappings([row('er', 'Erhvervsøkonomi', 'Erhvervsret')]);
    assert.equal(mapping.getHoldDisplayName('2x er'), 'Erhvervsret');
  });

  test('a shared row written with evidence names the code', () => {
    mapping.applySupabaseLessonMappings([row('er', 'Erhvervsjura')]);
    assert.equal(mapping.getHoldDisplayName('2x er'), 'Erhvervsjura');
  });
});

describe('Kultur- og samfundsfag', () => {
  test('KS sub-subjects keep separate identities in every notation', () => {
    assert.equal(mapping.getCanonicalHoldKey('2vhf ks-sa'), 'sa');
    assert.equal(mapping.getCanonicalHoldKey('2vhf ks-Hi'), 'hi');
    assert.equal(mapping.getCanonicalHoldKey('2hf ks-re'), 're');
    assert.equal(mapping.getCanonicalHoldKey('2hf KS sa'), 'sa');
    assert.equal(mapping.getCanonicalHoldKey('KS hi'), 'hi');
    assert.equal(mapping.getCanonicalHoldKey('2hf ks'), 'ks');
  });
});

describe('holds the dictionary cannot name', () => {
  test('cross-class holds appear in Fag settings and can be named and coloured locally', () => {
    mapping.registerHold('ValgInf');
    const holdRow = mapping.getAllHolds().find((item) => item.kind === 'hold');
    assert.ok(holdRow);
    assert.equal(holdRow.codeLabel, 'ValgInf');
    assert.equal(holdRow.subjectKey, mapping.getSubjectIdentityKey('ValgInf'));

    mapping.setHoldColorHue(holdRow.id, holdRow.kind, 132);
    mapping.setHoldDisplayName(holdRow.id, holdRow.kind, 'Informatik');
    assert.equal(mapping.getHoldHue('ValgInf'), 132);
    assert.equal(mapping.getHoldDisplayName('ValgInf'), 'Informatik');
    assert.equal(mapping.hasHoldMapping('ValgInf'), true);
    // Never part of the shared per-school rows mobile clients read.
    assert.equal(mapping.getAllLessonMappingSnapshots().length, 0);
  });

  test('grade-report names label unknown holds', () => {
    mapping.registerHold('sp 2g');
    mapping.learnHoldSubjectNames([{ hold: 'sp 2g', fag: 'Spansk A' }]);
    assert.equal(mapping.getHoldDisplayName('sp 2g'), 'Spansk');
  });

  test('ignored holds are not listed', () => {
    mapping.registerHold('Alle elever');
    assert.equal(mapping.getAllHolds().length, 0);
  });
});

describe('stale shared subjects', () => {
  test('school rows the student never uses leave the list, customised ones stay', () => {
    mapping.applySupabaseLessonMappings([row('ap', 'Almen sprogforståelse'), row('fy', 'Fysik', 'Fys')]);
    assert.deepEqual(mapping.getAllHolds().map((item) => item.id).sort(), ['ap', 'fy']);
    mapping.registerHold('2x ma');
    assert.deepEqual(mapping.getAllHolds().map((item) => item.id).sort(), ['fy', 'ma']);
  });
});

describe('picking a hue with Fagfarver off', () => {
  test('only a real hue on a disabled schedule switches subject colours on', () => {
    assert.equal(mapping.shouldEnableSubjectColors(200, false), true);
    assert.equal(mapping.shouldEnableSubjectColors(0, false), true);
    assert.equal(mapping.shouldEnableSubjectColors(200, true), false);
    assert.equal(mapping.shouldEnableSubjectColors(null, false), false);
    assert.equal(mapping.shouldEnableSubjectColors(null, true), false);
  });

  test('saves the hue and turns subject colours on once', () => {
    mapping.registerHold('ValgInf');
    const holdRow = mapping.getAllHolds().find((item) => item.kind === 'hold');
    assert.ok(holdRow);
    let enabled = 0;
    const result = mapping.pickHoldColorHue(holdRow.id, holdRow.kind, 132, {
      subjectColorsEnabled: false,
      enableSubjectColors: () => { enabled++; },
    });
    assert.equal(result.enabledSubjectColors, true);
    assert.equal(enabled, 1);
    assert.equal(mapping.getHoldHue('ValgInf'), 132);
  });

  test('leaves the setting alone when it is already on or the colour is reset', () => {
    mapping.registerHold('ValgInf');
    const holdRow = mapping.getAllHolds().find((item) => item.kind === 'hold');
    assert.ok(holdRow);
    let enabled = 0;
    const enableSubjectColors = () => { enabled++; };
    assert.equal(mapping.pickHoldColorHue(holdRow.id, holdRow.kind, 40, { subjectColorsEnabled: true, enableSubjectColors }).enabledSubjectColors, false);
    assert.equal(mapping.getHoldHue('ValgInf'), 40);
    assert.equal(mapping.pickHoldColorHue(holdRow.id, holdRow.kind, null, { subjectColorsEnabled: false, enableSubjectColors }).enabledSubjectColors, false);
    assert.equal(mapping.getAllHolds().find((item) => item.id === holdRow.id)?.colorHue, null);
    assert.equal(enabled, 0);
  });
});
