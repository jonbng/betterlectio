import { describe, expect, test } from 'bun:test';
import {
  KLADDE_MAX_AGE_MS,
  deleteKladde,
  getFavorites,
  getKladder,
  getMutedIds,
  mutedUnreadCount,
  recordMutedUnread,
  saveKladde,
  setMuted,
  toggleFavorite,
  type LocalStore,
} from './beskeder-local';

function store(): LocalStore {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}

describe('favourites', () => {
  test('toggle adds first and removes', () => {
    const s = store();
    toggleFavorite('f', { key: 'T1', title: 'Lars', kind: 'teacher' }, s);
    toggleFavorite('f', { key: 'S2', title: 'Lise', kind: 'student' }, s);
    expect(getFavorites('f', s).map((r) => r.key)).toEqual(['S2', 'T1']);
    toggleFavorite('f', { key: 'T1', title: 'Lars', kind: 'teacher' }, s);
    expect(getFavorites('f', s).map((r) => r.key)).toEqual(['S2']);
  });
});

describe('kladder', () => {
  test('save, update by id, newest first, delete, prune after 30 days', () => {
    const s = store();
    const now = 10 * KLADDE_MAX_AGE_MS;
    saveKladde('k', { id: 'a', recipients: [], subject: 'A', body: '', at: now - 1000, hadAttachments: false }, s);
    saveKladde('k', { id: 'b', recipients: [{ key: 'T1', title: 'Lars', kind: 'teacher' }], subject: 'B', body: 'x', at: now, hadAttachments: true }, s);
    saveKladde('k', { id: 'a', recipients: [], subject: 'A2', body: '', at: now - 500, hadAttachments: false }, s);
    expect(getKladder('k', s, now).map((k) => `${k.id}:${k.subject}`)).toEqual(['b:B', 'a:A2']);
    deleteKladde('k', 'b', s, now);
    expect(getKladder('k', s, now).map((k) => k.id)).toEqual(['a']);
    expect(getKladder('k', s, now + KLADDE_MAX_AGE_MS + 1)).toEqual([]);
  });
});

describe('mute', () => {
  test('mute list and the muted-unread count for the badge', () => {
    const s = store();
    setMuted('m', '1', true, s);
    setMuted('m', '2', true, s);
    setMuted('m', '2', false, s);
    const muted = getMutedIds('m', s);
    expect([...muted]).toEqual(['1']);
    recordMutedUnread('94', [{ threadId: '1', isUnread: true }, { threadId: '3', isUnread: true }], muted, s);
    expect(mutedUnreadCount('94', s)).toBe(1);
    recordMutedUnread('94', [{ threadId: '1', isUnread: false }], muted, s);
    expect(mutedUnreadCount('94', s)).toBe(0);
  });
});
