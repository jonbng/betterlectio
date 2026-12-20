import { describe, expect, test } from 'bun:test';
import { DEFAULT_NOTIFY_SETTINGS, DEFAULT_POLL_STATE, type FeedEntry, type LessonItem, type Snapshot } from '@/lib/notifications/types';
import {
  badgeText,
  buildScheduleMirror,
  findNextLesson,
  isScheduleMirror,
  isUnreadMirror,
  lessonTime,
  lessonWhen,
  MIRROR_REWRITE_AFTER_MS,
  shouldWriteMirror,
  shouldWriteUnreadMirror,
  summarize,
  UNREAD_MAX_AGE_MS,
  unreadAgeHint,
  unreadFeedCount,
  type PopupInput,
  type PopupScheduleMirror,
  type PopupUnreadMirror,
} from './summary';
import {
  buildWeekEntry,
  isOwnWeekSchedule,
  isWeekMirror,
  liveWeekEntries,
  mergeWeekMirror,
  shouldWriteWeekMirror,
} from './week-mirror';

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

describe('unread count copy (notifications off)', () => {
  const context = { origin: 'https://www.lectio.dk', schoolId: '94', elevId: '1', locale: 'da' as const, lastAuthAt: NOW };
  const input = (extra: Partial<PopupInput>): PopupInput => ({
    settings: DEFAULT_NOTIFY_SETTINGS, context, state: DEFAULT_POLL_STATE, snapshot: null, feed: [], ...extra,
  });
  const copy = (extra: Partial<PopupUnreadMirror> = {}): PopupUnreadMirror => ({
    count: 3, at: NOW - 10 * 60_000, schoolId: '94', studentId: '1', ...extra,
  });

  test('a fresh copy shows the count without an age hint', () => {
    const s = summarize(input({ unread: copy() }), NOW);
    expect(s.unreadMessages).toBe(3);
    expect(s.unreadAt).toBe(NOW - 10 * 60_000);
    expect(unreadAgeHint(s.unreadAt, NOW)).toBeNull();
  });

  test('a 3 h old copy says when it was read', () => {
    const at = new Date(2026, 11, 14, 7, 15).getTime();
    const s = summarize(input({ unread: copy({ at }) }), NOW);
    expect(s.unreadMessages).toBe(3);
    expect(unreadAgeHint(s.unreadAt, NOW)).toBe('kl. 7.15');
    expect(unreadAgeHint(new Date(2026, 11, 13, 14, 5).getTime(), NOW)).toBe('i går kl. 14.05');
    expect(unreadAgeHint(new Date(2026, 11, 10, 14, 5).getTime(), NOW)).toBe('10. dec. kl. 14.05');
    expect(unreadAgeHint(at, NOW, 'en')).toBe('at 07:15');
  });

  test('another student\'s or school\'s copy is ignored', () => {
    expect(summarize(input({ unread: copy({ studentId: '2' }) }), NOW).unreadMessages).toBeNull();
    expect(summarize(input({ unread: copy({ schoolId: '95' }) }), NOW).unreadMessages).toBeNull();
  });

  test('a week-old copy is not shown, a malformed one is rejected', () => {
    expect(summarize(input({ unread: copy({ at: NOW - UNREAD_MAX_AGE_MS - 1 }) }), NOW).unreadMessages).toBeNull();
    expect(isUnreadMirror({ count: -1, at: NOW, schoolId: '94', studentId: '1' })).toBe(false);
    expect(summarize(input({ unread: { nope: 1 } as unknown as PopupUnreadMirror }), NOW).unreadMessages).toBeNull();
  });

  test('the snapshot\'s messages win when notifications are on', () => {
    const s = summarize(input({
      settings: { ...DEFAULT_NOTIFY_SETTINGS, enabled: true },
      snapshot: snapshot([], { takenAt: 0, items: [{ id: '1', subject: '', sender: '', dateText: '', unread: true }] }),
      unread: copy({ count: 9 }),
    }), NOW);
    expect(s.unreadMessages).toBe(1);
    expect(s.unreadAt).toBeNull();
  });

  test('is rewritten only on change or when it gets old', () => {
    const a = copy();
    expect(shouldWriteUnreadMirror(undefined, a)).toBe(true);
    expect(shouldWriteUnreadMirror(a, { ...a, at: a.at + 60_000 })).toBe(false);
    expect(shouldWriteUnreadMirror(a, { ...a, count: 4 })).toBe(true);
    expect(shouldWriteUnreadMirror(a, { ...a, studentId: '2' })).toBe(true);
    expect(shouldWriteUnreadMirror(a, { ...a, at: a.at + MIRROR_REWRITE_AFTER_MS })).toBe(true);
  });
});

describe('week copy (own SkemaNy)', () => {
  const context = { origin: 'https://www.lectio.dk', schoolId: '94', elevId: '1', locale: 'da' as const, lastAuthAt: NOW };
  const input = (extra: Partial<PopupInput>): PopupInput => ({
    settings: DEFAULT_NOTIFY_SETTINGS, context, state: DEFAULT_POLL_STATE, snapshot: null, feed: [], ...extra,
  });
  // Sunday 3 Jan 2027 20:00; next week is 2027-W01 (Mon 4 Jan – Sun 10 Jan).
  const SUNDAY = new Date(2027, 0, 3, 20, 0).getTime();
  const W01_DAYS = ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'];
  const owner = { schoolId: '94', studentId: '1' };

  test('on a Sunday the Monday lesson is found and labelled with the weekday', () => {
    const entry = buildWeekEntry(W01_DAYS, [
      { date: '2027-01-04', start: '10:00', end: '11:30', label: 'Dansk' },
      { date: '2027-01-04', start: '08:10', end: '09:40', label: 'Matematik', room: '21', url: 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=7' },
      { date: '2027-01-04', start: '07:00', end: '08:00', label: 'Morgensang', cancelled: true },
    ], SUNDAY - 60_000);
    expect(entry?.week).toBe('2027-W01');
    const week = mergeWeekMirror(undefined, owner, entry!, SUNDAY);
    const s = summarize(input({ week }), SUNDAY);
    expect(s.lessonState).toBe('found');
    expect(s.scope).toBe('week');
    expect(s.nextLesson?.lesson.title).toBe('Matematik');
    expect(s.nextLesson?.lesson.room).toBe('21');
    expect(s.nextLesson?.lesson.url).toContain('absid=7');
    expect(lessonWhen(s.nextLesson!, SUNDAY)).toBe('mandag 4. jan. · 8.10–9.40');
    expect(lessonWhen(s.nextLesson!, SUNDAY, 'en')).toBe('Monday 4 Jan · 08:10–09:40');
    expect(s.checkedAt).toBe(SUNDAY - 60_000);
  });

  test('an expired week copy is ignored', () => {
    const entry = buildWeekEntry(W01_DAYS, [{ date: '2027-01-08', start: '08:10', end: '09:40', label: 'Fysik' }], SUNDAY);
    const week = mergeWeekMirror(undefined, owner, entry!, SUNDAY);
    const later = new Date(2027, 0, 11, 7, 0).getTime(); // Monday of W02
    const s = summarize(input({ week }), later);
    expect(s.lessonState).toBe('unknown');
    expect(s.scope).toBe('today');
    expect(s.checkedAt).toBeNull();
  });

  test('another student\'s week copy is ignored', () => {
    const entry = buildWeekEntry(W01_DAYS, [{ date: '2027-01-04', start: '08:10', end: '09:40', label: 'Fysik' }], SUNDAY);
    const week = mergeWeekMirror(undefined, { schoolId: '94', studentId: '2' }, entry!, SUNDAY);
    expect(summarize(input({ week }), SUNDAY).lessonState).toBe('unknown');
  });

  test('a week that is neither this nor next week is not copied', () => {
    expect(buildWeekEntry(['2027-01-11', '2027-01-12'], [], SUNDAY)).toBeNull();
    expect(buildWeekEntry(['2027-01-04', '2027-01-11'], [], SUNDAY)).toBeNull();
    expect(buildWeekEntry([], [], SUNDAY)).toBeNull();
  });

  test('the newest source wins per day: a newer week copy overrides an older snapshot day', () => {
    const snap: Snapshot = { version: 1, owner: '94:1', schedule: { takenAt: NOW - 3 * 60 * 60_000, weeks: ['2026-W51'], lessons: [
      lesson('MA', '2026-12-14', '12:00', '13:00'),
      lesson('EN', '2026-12-15', '08:00', '09:00'),
    ] } };
    const entry = buildWeekEntry(
      ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'],
      [{ date: '2026-12-14', start: '12:00', end: '13:00', label: 'Matematik', cancelled: true }, { date: '2026-12-15', start: '08:00', end: '09:00', label: 'Engelsk' }],
      NOW - 5 * 60_000,
    );
    const week = mergeWeekMirror(undefined, owner, entry!, NOW);
    const s = summarize(input({ snapshot: snap, week }), NOW);
    expect(s.nextLesson?.lesson.title).toBe('Engelsk');
  });

  test('a week copy from a page loaded earlier loses to a newer snapshot, however often the copy re-runs', () => {
    const W51_DAYS = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
    const loadedAt = new Date(2026, 11, 14, 8, 0).getTime(); // SkemaNy tab opened Monday 08:00
    const snap: Snapshot = { version: 1, owner: '94:1', schedule: { takenAt: NOW - 12 * 60_000, weeks: ['2026-W51'], lessons: [
      lesson('MA', '2026-12-14', '12:00', '13:00', { cancelled: true }),
      lesson('EN', '2026-12-15', '08:00', '09:00'),
    ] } };
    const pageLessons = [
      { date: '2026-12-14', start: '12:00', end: '13:00', label: 'Matematik' },
      { date: '2026-12-15', start: '08:00', end: '09:00', label: 'Engelsk' },
    ];
    // The bridge copies the open tab at 08:00 and again at 10:15: the stamp stays the load time.
    const first = mergeWeekMirror(undefined, owner, buildWeekEntry(W51_DAYS, pageLessons, loadedAt, loadedAt)!, loadedAt);
    const rerun = mergeWeekMirror(first, owner, buildWeekEntry(W51_DAYS, pageLessons, NOW, loadedAt)!, NOW);
    expect(rerun.weeks[0].fetchedAt).toBe(loadedAt);
    expect(shouldWriteWeekMirror(first, rerun)).toBe(false);
    const s = summarize(input({ settings: { ...DEFAULT_NOTIFY_SETTINGS, enabled: true }, snapshot: snap, week: rerun, state: { ...DEFAULT_POLL_STATE, lastOkAt: NOW - 12 * 60_000 } }), NOW);
    expect(s.nextLesson?.lesson.title).not.toBe('Matematik');
    expect(s.nextLesson?.lesson.key).toBe('EN');
    expect(s.checkedAt).toBe(NOW - 12 * 60_000);
    // Without notifications the check time is the page load, not the last copy run.
    const offline = summarize(input({ week: rerun }), NOW);
    expect(offline.checkedAt).toBe(loadedAt);
    // A load time in the future (clock skew) is clamped to now.
    expect(buildWeekEntry(W51_DAYS, pageLessons, NOW, NOW + 60_000)?.fetchedAt).toBe(NOW);
  });

  test('an older tab does not overwrite the copy a later-loaded tab saved', () => {
    const W51_DAYS = ['2026-12-14', '2026-12-15', '2026-12-16'];
    const older = buildWeekEntry(W51_DAYS, [{ date: '2026-12-15', start: '08:00', end: '09:00', label: 'Engelsk' }], NOW, NOW - 2 * 24 * 60 * 60_000)!;
    const newer = buildWeekEntry(W51_DAYS, [{ date: '2026-12-15', start: '08:00', end: '09:00', label: 'Engelsk', cancelled: true }], NOW, NOW - 60_000)!;
    const stored = mergeWeekMirror(undefined, owner, newer, NOW);
    const afterOld = mergeWeekMirror(stored, owner, older, NOW);
    expect(afterOld.weeks[0]).toEqual(newer);
    expect(shouldWriteWeekMirror(stored, afterOld)).toBe(false);
    // A reload of the same lessons moves the stamp forward.
    const reloaded = mergeWeekMirror(stored, owner, { ...newer, fetchedAt: NOW }, NOW);
    expect(shouldWriteWeekMirror(stored, reloaded)).toBe(true);
  });

  test('merging keeps the same owner\'s other live week and drops ended ones', () => {
    const thisWeek = buildWeekEntry(['2026-12-28', '2026-12-29'], [], new Date(2026, 11, 28, 9).getTime())!;
    const nextWeek = buildWeekEntry(W01_DAYS, [], new Date(2026, 11, 28, 9).getTime())!;
    const both = mergeWeekMirror(mergeWeekMirror(undefined, owner, thisWeek, thisWeek.fetchedAt), owner, nextWeek, nextWeek.fetchedAt);
    expect(both.weeks.map((w) => w.week)).toEqual(['2026-W53', '2027-W01']);
    expect(liveWeekEntries(both, SUNDAY).map((w) => w.week)).toEqual(['2026-W53', '2027-W01']);
    const monday = new Date(2027, 0, 4, 9, 0).getTime();
    expect(liveWeekEntries(both, monday).map((w) => w.week)).toEqual(['2027-W01']);
    const afterNewYear = mergeWeekMirror(both, owner, { ...nextWeek, fetchedAt: monday }, monday);
    expect(afterNewYear.weeks.map((w) => w.week)).toEqual(['2027-W01']);
    expect(shouldWriteWeekMirror(both, both)).toBe(false);
    expect(shouldWriteWeekMirror(both, afterNewYear)).toBe(true);
    const otherOwner = mergeWeekMirror(both, { schoolId: '94', studentId: '2' }, nextWeek, nextWeek.fetchedAt);
    expect(otherOwner.weeks).toHaveLength(1);
    expect(isWeekMirror(both)).toBe(true);
    expect(isWeekMirror({ version: 1, schoolId: '94', studentId: '1', weeks: [{ week: 'x' }] })).toBe(false);
  });

  test('only the student\'s own SkemaNy page counts', () => {
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/SkemaNy.aspx', '94', '1')).toBe(true);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/SkemaNy.aspx?type=elev&elevid=1&week=012027', '94', '1')).toBe(true);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/SkemaNy.aspx?type=elev&elevid=2', '94', '1')).toBe(false);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/SkemaNy.aspx?type=laerer&laererid=5', '94', '1')).toBe(false);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/SkemaNy.aspx?type=lokale&id=9', '94', '1')).toBe(false);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/95/SkemaNy.aspx', '94', '1')).toBe(false);
    expect(isOwnWeekSchedule('https://www.lectio.dk/lectio/94/Skema1dag.aspx', '94', '1')).toBe(false);
  });

  test('lesson labels for today and a running lesson', () => {
    const today = summarize(input({ mirror: { version: 1, schoolId: '94', studentId: '1', date: '2026-12-14', fetchedAt: NOW, blocks: [{ start: 12 * 60 + 30, end: 14 * 60, label: 'Fysik' }] } }), NOW);
    expect(lessonWhen(today.nextLesson!, NOW)).toBe('i dag · 12.30–14.00');
    const running = summarize(input({ mirror: { version: 1, schoolId: '94', studentId: '1', date: '2026-12-14', fetchedAt: NOW, blocks: [{ start: 10 * 60, end: 11 * 60 + 5, label: 'Fysik' }] } }), NOW);
    expect(lessonWhen(running.nextLesson!, NOW)).toBe('til 11.05');
  });
});
