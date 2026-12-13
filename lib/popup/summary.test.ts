import { describe, expect, test } from 'bun:test';
import { DEFAULT_NOTIFY_SETTINGS, DEFAULT_POLL_STATE, type FeedEntry, type LessonItem, type Snapshot } from '@/lib/notifications/types';
import { badgeText, findNextLesson, lessonTime, summarize, unreadFeedCount } from './summary';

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
  test('is not ready while notifications are off and hides feed counts', () => {
    const s = summarize({ settings: DEFAULT_NOTIFY_SETTINGS, context: null, state: DEFAULT_POLL_STATE, snapshot: null, feed: [feed('a', false)] }, NOW);
    expect(s.ready).toBe(false);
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
    expect(s.ready).toBe(true);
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
