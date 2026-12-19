import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FeatureSettingsSchema } from './settings-storage';

describe('forside.showAktuelInfo', () => {
  test('defaults to on for empty settings', () => {
    assert.equal(FeatureSettingsSchema.parse({}).forside.showAktuelInfo, true);
  });

  test('fills in the default when older stored settings omit forside', () => {
    const parsed = FeatureSettingsSchema.parse({
      version: 1,
      visual: { darkMode: true },
    });
    assert.equal(parsed.forside.showAktuelInfo, true);
  });

  test('preserves an explicit off value', () => {
    const parsed = FeatureSettingsSchema.parse({
      version: 1,
      forside: { showAktuelInfo: false },
    });
    assert.equal(parsed.forside.showAktuelInfo, false);
  });
});

describe('assignments.hiddenSubjectKeys', () => {
  test('defaults to an empty list for old and new settings', () => {
    assert.deepEqual(FeatureSettingsSchema.parse({}).assignments.hiddenSubjectKeys, []);
    assert.deepEqual(FeatureSettingsSchema.parse({ version: 1 }).assignments.hiddenSubjectKeys, []);
  });

  test('preserves hidden canonical subject keys', () => {
    const parsed = FeatureSettingsSchema.parse({
      version: 1,
      assignments: { hiddenSubjectKeys: ['subject:fy', 'subject:ma'] },
    });
    assert.deepEqual(parsed.assignments.hiddenSubjectKeys, ['subject:fy', 'subject:ma']);
  });
});

describe('behavior.keyboardShortcuts (contract read by the schedule toolbar)', () => {
  test('defaults to on for empty and older settings', () => {
    assert.equal(FeatureSettingsSchema.parse({}).behavior.keyboardShortcuts, true);
    assert.equal(FeatureSettingsSchema.parse({ version: 1, behavior: { offlineCopy: false } }).behavior.keyboardShortcuts, true);
  });

  test('preserves an explicit off value', () => {
    const parsed = FeatureSettingsSchema.parse({ version: 1, behavior: { keyboardShortcuts: false } });
    assert.equal(parsed.behavior.keyboardShortcuts, false);
  });
});

describe('behavior.showFeedbackButton', () => {
  test('defaults to on', () => {
    assert.equal(FeatureSettingsSchema.parse({}).behavior.showFeedbackButton, true);
  });

  test('preserves an explicit off value without touching other behaviour settings', () => {
    const parsed = FeatureSettingsSchema.parse({ version: 1, behavior: { showFeedbackButton: false } });
    assert.equal(parsed.behavior.showFeedbackButton, false);
    assert.equal(parsed.behavior.keyboardShortcuts, true);
    assert.equal(parsed.behavior.offlineCopy, true);
  });
});
