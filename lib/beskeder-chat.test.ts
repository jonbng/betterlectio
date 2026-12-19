import { describe, expect, test } from 'bun:test';
import {
  quietBodyText,
  dayLabelKind,
  filterThreads,
  groupChatMessages,
  loadListSnapshot,
  markSnapshotThreadRead,
  matchesQuery,
  runPosition,
  saveListSnapshot,
  snapshotKey,
  stepIndex,
  summarizeNames,
  threadIdFromUrl,
  threadUrl,
  titleAddsInfo,
  type KeyValueStore,
  type SnapshotThread,
} from './beskeder-chat';

interface Msg { id: string; who: string; own?: boolean; at: Date | null }
const info = (m: Msg) => ({ date: m.at, senderKey: m.who, own: !!m.own });
const at = (d: number, h: number, min = 0) => new Date(2026, 11, d, h, min);

describe('groupChatMessages', () => {
  test('groups consecutive messages from one sender and splits on sender change', () => {
    const items = groupChatMessages<Msg>([
      { id: 'a', who: 'T1', at: at(10, 9, 0) },
      { id: 'b', who: 'T1', at: at(10, 9, 2) },
      { id: 'c', who: 'S1', own: true, at: at(10, 9, 5) },
      { id: 'd', who: 'T1', at: at(10, 9, 6) },
    ], info);
    expect(items.map((i) => i.type)).toEqual(['day', 'run', 'run', 'run']);
    const runs = items.filter((i) => i.type === 'run') as Array<Extract<typeof items[number], { type: 'run' }>>;
    expect(runs.map((r) => r.messages.map((m) => m.id).join(''))).toEqual(['ab', 'c', 'd']);
    expect(runs[1].own).toBe(true);
  });

  test('a new day inserts a separator and starts a new run even for the same sender', () => {
    const items = groupChatMessages<Msg>([
      { id: 'a', who: 'T1', at: at(10, 23, 50) },
      { id: 'b', who: 'T1', at: at(11, 0, 5) },
    ], info);
    expect(items.map((i) => i.type)).toEqual(['day', 'run', 'day', 'run']);
  });

  test('a pause longer than the gap starts a new run', () => {
    const items = groupChatMessages<Msg>([
      { id: 'a', who: 'T1', at: at(10, 9, 0) },
      { id: 'b', who: 'T1', at: at(10, 9, 15) },
      { id: 'c', who: 'T1', at: at(10, 9, 31) },
    ], info);
    const runs = items.filter((i) => i.type === 'run');
    expect(runs).toHaveLength(2);
  });

  test('messages without a date stay in the current run and add no separator', () => {
    const items = groupChatMessages<Msg>([
      { id: 'a', who: 'T1', at: at(10, 9) },
      { id: 'b', who: 'T1', at: null },
      { id: 'c', who: 'S2', at: null },
    ], info);
    expect(items.map((i) => i.type)).toEqual(['day', 'run', 'run']);
    expect((items[1] as any).messages).toHaveLength(2);
  });

  test('empty input gives no items', () => {
    expect(groupChatMessages<Msg>([], info)).toEqual([]);
  });
});

test('runPosition', () => {
  expect(runPosition(0, 1)).toBe('single');
  expect(runPosition(0, 3)).toBe('first');
  expect(runPosition(1, 3)).toBe('middle');
  expect(runPosition(2, 3)).toBe('last');
});

describe('dayLabelKind', () => {
  const now = new Date(2026, 11, 13, 10, 0);
  test('relative kinds', () => {
    expect(dayLabelKind(new Date(2026, 11, 13, 0, 1), now)).toBe('today');
    expect(dayLabelKind(new Date(2026, 11, 12, 23, 59), now)).toBe('yesterday');
    expect(dayLabelKind(new Date(2026, 11, 8, 12), now)).toBe('weekday');
    expect(dayLabelKind(new Date(2026, 11, 6, 12), now)).toBe('date');
    expect(dayLabelKind(new Date(2025, 11, 30, 12), now)).toBe('dateWithYear');
  });
  test('is calendar based across DST changes', () => {
    expect(dayLabelKind(new Date(2026, 2, 28, 23, 30), new Date(2026, 2, 29, 0, 30))).toBe('yesterday');
  });
});

test('titleAddsInfo ignores reply prefixes and case', () => {
  expect(titleAddsInfo('Re: Ekskursion', 'Ekskursion')).toBe(false);
  expect(titleAddsInfo('SV: re: ekskursion ', 'Ekskursion')).toBe(false);
  expect(titleAddsInfo('', 'Ekskursion')).toBe(false);
  expect(titleAddsInfo('Fravær fredag', 'Ekskursion')).toBe(true);
});

test('summarizeNames', () => {
  expect(summarizeNames(['A', 'B'])).toEqual({ shown: ['A', 'B'], rest: 0 });
  expect(summarizeNames(['A', 'B', 'C'])).toEqual({ shown: ['A', 'B', 'C'], rest: 0 });
  expect(summarizeNames(['A', 'B', 'C', 'D', 'E'])).toEqual({ shown: ['A', 'B'], rest: 3 });
  expect(summarizeNames(['A', 'A', ' ', 'B'])).toEqual({ shown: ['A', 'B'], rest: 0 });
});

describe('filtering', () => {
  const rows = [
    { subject: 'Ekskursion fredag', isUnread: true, isFlagged: false, people: ['Bjørn Lærer', '3a'] },
    { subject: 'Opgavevejledning', isUnread: false, isFlagged: true, people: ['Åse Æblegaard'] },
    { subject: 'Introfest', isUnread: false, isFlagged: false, people: ['Elevrådet'] },
  ];
  const view = (r: typeof rows[number]) => r;

  test('matchesQuery folds Danish letters both ways', () => {
    expect(matchesQuery(['Bjørn Lærer'], 'bjorn')).toBe(true);
    expect(matchesQuery(['Bjørn Lærer'], 'BJØRN')).toBe(true);
    expect(matchesQuery(['Bjørn Lærer'], 'bjoern laerer')).toBe(true);
    expect(matchesQuery(['Åse Æblegaard'], 'ase')).toBe(true);
    expect(matchesQuery(['Åse Æblegaard'], 'aase')).toBe(true);
    expect(matchesQuery(['Åse Æblegaard'], 'ase kurt')).toBe(false);
    expect(matchesQuery(['x'], '   ')).toBe(true);
  });

  test('filterThreads combines quick filter and words', () => {
    expect(filterThreads(rows, view, '', 'all')).toHaveLength(3);
    expect(filterThreads(rows, view, '', 'unread').map((r) => r.subject)).toEqual(['Ekskursion fredag']);
    expect(filterThreads(rows, view, '', 'flagged').map((r) => r.subject)).toEqual(['Opgavevejledning']);
    expect(filterThreads(rows, view, 'fredag 3a', 'all')).toHaveLength(1);
    expect(filterThreads(rows, view, 'fredag', 'flagged')).toHaveLength(0);
  });
});

test('stepIndex clamps and starts from the ends', () => {
  expect(stepIndex(-1, 1, 3)).toBe(0);
  expect(stepIndex(-1, -1, 3)).toBe(2);
  expect(stepIndex(2, 1, 3)).toBe(2);
  expect(stepIndex(0, -1, 3)).toBe(0);
  expect(stepIndex(1, 1, 0)).toBe(-1);
});

test('thread URLs round-trip', () => {
  const url = threadUrl('https://www.lectio.dk', '94', '12345');
  expect(url).toBe('https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=12345');
  expect(threadIdFromUrl(url)).toBe('12345');
  expect(threadIdFromUrl('https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-70')).toBeNull();
  expect(threadIdFromUrl('https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=abc')).toBeNull();
  expect(threadIdFromUrl('https://www.lectio.dk/lectio/94/forside.aspx?type=visbesked&id=1')).toBeNull();
});

describe('list snapshot', () => {
  class MemoryStore implements KeyValueStore {
    map = new Map<string, string>();
    getItem(k: string) { return this.map.get(k) ?? null; }
    setItem(k: string, v: string) { this.map.set(k, v); }
    removeItem(k: string) { this.map.delete(k); }
  }
  const person = { name: 'Test Lærer', fullName: 'Test Lærer', type: 'teacher' as const, contextCardId: 'T1' };
  const thread = (id: string, unread: boolean): SnapshotThread => ({
    threadId: id,
    subject: `Emne ${id}`,
    hasAttachment: false,
    isFlagged: false,
    isRead: !unread,
    isUnread: unread,
    isDeleted: false,
    latestSender: person,
    firstSender: person,
    recipients: { name: '3a', fullName: '3a', type: 'hold' },
    dateText: '10:15',
    date: new Date(2026, 11, 13, 10, 15),
    ctlIndex: 'ctl02',
  });

  test('round-trips threads with dates and folders', () => {
    const store = new MemoryStore();
    const key = snapshotKey('94', '111');
    saveListSnapshot(store, key, { currentFolderName: 'Nyeste', threads: [thread('1', true)], folders: [] }, 1_000);
    const loaded = loadListSnapshot(store, key, 2_000);
    expect(loaded?.currentFolderName).toBe('Nyeste');
    expect(loaded?.threads[0].date?.getTime()).toBe(new Date(2026, 11, 13, 10, 15).getTime());
    expect(loaded?.threads[0].latestSender.name).toBe('Test Lærer');
  });

  test('is scoped by school and student', () => {
    expect(snapshotKey('94', '111')).not.toBe(snapshotKey('94', '222'));
    expect(snapshotKey('94', '111')).not.toBe(snapshotKey('95', '111'));
  });

  test('expires and rejects malformed or future data', () => {
    const store = new MemoryStore();
    const key = snapshotKey('94', '111');
    saveListSnapshot(store, key, { currentFolderName: '', threads: [thread('1', false)], folders: [] }, 0);
    expect(loadListSnapshot(store, key, 31 * 60 * 1000)).toBeNull();
    expect(store.getItem(key)).toBeNull();

    store.setItem(key, '{not json');
    expect(loadListSnapshot(store, key, 0)).toBeNull();
    store.setItem(key, JSON.stringify({ v: 1, savedAt: 0, threads: [{ threadId: 1 }], folders: [] }));
    expect(loadListSnapshot(store, key, 0)).toBeNull();
    saveListSnapshot(store, key, { currentFolderName: '', threads: [], folders: [] }, 10 * 60 * 1000);
    expect(loadListSnapshot(store, key, 0)).toBeNull();
  });

  test('a throwing store never throws', () => {
    const broken: KeyValueStore = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('quota'); },
      removeItem() {},
    };
    expect(() => saveListSnapshot(broken, 'k', { currentFolderName: '', threads: [], folders: [] })).not.toThrow();
    expect(loadListSnapshot(broken, 'k')).toBeNull();
  });

  test('markSnapshotThreadRead only touches the opened unread thread', () => {
    const snap = { savedAt: 0, currentFolderName: '', folders: [], threads: [thread('1', true), thread('2', true)] };
    const next = markSnapshotThreadRead(snap, '1');
    expect(next.threads.map((t) => t.isUnread)).toEqual([false, true]);
    expect(next.threads[0].isRead).toBe(true);
    expect(markSnapshotThreadRead(next, '1')).toBe(next);
  });
});

describe('quietBodyText (signature-only bubbles)', () => {
  test('a body that is only the BetterLectio signature shows the signature text', () => {
    expect(quietBodyText('<a href="https://betterlectio.dk">Sendt fra BetterLectio</a>')).toBe('Sendt fra BetterLectio');
    expect(quietBodyText('<br>[url=https://betterlectio.dk]Sendt fra BetterLectio[/url]')).toBe('Sendt fra BetterLectio');
  });

  test('an empty body gives "" (the bubble then says "(tom besked)")', () => {
    expect(quietBodyText('<br/>&nbsp; <p></p>')).toBe('');
  });

  test('long text is shortened', () => {
    expect(quietBodyText('a'.repeat(300), 20)).toHaveLength(20);
  });
});
