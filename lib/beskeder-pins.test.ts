import { beforeEach, describe, expect, test } from 'bun:test';
import { MAX_PINS, pinsKey, readPins, refreshPinSubjects, splitPinned, togglePin } from './beskeder-pins';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
});
if (typeof window === 'undefined') Object.defineProperty(globalThis, 'window', { configurable: true, value: { dispatchEvent: () => true } });
if (typeof CustomEvent === 'undefined') Object.defineProperty(globalThis, 'CustomEvent', { configurable: true, value: class { constructor(public type: string) {} } });

beforeEach(() => store.clear());

describe('pins', () => {
  const key = pinsKey('94', '111');

  test('per student, toggle on and off', () => {
    expect(key).toBe('bl-beskeder-pins-v1:94:111');
    expect(togglePin(key, { id: '10', subject: 'A' }, 1)).toBe(true);
    expect(togglePin(key, { id: '20', subject: 'B' }, 2)).toBe(true);
    expect(readPins(key).map((p) => p.id)).toEqual(['20', '10']);
    expect(togglePin(key, { id: '10', subject: 'A' })).toBe(false);
    expect(readPins(key).map((p) => p.id)).toEqual(['20']);
    expect(readPins(pinsKey('94', '222'))).toEqual([]);
  });

  test('pinned first (latest pin on top), rest keep list order', () => {
    togglePin(key, { id: '3', subject: '' }, 1);
    togglePin(key, { id: '1', subject: '' }, 2);
    const threads = ['1', '2', '3', '4'].map((threadId) => ({ threadId }));
    const { pinned, rest } = splitPinned(threads, readPins(key));
    expect(pinned.map((t) => t.threadId)).toEqual(['1', '3']);
    expect(rest.map((t) => t.threadId)).toEqual(['2', '4']);
  });

  test('ignores junk, caps the list, refreshes subjects', () => {
    store.set(key, JSON.stringify([{ id: 'x' }, { id: '5', subject: 'Old' }, { id: '5' }, null]));
    expect(readPins(key).map((p) => p.id)).toEqual(['5']);
    refreshPinSubjects(key, [{ threadId: '5', subject: 'New' }]);
    expect(readPins(key)[0].subject).toBe('New');
    for (let i = 0; i < MAX_PINS + 5; i++) togglePin(key, { id: String(100 + i), subject: '' });
    expect(readPins(key)).toHaveLength(MAX_PINS);
  });
});
