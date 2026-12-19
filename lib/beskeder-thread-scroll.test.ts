import { describe, expect, test } from 'bun:test';
import {
  MAX_SEEN_THREADS,
  localStamp,
  parseSeenStore,
  recordSeen,
  seenKey,
  seenMarkerFor,
  threadOpenAnchor,
  unreadAtOpen,
  type OpenMessage,
  type SeenStore,
} from './beskeder-thread-scroll';

const msgs = (...unread: boolean[]) => unread.map((u, i) => ({ id: String(i), unread: u }));

describe('threadOpenAnchor', () => {
  test('a single message opens at the top, read or not', () => {
    expect(threadOpenAnchor(msgs(false))).toEqual({ kind: 'top' });
    expect(threadOpenAnchor(msgs(true))).toEqual({ kind: 'top' });
  });

  test('no messages opens at the top', () => {
    expect(threadOpenAnchor([])).toEqual({ kind: 'top' });
  });

  test('all read opens at the top of the last message', () => {
    expect(threadOpenAnchor(msgs(false, false, false))).toEqual({ kind: 'message-top', messageId: '2' });
  });

  test('first unread in the middle opens there', () => {
    expect(threadOpenAnchor(msgs(false, false, true, true))).toEqual({ kind: 'message-top', messageId: '2' });
  });

  test('a later unread after a read one still picks the first unread', () => {
    expect(threadOpenAnchor(msgs(false, true, false, true))).toEqual({ kind: 'message-top', messageId: '1' });
  });

  test('all unread opens at the top', () => {
    expect(threadOpenAnchor(msgs(true, true, true))).toEqual({ kind: 'top' });
  });

  test('uses the ids it was given', () => {
    expect(threadOpenAnchor([{ id: 'a', unread: false }, { id: 'b', unread: false }])).toEqual({ kind: 'message-top', messageId: 'b' });
  });
});

const m = (sentAt: string | null, own = false): OpenMessage => ({ sentAt, own });

describe('seenMarkerFor', () => {
  test('newest timestamp and how many share it', () => {
    expect(seenMarkerFor([m('2026-12-10T09:00:00'), m('2026-12-11T10:00:00'), m('2026-12-11T10:00:00')]))
      .toEqual({ at: '2026-12-11T10:00:00', n: 2 });
  });
  test('null without parseable timestamps', () => {
    expect(seenMarkerFor([m(null)])).toBeNull();
    expect(seenMarkerFor([])).toBeNull();
  });
});

describe('unreadAtOpen', () => {
  const thread = [
    m('2026-12-10T09:00:00'),
    m('2026-12-10T09:05:00', true),
    m('2026-12-11T08:00:00'),
    m('2026-12-11T08:30:00'),
  ];

  test('read in Lectio → nothing unread, even with newer messages than the marker', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: false, marker: { at: '2026-12-10T09:05:00', n: 1 }, since: null }))
      .toEqual([false, false, false, false]);
  });

  test('unread with a marker → only what came after it', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: true, marker: { at: '2026-12-10T09:05:00', n: 1 }, since: '2026-12-01T00:00:00' }))
      .toEqual([false, false, true, true]);
  });

  test('unknown row flag with a marker still uses the marker', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: null, marker: { at: '2026-12-11T08:00:00', n: 1 }, since: null }))
      .toEqual([false, false, false, true]);
  });

  test('marked unread by hand (nothing after the marker) → nothing unread', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: true, marker: { at: '2026-12-11T08:30:00', n: 1 }, since: null }))
      .toEqual([false, false, false, false]);
  });

  test('same-second messages beyond the seen count are new', () => {
    const same = [m('2026-12-11T08:00:00'), m('2026-12-11T08:00:00'), m('2026-12-11T08:00:00')];
    expect(unreadAtOpen({ messages: same, rowUnread: true, marker: { at: '2026-12-11T08:00:00', n: 1 }, since: null }))
      .toEqual([false, true, true]);
  });

  test('never seen here, all sent after tracking started → all unread', () => {
    const fresh = [m('2026-12-15T09:00:00'), m('2026-12-15T09:01:00')];
    expect(unreadAtOpen({ messages: fresh, rowUnread: true, marker: null, since: '2026-12-14T00:00:00' }))
      .toEqual([true, true]);
  });

  test('never seen here → starts after my own last message', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: true, marker: null, since: '2026-12-01T00:00:00' }))
      .toEqual([false, false, true, true]);
  });

  test('never seen here, older than tracking → only the last message is known unread', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: true, marker: null, since: '2026-12-18T00:00:00' }))
      .toEqual([false, false, false, true]);
  });

  test('never seen here and row flag unknown → nothing unread', () => {
    expect(unreadAtOpen({ messages: thread, rowUnread: null, marker: null, since: '2026-12-01T00:00:00' }))
      .toEqual([false, false, false, false]);
  });

  test('feeds threadOpenAnchor end to end', () => {
    const unread = unreadAtOpen({ messages: thread, rowUnread: true, marker: { at: '2026-12-10T09:05:00', n: 1 }, since: null });
    expect(threadOpenAnchor(unread.map((u, i) => ({ id: String(i), unread: u })))).toEqual({ kind: 'message-top', messageId: '2' });
  });
});

describe('seen store', () => {
  const now = new Date(2026, 11, 19, 14, 5, 9);

  test('localStamp matches the normalized Lectio format', () => {
    expect(localStamp(now)).toBe('2026-12-19T14:05:09');
  });

  test('no student → no key', () => {
    expect(seenKey('94', null)).toBeNull();
    expect(seenKey('94', '123')).toBe('bl-beskeder-seen-v1:94:123');
  });

  test('missing or broken storage starts fresh from now', () => {
    expect(parseSeenStore(null, now)).toEqual({ v: 1, since: '2026-12-19T14:05:09', threads: {} });
    expect(parseSeenStore('{nope', now).since).toBe('2026-12-19T14:05:09');
    expect(parseSeenStore(JSON.stringify({ v: 2 }), now).threads).toEqual({});
  });

  test('keeps valid entries and drops junk', () => {
    const raw = JSON.stringify({
      v: 1,
      since: '2026-12-01T00:00:00',
      threads: { 111: { at: '2026-12-10T09:00:00', n: 1, t: 5 }, bad: { at: 'x', n: 1 }, 222: { at: '2026-12-10T09:00:00', n: 0 } },
    });
    expect(parseSeenStore(raw, now)).toEqual({ v: 1, since: '2026-12-01T00:00:00', threads: { 111: { at: '2026-12-10T09:00:00', n: 1, t: 5 } } });
  });

  test('recordSeen never moves a marker backwards', () => {
    let store: SeenStore = { v: 1, since: '2026-12-01T00:00:00', threads: {} };
    store = recordSeen(store, '1', { at: '2026-12-10T09:00:00', n: 2 }, 10);
    expect(recordSeen(store, '1', { at: '2026-12-10T09:00:00', n: 1 }, 20)).toBe(store);
    expect(recordSeen(store, '1', { at: '2026-12-09T09:00:00', n: 5 }, 20)).toBe(store);
    expect(recordSeen(store, '1', { at: '2026-12-11T09:00:00', n: 1 }, 20).threads['1']).toEqual({ at: '2026-12-11T09:00:00', n: 1, t: 20 });
  });

  test('recordSeen drops the oldest threads past the cap', () => {
    let store: SeenStore = { v: 1, since: '2026-12-01T00:00:00', threads: {} };
    for (let i = 0; i < MAX_SEEN_THREADS + 5; i++) store = recordSeen(store, String(1000 + i), { at: '2026-12-10T09:00:00', n: 1 }, i);
    const ids = Object.keys(store.threads);
    expect(ids.length).toBe(MAX_SEEN_THREADS);
    expect(store.threads['1000']).toBeUndefined();
    expect(store.threads[String(1000 + MAX_SEEN_THREADS + 4)]).toBeDefined();
  });
});
