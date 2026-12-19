import { describe, expect, test } from 'bun:test';
import { CHANGELOG, type ChangelogEntry } from './changelog';
import { syncVersionInfo, readVersionInfo, VERSION_STORAGE_KEY } from './version-info';
import {
  compareVersions,
  latestEntries,
  markSeenAfterOnboarding,
  parseVersion,
  readLastSeenVersion,
  selectWhatsNew,
  writeLastSeenVersion,
} from './whats-new';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

function entry(version: string): ChangelogEntry {
  const notes = { title: version, groups: [{ title: 'Nyt', items: [`item ${version}`] }] };
  return { version, date: '2026-01-01', da: notes, en: notes };
}

const ENTRIES = ['0.0.48', '0.0.50', '0.0.9', '0.0.52', '0.0.51', '0.0.53', '0.0.54', '0.0.55'].map(entry);

describe('versions', () => {
  test('parse and compare numerically', () => {
    expect(parseVersion('0.0.50')).toEqual([0, 0, 50]);
    expect(parseVersion('v1')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(compareVersions('0.0.9', '0.0.10')).toBe(-1);
    expect(compareVersions('0.1', '0.0.99')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });
});

describe('selectWhatsNew (once per version)', () => {
  test('shows every entry newer than the last seen version, newest first, up to the current one', () => {
    const shown = selectWhatsNew({ currentVersion: '0.0.52', lastSeenVersion: '0.0.49', previousVersion: null, existingUser: true, entries: ENTRIES });
    expect(shown.map((e) => e.version)).toEqual(['0.0.52', '0.0.51', '0.0.50']);
  });

  test('nothing again once the current version was seen', () => {
    expect(selectWhatsNew({ currentVersion: '0.0.52', lastSeenVersion: '0.0.52', previousVersion: '0.0.49', existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('caps at the max number of versions', () => {
    const shown = selectWhatsNew({ currentVersion: '0.0.55', lastSeenVersion: '0.0.1', previousVersion: null, existingUser: true, entries: ENTRIES, max: 5 });
    expect(shown.map((e) => e.version)).toEqual(['0.0.55', '0.0.54', '0.0.53', '0.0.52', '0.0.51']);
  });

  test('fresh install with no history shows nothing (onboarding covers it)', () => {
    expect(selectWhatsNew({ currentVersion: '0.0.50', lastSeenVersion: null, previousVersion: null, existingUser: false, entries: ENTRIES })).toEqual([]);
  });

  test('first update after this feature ships uses the version stored before the update', () => {
    const shown = selectWhatsNew({ currentVersion: '0.0.51', lastSeenVersion: null, previousVersion: '0.0.49', existingUser: true, entries: ENTRIES });
    expect(shown.map((e) => e.version)).toEqual(['0.0.51', '0.0.50']);
  });

  test('existing user without any version history sees only the current version', () => {
    const shown = selectWhatsNew({ currentVersion: '0.0.51', lastSeenVersion: null, previousVersion: null, existingUser: true, entries: ENTRIES });
    expect(shown.map((e) => e.version)).toEqual(['0.0.51']);
  });

  test('a version without an entry (hotfix) shows nothing new', () => {
    expect(selectWhatsNew({ currentVersion: '0.0.56', lastSeenVersion: '0.0.55', previousVersion: null, existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('a downgrade shows nothing', () => {
    expect(selectWhatsNew({ currentVersion: '0.0.50', lastSeenVersion: '0.0.52', previousVersion: null, existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('a dev build older than every entry shows nothing', () => {
    expect(selectWhatsNew({ currentVersion: '0.0.1', lastSeenVersion: '0.0.0', previousVersion: null, existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('unparseable current version shows nothing', () => {
    expect(selectWhatsNew({ currentVersion: '', lastSeenVersion: null, previousVersion: null, existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('last-seen storage round trip', () => {
    const storage = memoryStorage();
    expect(readLastSeenVersion(storage)).toBeNull();
    writeLastSeenVersion(storage, '0.0.50');
    expect(readLastSeenVersion(storage)).toBe('0.0.50');
    expect(readLastSeenVersion(memoryStorage({ 'bl-whats-new-v1': 'not json' }))).toBeNull();
  });

  test('latestEntries falls back to the newest entry on a dev build', () => {
    expect(latestEntries('0.0.1', 1, ENTRIES).map((e) => e.version)).toEqual(['0.0.55']);
    expect(latestEntries('0.0.51', 2, ENTRIES).map((e) => e.version)).toEqual(['0.0.51', '0.0.50']);
  });
});

describe('finishing the welcome wizard', () => {
  test('a fresh install does not get "Hvad er nyt" right after setup', () => {
    const storage = memoryStorage();
    const info = syncVersionInfo('0.0.52', storage);
    // While the wizard is open the student is not an existing user yet: nothing shows.
    expect(selectWhatsNew({ currentVersion: '0.0.52', lastSeenVersion: readLastSeenVersion(storage), previousVersion: info.previousVersion ?? null, existingUser: false, entries: ENTRIES })).toEqual([]);

    expect(markSeenAfterOnboarding(storage, '0.0.52', info.previousVersion)).toBe(true);
    expect(readLastSeenVersion(storage)).toBe('0.0.52');
    // Wizard done: now an existing user, but the current notes count as seen.
    expect(selectWhatsNew({ currentVersion: '0.0.52', lastSeenVersion: readLastSeenVersion(storage), previousVersion: info.previousVersion ?? null, existingUser: true, entries: ENTRIES })).toEqual([]);
  });

  test('the next update still shows its notes', () => {
    const storage = memoryStorage();
    markSeenAfterOnboarding(storage, '0.0.52', undefined);
    const shown = selectWhatsNew({ currentVersion: '0.0.53', lastSeenVersion: readLastSeenVersion(storage), previousVersion: '0.0.52', existingUser: true, entries: ENTRIES });
    expect(shown.map((e) => e.version)).toEqual(['0.0.53']);
  });

  test('after an update the wizard does not swallow the new notes', () => {
    const storage = memoryStorage({ [VERSION_STORAGE_KEY]: JSON.stringify({ version: '0.0.51', firstInstalledAt: '2026-01-01T00:00:00.000Z' }) });
    const info = syncVersionInfo('0.0.52', storage);
    expect(markSeenAfterOnboarding(storage, '0.0.52', info.previousVersion)).toBe(false);
    expect(readLastSeenVersion(storage)).toBeNull();
  });

  test('never moves the last seen version backwards, ignores unparseable versions', () => {
    const storage = memoryStorage();
    writeLastSeenVersion(storage, '0.0.55');
    expect(markSeenAfterOnboarding(storage, '0.0.52', undefined)).toBe(false);
    expect(readLastSeenVersion(storage)).toBe('0.0.55');
    expect(markSeenAfterOnboarding(memoryStorage(), '', undefined)).toBe(false);
    expect(markSeenAfterOnboarding(null, '0.0.52', undefined)).toBe(false);
  });
});

describe('version info', () => {
  test('fresh install has no previous version', () => {
    const storage = memoryStorage();
    const info = syncVersionInfo('0.0.50', storage, new Date('2026-12-14T10:00:00Z'));
    expect(info.previousVersion).toBeUndefined();
    expect(info.firstInstalledAt).toBe('2026-12-14T10:00:00.000Z');
  });

  test('an update records the previous version and keeps it on later calls', () => {
    const storage = memoryStorage({
      [VERSION_STORAGE_KEY]: JSON.stringify({ version: '0.0.49', firstInstalledAt: '2026-01-01T00:00:00.000Z', lastUpdatedAt: '2026-06-01T00:00:00.000Z' }),
    });
    const first = syncVersionInfo('0.0.50', storage, new Date('2026-12-14T10:00:00Z'));
    expect(first).toMatchObject({ version: '0.0.50', previousVersion: '0.0.49', firstInstalledAt: '2026-01-01T00:00:00.000Z' });
    // Settings also calls this on the same page load: nothing changes.
    expect(syncVersionInfo('0.0.50', storage)).toEqual(first);
    expect(readVersionInfo(storage)?.previousVersion).toBe('0.0.49');
  });

  test('legacy installedAt field is honoured', () => {
    const storage = memoryStorage({ [VERSION_STORAGE_KEY]: JSON.stringify({ version: '0.0.40', installedAt: '2025-01-01T00:00:00.000Z' }) });
    expect(readVersionInfo(storage)?.firstInstalledAt).toBe('2025-01-01T00:00:00.000Z');
  });
});

describe('bundled changelog', () => {
  test('entries are valid, newest first, and da/en say the same number of things', () => {
    for (let i = 0; i < CHANGELOG.length; i++) {
      const e = CHANGELOG[i];
      expect(parseVersion(e.version)).not.toBeNull();
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.da.groups.length).toBe(e.en.groups.length);
      e.da.groups.forEach((group, g) => {
        expect(group.items.length).toBeGreaterThan(0);
        expect(group.items.length).toBe(e.en.groups[g].items.length);
      });
      if (i > 0) expect(compareVersions(CHANGELOG[i - 1].version, e.version)).toBe(1);
    }
  });
});
