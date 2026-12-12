import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  opgaverShowAllKey,
  parseOpgaverShowAll,
  readOpgaverShowAll,
  writeOpgaverShowAll,
} from './opgaver-show-all';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe('Vis alle opgaver preference', () => {
  test('defaults to ON when the student never chose', () => {
    expect(parseOpgaverShowAll(null)).toBe(true);
    expect(readOpgaverShowAll('94', memoryStorage())).toBe(true);
  });

  test('an explicit off is kept; legacy "1" stays on', () => {
    expect(readOpgaverShowAll('94', memoryStorage({ [opgaverShowAllKey('94')]: '0' }))).toBe(false);
    expect(readOpgaverShowAll('94', memoryStorage({ [opgaverShowAllKey('94')]: '1' }))).toBe(true);
  });

  test('is per school and round-trips', () => {
    const s = memoryStorage();
    writeOpgaverShowAll('94', false, s);
    expect(readOpgaverShowAll('94', s)).toBe(false);
    expect(readOpgaverShowAll('12', s)).toBe(true);
    writeOpgaverShowAll('94', true, s);
    expect(readOpgaverShowAll('94', s)).toBe(true);
  });

  test('blocked storage falls back to the default and never throws', () => {
    const throwing = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    expect(readOpgaverShowAll('94', throwing)).toBe(true);
    expect(() => writeOpgaverShowAll('94', false, throwing)).not.toThrow();
    expect(readOpgaverShowAll('94', null)).toBe(true);
  });
});

describe('background features never post back to OpgaverElev', () => {
  const root = join(import.meta.dir, '..');
  const backgroundModules = [
    'lib/missing-opgaver.ts',
    'lib/opgaver-deadlines-cache.ts',
    'lib/calendar-feed.ts',
    'lib/notifications/engine.ts',
    'lib/notifications/parse.ts',
  ];
  for (const file of backgroundModules) {
    test(file, () => {
      const src = readFileSync(join(root, file), 'utf8');
      expect(src).not.toMatch(/method:\s*['"]POST['"]/);
      expect(src).not.toContain('__EVENTTARGET');
      expect(src).not.toContain('fetchAllOpgaver');
    });
  }

  test('only the Opgaver page injector calls fetchAllOpgaver', () => {
    const content = readFileSync(join(root, 'entrypoints/content.tsx'), 'utf8');
    const calls = content.split('fetchAllOpgaver(').length - 1;
    expect(calls).toBe(1);
    const fn = content.slice(content.indexOf('async function injectOpgaverPage'));
    expect(fn.slice(0, fn.indexOf('\nasync function ', 10))).toContain('fetchAllOpgaver(');
  });
});
