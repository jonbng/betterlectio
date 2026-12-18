// C6: per-platform repositories and base branches; iOS never targets main
// (merging there uploads a build to App Store Connect).
// T21: every allowlisted parser path must exist in each target checkout.
import { describe, expect, test } from 'bun:test';
import { join } from 'path';
import { resolveTargets } from '../src/cli';
import { allPlatformPaths, DEFAULT_TARGETS, FORBIDDEN_BASES, isSafeRef, missingPlatformPaths, PAGES, PLATFORMS, resolveBase, resolveRepo } from '../src/pages';

describe('C6: base branches', () => {
  test('the iOS default base is release/ios-next, never main', () => {
    expect(DEFAULT_TARGETS.ios.base).toBe('release/ios-next');
    expect(resolveBase('ios')).toBe('release/ios-next');
    expect(resolveBase('ios', '')).toBe('release/ios-next');
    expect(resolveBase('ios', '   ')).toBe('release/ios-next');
  });

  test('the iOS base can never be main or master, whatever the variable says', () => {
    for (const bad of ['main', 'MAIN', 'Main', 'master', ' main ']) {
      expect(() => resolveBase('ios', bad)).toThrow(/refusing base/);
    }
    expect(FORBIDDEN_BASES.ios).toContain('main');
  });

  test('extension and android default to main; overrides are validated as plain branch names', () => {
    expect(resolveBase('extension')).toBe('main');
    expect(resolveBase('android')).toBe('main');
    expect(resolveBase('android', 'develop')).toBe('develop');
    expect(resolveBase('ios', 'release/ios-next-2')).toBe('release/ios-next-2');
    for (const bad of ['-x', '--upload-pack=evil', 'a..b', 'refs//x', 'x/', 'x.lock', 'a b', 'x;rm', '$(id)', 'ä']) {
      expect(isSafeRef(bad)).toBe(false);
      expect(() => resolveBase('android', bad)).toThrow(/invalid base/);
    }
  });

  test('repositories: defaults, the running repository for the extension, and validation', () => {
    expect(resolveRepo('extension', '', 'jonbng/betterlectio')).toBe('jonbng/betterlectio');
    expect(resolveRepo('android')).toBe('jonbng/betterlectio-android');
    expect(resolveRepo('ios')).toBe('Ell1ott/bettermobile-mobile');
    expect(resolveRepo('ios', 'someone/fork')).toBe('someone/fork');
    for (const bad of ['../x', 'a/..', '-a/b', 'a/b/c', 'a', '']) expect(() => resolveRepo('extension', bad, '')).toThrow(/invalid repository/);
  });

  test('resolveTargets maps repository variables per platform and refuses an iOS main base', () => {
    const vars = { GITHUB_REPOSITORY: 'jonbng/betterlectio', RADAR_ANDROID_BASE: 'main', RADAR_IOS_BASE: '' };
    expect(resolveTargets(['extension', 'android', 'ios'], vars)).toEqual({
      extension: { repo: 'jonbng/betterlectio', base: 'main' },
      android: { repo: 'jonbng/betterlectio-android', base: 'main' },
      ios: { repo: 'Ell1ott/bettermobile-mobile', base: 'release/ios-next' },
    });
    expect(() => resolveTargets(['ios'], { RADAR_IOS_BASE: 'main' })).toThrow(/refusing base/);
    expect(resolveTargets(['android'], {})).toEqual({ android: { repo: 'jonbng/betterlectio-android', base: 'main' } });
  });
});

describe('T21: allowlisted paths exist in the target checkout', () => {
  test('allPlatformPaths lists every file of every page once', () => {
    const ext = allPlatformPaths('extension');
    expect(ext.required).toContain('lib/fravaer-parse.ts');
    expect(ext.required).toContain('components/ForsideDashboard.tsx');
    expect(ext.removeOnly).toEqual(['tools/corpus/expected-failures.json']);
    expect(new Set(ext.required).size).toBe(ext.required.length);
    for (const p of PLATFORMS) {
      const all = new Set(Object.values(PAGES).flatMap((e) => e.platforms[p]?.files ?? []));
      expect(allPlatformPaths(p).required.sort()).toEqual([...all].sort());
    }
  });

  test('a renamed parser file is reported', () => {
    const present = new Set(allPlatformPaths('android').required.filter((f) => !f.endsWith('GradeParser.kt')));
    const missing = missingPlatformPaths('android', '/repo', (abs) => present.has(abs.replace('/repo/', '')));
    expect(missing).toEqual(['app/src/main/java/dk/betterlectio/android/feature/grades/GradeParser.kt']);
  });

  test('this repository (the extension target) has every allowlisted extension path', () => {
    expect(missingPlatformPaths('extension', join(import.meta.dir, '../../..'))).toEqual([]);
  });
});
