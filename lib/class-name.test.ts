import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  classGroupsMatch,
  extractClassGroup,
  getSchoolYearFromClassName,
  looksLikeAcademicClassPrefix,
  normalizeClassCode,
  transformYearBasedClassName,
} from './class-name';
import { getCanonicalHoldKey, getSubjectIdentityKey } from './hold-mapping';

describe('looksLikeAcademicClassPrefix', () => {
  test('accepts grade-based and prefixed class codes', () => {
    for (const code of [
      '1x',
      '2ba',
      '2hf',
      '2zq',
      '1.4',
      'L2d',
      'S2x',
      'IB1',
      '10.st.kl.2',
      '3hx-u',
      'buEUX2601/b',
      'toEUD2502/a',
    ]) {
      assert.equal(looksLikeAcademicClassPrefix(code), true, code);
    }
  });

  test('accepts named classes without a grade digit', () => {
    for (const code of ['BShannon', 'BHamilton', 'BTuring', 'Epsilon', 'gf', 'gø', 'E']) {
      assert.equal(looksLikeAcademicClassPrefix(code), true, code);
    }
  });
});

describe('normalizeClassCode', () => {
  test('peels Lectio hold ids when the tail is a class code', () => {
    assert.equal(normalizeClassCode('t25htxvx_1vx'), '1vx');
    assert.equal(normalizeClassCode('h26hhxc_gf'), 'gf');
    assert.equal(normalizeClassCode('h24hhxe_3e'), '3e');
  });
});

describe('extractClassGroup / classGroupsMatch', () => {
  test('strips optional student numbers from named classes', () => {
    assert.equal(extractClassGroup('BShannon 17'), 'BShannon');
    assert.equal(classGroupsMatch('BShannon 17', 'BShannon'), true);
    assert.equal(classGroupsMatch('1x 12', '1x'), true);
  });
});

describe('getSchoolYearFromClassName', () => {
  test('reads grade from digit-based codes and returns null for named classes', () => {
    assert.equal(getSchoolYearFromClassName('1x'), 1);
    assert.equal(getSchoolYearFromClassName('3c'), 3);
    assert.equal(getSchoolYearFromClassName('BShannon'), null);
    assert.equal(getSchoolYearFromClassName('Epsilon'), null);
  });
});

describe('transformYearBasedClassName: grundforløb classes', () => {
  // Shapes from a real AvanceretSkema dropdown (school 94, Dec 2026): GF
  // classes are "<start year> <code>" stamklasser next to "2026a"-style ones.
  const dec2026 = new Date(2026, 11, 12);

  test('the current cohort\'s GF classes get their short name and grade 1', () => {
    assert.deepEqual(transformYearBasedClassName('2026 1g3', dec2026), { displayName: '1g3', grade: 1 });
    assert.deepEqual(transformYearBasedClassName('2026 1g7', dec2026), { displayName: '1g7', grade: 1 });
    // Spring of the same school year.
    assert.deepEqual(transformYearBasedClassName('2026 1g3', new Date(2027, 3, 1)), { displayName: '1g3', grade: 1 });
  });

  test('a space inside the code is tolerated', () => {
    assert.deepEqual(transformYearBasedClassName('2026 1g 7', dec2026), { displayName: '1g7', grade: 1 });
  });

  test('older cohorts\' GF classes are not passed off as this year\'s', () => {
    assert.equal(transformYearBasedClassName('2025 1g3', dec2026), null);
    assert.equal(transformYearBasedClassName('2024 1g 7', dec2026), null);
  });

  test('ordinary year-based classes are unchanged', () => {
    assert.deepEqual(transformYearBasedClassName('2026z', dec2026), { displayName: '1z', grade: 1 });
    assert.deepEqual(transformYearBasedClassName('2025a', dec2026), { displayName: '2a', grade: 2 });
    assert.deepEqual(transformYearBasedClassName('2026x 12', dec2026), { displayName: '1x 12', grade: 1 });
    assert.equal(transformYearBasedClassName('2025 Orlov', dec2026), null);
  });
});

describe('getCanonicalHoldKey', () => {
  test('maps named-class holds onto the subject', () => {
    assert.equal(getCanonicalHoldKey('BShannon DA'), 'da');
    assert.equal(getCanonicalHoldKey('BShannon PU'), 'pu');
    assert.equal(getCanonicalHoldKey('BHamilton MA'), 'ma');
    assert.equal(getCanonicalHoldKey('1x MA'), 'ma');
    assert.equal(getCanonicalHoldKey('3hx-u DA'), 'da');
    assert.equal(getCanonicalHoldKey('buEUX2601/b DA'), 'da');
    assert.equal(getCanonicalHoldKey('buEUX2601/b MA'), 'ma');
    assert.equal(getCanonicalHoldKey('buEUX2601/b da/b'), 'da');
    assert.equal(getCanonicalHoldKey('toEUD2502/a MA'), 'ma');
    assert.equal(getCanonicalHoldKey('1x IF'), 'it');
    assert.equal(getCanonicalHoldKey('IF'), 'it');
    assert.equal(getCanonicalHoldKey('1x IT'), 'it');
    assert.equal(getCanonicalHoldKey('IT'), 'it');
    assert.equal(getCanonicalHoldKey('INF'), 'it');
    assert.equal(getCanonicalHoldKey('1x IH'), 'ih');
    assert.equal(getCanonicalHoldKey('Idéhistorie'), 'ih');
    assert.equal(getCanonicalHoldKey('Kommunikation/IT'), 'kit');
    assert.equal(getCanonicalHoldKey('KIT'), 'kit');
  });

  test('maps known compound subject tokens onto their specific subject', () => {
    assert.equal(getCanonicalHoldKey('2vhf ks-sa'), 'sa');
    assert.equal(getCanonicalHoldKey('2vhf ks-Hi'), 'hi');
    assert.equal(getCanonicalHoldKey('2hf ks-re'), 're');
    assert.equal(getCanonicalHoldKey('2vhf ks-sa/b'), 'sa');
  });

  test('preserves legacy level and school-specific subject suffix handling', () => {
    assert.equal(getCanonicalHoldKey('1x MA-A'), 'ma');
    assert.equal(getCanonicalHoldKey('1x FY-grp'), 'fy');
    assert.equal(getCanonicalHoldKey('2vhf ks-grp'), 'ks');
    assert.equal(getCanonicalHoldKey('2vhf unknown-sa'), null);
  });

  test('maps EUC Nord underscore-delimited holds onto the subject', () => {
    assert.equal(getCanonicalHoldKey('h24hhxe_3e_AfsætningA'), 'af');
    assert.equal(getCanonicalHoldKey('h24hhxe_3e_EngelskA'), 'en');
    assert.equal(getCanonicalHoldKey('h24hhxe_3e_HistorieB'), 'hi');
    assert.equal(getCanonicalHoldKey('h24hhxe_3e_DanskA'), 'da');
    assert.equal(getCanonicalHoldKey('h24hhxabef_3_Matematik_A'), 'ma');
    assert.equal(getCanonicalHoldKey('h24hhxabcef_3abcef_InnovationC'), 'in');
    assert.equal(getCanonicalHoldKey('Makroøkonomisk analyse'), 'mak');
  });

});

describe('getSubjectIdentityKey', () => {
  test('deduplicates yearly class names without merging unrelated custom holds', () => {
    assert.equal(getSubjectIdentityKey('1x FY'), getSubjectIdentityKey('2x fy'));
    assert.equal(getSubjectIdentityKey('1x FY'), 'subject:fy');
    assert.equal(getSubjectIdentityKey('  Projekt   Alpha '), 'hold:projekt alpha');
    assert.notEqual(getSubjectIdentityKey('Projekt Alpha'), getSubjectIdentityKey('Projekt Beta'));
  });

  test('keeps compound subjects separate by their specific subject', () => {
    assert.equal(getSubjectIdentityKey('2vhf ks-sa'), 'subject:sa');
    assert.equal(getSubjectIdentityKey('2vhf ks-Hi'), 'subject:hi');
    assert.equal(getSubjectIdentityKey('2hf ks-re'), 'subject:re');
    assert.notEqual(getSubjectIdentityKey('2vhf ks-sa'), getSubjectIdentityKey('2vhf ks-Hi'));
  });

  test('maps hyphen-joined class-subject holds with level letters', () => {
    assert.equal(getCanonicalHoldKey('1abc-dana'), 'da');
    assert.equal(getCanonicalHoldKey('1abc-mata'), 'ma');
    assert.equal(getCanonicalHoldKey('1abc-fysb'), 'fy');
    assert.equal(getCanonicalHoldKey('1abc-enga'), 'en');
    assert.equal(getCanonicalHoldKey('1abc-da'), 'da');
    assert.equal(getCanonicalHoldKey('1abc-idehis'), 'ih');
    assert.equal(getCanonicalHoldKey('1abc-sop'), 'sop');
    assert.equal(getCanonicalHoldKey('1abc-proa'), 'pro');
    assert.equal(getCanonicalHoldKey('3hx-u'), null);
  });
});
