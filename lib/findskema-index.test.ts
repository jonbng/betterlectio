import { beforeEach, describe, expect, test } from 'bun:test';
import { INDEX_MAX_AGE_MS, readFindSkemaIndex, saveFindSkemaIndex } from './findskema-index';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
});

beforeEach(() => store.clear());

describe('FindSkema index', () => {
  test('keeps name + id only, skips junk, expires', () => {
    saveFindSkemaIndex('94', [['Anna (1x)', 'S1', 'x', 'y'], ['', 'S2'], ['Link', 'URL:abc'], ['1x MA', 'HE3'], [5, 'S4']], 1000);
    expect(readFindSkemaIndex('94', 2000)).toEqual([['Anna (1x)', 'S1'], ['1x MA', 'HE3']]);
    expect(readFindSkemaIndex('95', 2000)).toEqual([]);
    expect(readFindSkemaIndex('94', 1000 + INDEX_MAX_AGE_MS + 1)).toEqual([]);
  });

  test('an empty answer never wipes the index', () => {
    saveFindSkemaIndex('94', [['Anna', 'S1']], 1000);
    saveFindSkemaIndex('94', [], 2000);
    expect(readFindSkemaIndex('94', 3000)).toHaveLength(1);
  });
});
