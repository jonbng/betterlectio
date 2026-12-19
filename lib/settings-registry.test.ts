import { describe, expect, test } from 'bun:test';
import { da } from './i18n/dictionaries/da';
import { en } from './i18n/dictionaries/en';
import {
  SETTINGS_CATEGORIES,
  SETTINGS_REGISTRY,
  findSettingEntry,
  normalizeSearchText,
  resolveSettingsSection,
  searchSettings,
  type Resolver,
} from './settings-registry';

function resolverFor(dict: unknown): Resolver {
  return (key) => {
    let node: unknown = dict;
    for (const part of String(key).split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
    return typeof node === 'string' ? node : String(key);
  };
}
const daT = resolverFor(da);
const enT = resolverFor(en);
const both = [daT, enT];
const ids = (query: string, resolvers: Resolver[] = both) => searchSettings(query, resolvers).map((r) => r.entry.id);

describe('registry', () => {
  test('ids are unique and every key exists in both dictionaries', () => {
    expect(new Set(SETTINGS_REGISTRY.map((e) => e.id)).size).toBe(SETTINGS_REGISTRY.length);
    for (const entry of SETTINGS_REGISTRY) {
      expect(SETTINGS_CATEGORIES).toContain(entry.category);
      for (const key of [entry.label, entry.description, entry.section].filter(Boolean)) {
        expect(daT(key!)).not.toBe(String(key));
        expect(enT(key!)).not.toBe(String(key));
      }
    }
  });

  test('every category has at least one searchable row', () => {
    for (const category of SETTINGS_CATEGORIES) {
      expect(SETTINGS_REGISTRY.some((e) => e.category === category)).toBe(true);
    }
  });

  test('old deep-link section ids still resolve', () => {
    expect(resolveSettingsSection('sidebar')).toBe('navigation');
    expect(resolveSettingsSection('notifications')).toBe('notifications');
    expect(resolveSettingsSection('subjects')).toBe('subjects');
    expect(resolveSettingsSection('invite')).toBe('invite');
    expect(resolveSettingsSection('appearance')).toBe('appearance');
    expect(resolveSettingsSection('nope')).toBeNull();
    expect(findSettingEntry('schedule-countdown')?.category).toBe('schedule');
  });
});

describe('search', () => {
  test('normalizes Danish letters and accents', () => {
    expect(normalizeSearchText('Mørk Tilstand!')).toBe('moerk tilstand');
    expect(normalizeSearchText('Fravær ({count} gemt)')).toBe('fravaer gemt');
  });

  test('finds a setting by its Danish label', () => {
    expect(ids('nedtælling')[0]).toBe('schedule-countdown');
    expect(ids('signatur')[0]).toBe('behavior-signature');
  });

  test('finds the same setting by its English label, even with only the Danish UI', () => {
    expect(ids('countdown')[0]).toBe('schedule-countdown');
    expect(ids('subject colours')).toContain('schedule-subject-colors');
  });

  test('typing without Danish letters still matches', () => {
    expect(ids('mork')).toContain('visual-darkmode');
    expect(ids('fravaer')).toContain('schedule-absence');
  });

  test('descriptions and keywords match, label hits rank first', () => {
    const results = ids('karakterer');
    expect(results[0]).toBe('sidebar-karakterer');
    expect(results).toContain('bl-notify-category-grades');
    expect(ids('google')).toContain('calendar-feed');
  });

  test('every word must match', () => {
    expect(ids('notifikationer stille')).toEqual(['bl-notify-quiet']);
    expect(ids('zzzz')).toEqual([]);
    expect(ids('   ')).toEqual([]);
  });

  test('dev-only rows are hidden from store builds', () => {
    expect(ids('playground')).toEqual([]);
    expect(searchSettings('playground', both, { includeDevOnly: true }).map((r) => r.entry.id)).toEqual(['design-playground']);
  });
});

describe('shell settings rows', () => {
  test('Tastaturgenveje and Vis feedback-knap live under Generelt and are searchable', () => {
    expect(findSettingEntry('behavior-keyboard-shortcuts')?.category).toBe('general');
    expect(findSettingEntry('behavior-feedback-button')?.category).toBe('general');
    expect(ids('tastaturgenveje')[0]).toBe('behavior-keyboard-shortcuts');
    expect(ids('keyboard shortcuts')).toContain('behavior-keyboard-shortcuts');
    expect(ids('feedback-knap')).toContain('behavior-feedback-button');
    expect(ids('skjul feedback')).toContain('behavior-feedback-button');
  });
});
