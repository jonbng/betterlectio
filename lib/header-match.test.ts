import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findHeaderIndex, headerMatches, normalizeHeaderLabel } from './header-match';

describe('header-match', () => {
  test('normalizes soft hyphens, NBSP, case and a trailing colon', () => {
    assert.equal(normalizeHeaderLabel('  Års­karakter: '), 'årskarakter');
    assert.equal(normalizeHeaderLabel('Post nr.:'), 'post nr.');
  });
  test('is exact: a prefix or substring never matches', () => {
    assert.equal(headerMatches('Karaktertype', 'Karakter'), false);
    assert.equal(headerMatches('Holdelement', 'Hold'), false);
    assert.equal(headerMatches('Note & Lektier', 'Lektier'), false);
    assert.equal(headerMatches('Karakter', 'karakter'), true);
  });
  test('accepts listed alternatives', () => {
    assert.equal(headerMatches('Note & Lektier', ['note & lektier', 'lektier']), true);
    assert.equal(headerMatches('', ['']), false);
  });
  test('finds the exact column even when a prefix-sharing one comes first', () => {
    assert.equal(findHeaderIndex(['Hold', 'Karaktertype', 'Karakter'], 'Karakter'), 2);
    assert.equal(findHeaderIndex(['Hold'], 'Fag'), -1);
  });
});
