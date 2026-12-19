import { describe, expect, test } from 'bun:test';
import { DEFAULT_NOTIFY_SETTINGS, DEFAULT_POLL_STATE, type FeedEntry, type LessonItem, type Snapshot } from '@/lib/notifications/types';
import {
  badgeText,
  buildScheduleMirror,
  findNextLesson,
  isScheduleMirror,
  lessonTime,
  MIRROR_REWRITE_AFTER_MS,
  shouldWriteMirror,
  summarize,
  unreadFeedCount,
  type PopupInput,
  type PopupScheduleMirror,
} from './summary';

const lesson = (key: string, date: string, start: string, end: string, extra: Partial<LessonItem> = {}): LessonItem => ({
  key, date, start, end, title: '', hold: `1x ${key}`, teachers: [], room: '21', cancelled: false, url: `https://x/${key}`, ...extra,
});

const snapshot = (lessons: LessonItem[], messages?: Snapshot['messages']): Snapshot => ({
  version: 1, owner: '94:1', schedule: { takenAt: 0, weeks: ['2026-W51'], lessons }, messages,
});

const feed = (id: string, read: boolean): FeedEntry => ({ id, type: 'messages', at: 0, title: id, message: '', url: '', read });

// Monday 14 Dec 2026, 10:15 local time
const NOW = new Date(2026, 11, 14, 10, 15).getTime();

describe('findNextLesson', () => {
  test('returns the running lesson as ongoing', () => {
    const next = findNextLesson(snapshot([lesson('MA', '2026-12-14', '10:00', '11:30'), lesson('DA', '2026-12-14', '12:00', '13:30')]), NOW);
    expect(next?.lesson.key).toBe('MA');
    expect(next?.ongoing).toBe(true);
  });

  test('skips ended, cancelled and all-day lessons and picks the earliest upcoming', () => {
    const next = findNextLesson(snapshot([
      lesson('EN', '2026-12-15', '08:00', '09:30'),
      lesson('OLD', '2026-12-14', '08:00', '09:30'),
      lesson('CX', '2026-12-14', '12:00', '13:00', { cancelled: true }),
      lesson('ALL', '2026-12-14', '', ''),
      lesson('DA', '2026-12-14', '13:00', '14:00'),
    ]), NOW);
    expect(next?.lesson.key).toBe('DA');
    expect(next?.ongoing).toBe(false);
  });

  test('is null without a schedule', () => {
    expect(findNextLesson(null, NOW)).toBeNull();
  });
});

describe('summarize', () => {
  test('with notifications off and nothing stored it hides feed counts and knows no lesson', () => {
    const s = summarize({ settings: DEFAULT_NOTIFY_SETTINGS, context: null, state: DEFAULT_POLL_STATE, snapshot: null, feed: [feed('a', false)] }, NOW);
    expect(s.notificationsOn).toBe(false);
    expect(s.lessonState).toBe('unknown');
    expect(s.nextLesson).toBeNull();
    expect(s.unreadFeed).toBe(0);
    expect(s.recentUnread).toEqual([]);
    expect(s.unreadMessages).toBeNull();
    expect(s.checkedAt).toBeNull();
  });

  test('counts unread messages and feed entries when enabled', () => {
    const s = summarize({
      settings: { ...DEFAULT_NOTIFY_SETTINGS, enabled: true },
      context: { origin: 'https://www.lectio.dk', schoolId: '94', elevId: '1', locale: 'da', lastAuthAt: NOW },
      state: { ...DEFAULT_POLL_STATE, lastOkAt: NOW - 60_000 },
      snapshot: snapshot([], { takenAt: 0, items: [
        { id: '1', subject: '', sender: '', dateText: '', unread: true },
        { id: '2', subject: '', sender: '', dateText: '', unread: false },
      ] }),
      feed: [feed('a', false), feed('b', true), feed('c', false)],
    }, NOW);
    expect(s.notificationsOn).toBe(true);
    expect(s.unreadMessages).toBe(1);
    expect(s.unreadFeed).toBe(2);
    expect(s.recentUnread.map((e) => e.id)).toEqual(['a', 'c']);
    expect(s.checkedAt).toBe(NOW - 60_000);
  });
});

describe('badge', () => {
  test('text', () => {
    expect(badgeText(0)).toBe('');
    expect(badgeText(7)).toBe('7');
    expect(badgeText(250)).toBe('99+');
  });

  test('count is zero while notifications are off', () => {
    expect(unreadFeedCount(DEFAULT_NOTIFY_SETTINGS, [feed('a', false)])).toBe(0);
    expect(unreadFeedCount({ ...DEFAULT_NOTIFY_SETTINGS, enabled: true }, [feed('a', false), feed('b', true)])).toBe(1);
  });

  test('lessonTime rejects malformed input', () => {
    expect(lessonTime('2026-12-14', '')).toBeNull();
    expect(lessonTime('14/12', '10:00')).toBeNull();
  });
});

describe('next lesson without notifications (schedule cache copy)', () => {
  const context = { origin: 'https://www.lectio.dk', schoolId: '94', elevId: '1', locale: 'da' as const, lastAuthAt: NOW };
  const mirror = (blocks: PopupScheduleMirror['blocks'], extra: Partial<PopupScheduleMirror> = {}): PopupScheduleMirror => ({
    version: 1, schoolId: '94', studentId: '1', date: '2026-12-14', fetchedAt: NOW - 5 * 60_000, blocks, ...extra,
  });
  const input = (extra: Partial<PopupInput>): PopupInput => ({
    settings: DEFAULT_NOTIFY_SETTINGS, context, state: DEFAULT_POLL_STATE, snapshot: null, feed: [], ...extra,
  });

  test('shows the next lesson from today\'s copy and when it was checked', () => {
    const s = summarize(input({ mirror: mirror([
      { start: 8 * 60, end: 9 * 60 + 30, label: 'Dansk' },
      { start: 11 * 60, end: 12 * 60, label: 'Matematik', cancelled: true },
      { start: 12 * 60 + 30, end: 14 * 60, label: 'Fysik', url: 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1' },
    ]) }), NOW);
    expect(s.notificationsOn).toBe(false);
    expect(s.lessonState).toBe('found');
    expect(s.nextLesson?.lesson.title).toBe('Fysik');
    expect(s.nextLesson?.lesson.start).toBe('12:30');
    expect(s.nextLesson?.lesson.url).toContain('absid=1');
    expect(s.nextLesson?.ongoing).toBe(false);
    expect(s.checkedAt).toBe(NOW - 5 * 60_000);
    expect(s.scope).toBe('today');
    // Notification-only data stays hidden while notifications are off.
    expect(s.unreadMessages).toBeNull();
    expect(s.unreadFeed).toBe(0);
  });

  test('marks a running lesson as ongoing', () => {
    const s = summarize(input({ mirror: mirror([{ start: 10 * 60, end: 11 * 60, label: 'Engelsk' }]) }), NOW);
    expect(s.nextLesson?.ongoing).toBe(true);
  });

  test('knows that nothing is left today', () => {
    const s = summarize(input({ mirror: mirror([{ start: 8 * 60, end: 9 * 60, label: 'Dansk' }]) }), NOW);
    expect(s.lessonState).toBe('none');
    expect(s.scope).toBe('today');
  });

  test('ignores yesterday\'s copy and another student\'s copy', () => {
    const yesterday = summarize(input({ mirror: mirror([{ start: 12 * 60, end: 13 * 60, label: 'Dansk' }], { date: '2026-12-13' }) }), NOW);
    expect(yesterday.lessonState).toBe('unknown');
    expect(yesterday.checkedAt).toBeNull();
    const other = summarize(input({ mirror: mirror([{ start: 12 * 60, end: 13 * 60, label: 'Dansk' }], { studentId: '2' }) }), NOW);
    expect(other.lessonState).toBe('unknown');
    const otherSchool = summarize(input({ mirror: mirror([{ start: 12 * 60, end: 13 * 60, label: 'Dansk' }], { schoolId: '95' }) }), NOW);
    expect(otherSchool.lessonState).toBe('unknown');
  });

  test('uses the last snapshot when there is no copy, and the newer source for today', () => {
    const snap: Snapshot = { version: 1, owner: '94:1', schedule: { takenAt: NOW - 60 * 60_000, weeks: ['2026-W51'], lessons: [
      lesson('MA', '2026-12-14', '12:00', '13:00'),
      lesson('EN', '2026-12-15', '08:00', '09:00'),
    ] } };
    const fromSnapshot = summarize(input({ snapshot: snap }), NOW);
    expect(fromSnapshot.nextLesson?.lesson.key).toBe('MA');
    expect(fromSnapshot.scope).toBe('week');
    // Notifications off: the poll time is not "checked", and the snapshot alone gives no check time.
    expect(fromSnapshot.checkedAt).toBeNull();

    // A newer copy says MA was cancelled today: today comes from the copy, later days from the snapshot.
    const both = summarize(input({ snapshot: snap, mirror: mirror([{ start: 12 * 60, end: 13 * 60, label: '1x MA', cancelled: true }]) }), NOW);
    expect(both.nextLesson?.lesson.key).toBe('EN');
    expect(both.scope).toBe('week');
  });

  test('a snapshot owned by another student is not shown', () => {
    const snap: Snapshot = { version: 1, owner: '94:2', schedule: { takenAt: NOW, weeks: [], lessons: [lesson('MA', '2026-12-14', '12:00', '13:00')] } };
    expect(summarize(input({ snapshot: snap }), NOW).lessonState).toBe('unknown');
  });

  test('a long-empty old schedule is unknown, not "no lessons"', () => {
    const snap: Snapshot = { version: 1, owner: '94:1', schedule: { takenAt: NOW - 3 * 24 * 60 * 60_000, weeks: [], lessons: [] } };
    expect(summarize(input({ snapshot: snap }), NOW).lessonState).toBe('unknown');
  });

  test('with notifications on the newest of poll and copy is the check time', () => {
    const s = summarize(input({
      settings: { ...DEFAULT_NOTIFY_SETTINGS, enabled: true },
      state: { ...DEFAULT_POLL_STATE, lastOkAt: NOW - 30 * 60_000 },
      mirror: mirror([], { fetchedAt: NOW - 2 * 60_000 }),
    }), NOW);
    expect(s.checkedAt).toBe(NOW - 2 * 60_000);
  });

  test('malformed stored copies are rejected', () => {
    expect(isScheduleMirror(null)).toBe(false);
    expect(isScheduleMirror({ version: 2 })).toBe(false);
    expect(isScheduleMirror(mirror([]))).toBe(true);
    const s = summarize(input({ mirror: { nope: true } as unknown as PopupScheduleMirror }), NOW);
    expect(s.lessonState).toBe('unknown');
  });
});

describe('schedule cache copy', () => {
  const owner = { schoolId: '94', studentId: '1' };

  test('keeps only what the popup needs and drops broken blocks', () => {
    const m = buildScheduleMirror([
      { start: 480, end: 570, label: 'Dansk', cancelled: false, activityUrl: 'https://www.lectio.dk/x' },
      { start: Number.NaN, end: 600, label: 'Broken' },
      { start: 600, end: 660, label: 'Fysik', cancelled: true },
    ], owner, NOW);
    expect(m.date).toBe('2026-12-14');
    expect(m.blocks).toEqual([
      { start: 480, end: 570, label: 'Dansk', url: 'https://www.lectio.dk/x' },
      { start: 600, end: 660, label: 'Fysik', cancelled: true },
    ]);
  });

  test('is rewritten only when something changed or it is getting old', () => {
    const a = buildScheduleMirror([{ start: 480, end: 570, label: 'Dansk' }], owner, NOW);
    expect(shouldWriteMirror(undefined, a)).toBe(true);
    expect(shouldWriteMirror(a, { ...a, fetchedAt: NOW + 60_000 })).toBe(false);
    expect(shouldWriteMirror(a, { ...a, fetchedAt: NOW + MIRROR_REWRITE_AFTER_MS })).toBe(true);
    expect(shouldWriteMirror(a, { ...a, blocks: [] })).toBe(true);
    expect(shouldWriteMirror(a, { ...a, studentId: '2' })).toBe(true);
    expect(shouldWriteMirror(a, { ...a, date: '2026-12-15' })).toBe(true);
  });
});
