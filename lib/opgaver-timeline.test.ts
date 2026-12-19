import { describe, expect, test } from 'bun:test';
import { getIsoWeekKey } from '@/lib/iso-week';
import {
  compareWeekKeys,
  pastExpandedKey,
  readPastExpanded,
  resolvePastSection,
  splitTimeline,
  writePastExpanded,
} from './opgaver-timeline';

/** A week group the way OpgaverPage builds it: keyed by the deadline's ISO week. */
function week(deadline: Date, status = 'venter') {
  return { key: getIsoWeekKey(deadline), entries: [{ deadline, status }] };
}

const keys = (weeks: { key: string }[]) => weeks.map(w => w.key);

describe('splitTimeline', () => {
  test('current week and later are upcoming (oldest first), earlier weeks past (newest first)', () => {
    const today = new Date(2026, 11, 19, 12, 0); // Sat 19 Dec 2026, ISO 2026-W51
    const weeks = [
      week(new Date(2026, 7, 24)), // W35
      week(new Date(2027, 0, 12)), // W02
      week(new Date(2026, 11, 14)), // W51 (Monday this week)
      week(new Date(2026, 11, 10)), // W50
      week(new Date(2026, 11, 22)), // W52
    ];
    const { upcoming, past } = splitTimeline(weeks, today);
    expect(keys(upcoming)).toEqual(['2026-W51', '2026-W52', '2027-W02']);
    expect(keys(past)).toEqual(['2026-W50', '2026-W35']);
  });

  test('Monday boundary: Sunday 23:59 is last week, Monday 00:00 is this week', () => {
    const mondayMorning = new Date(2026, 11, 14, 0, 5); // Mon 14 Dec 2026
    const weeks = [
      week(new Date(2026, 11, 13, 23, 59)), // Sun before → W50
      week(new Date(2026, 11, 14, 0, 0)), // Mon 00:00 → W51
    ];
    const { upcoming, past } = splitTimeline(weeks, mondayMorning);
    expect(keys(upcoming)).toEqual(['2026-W51']);
    expect(keys(past)).toEqual(['2026-W50']);

    // Late Sunday evening, the same Sunday deadline is still "this week".
    const sundayNight = new Date(2026, 11, 13, 23, 30);
    const before = splitTimeline(weeks, sundayNight);
    expect(keys(before.upcoming)).toEqual(['2026-W50', '2026-W51']);
    expect(before.past).toEqual([]);
  });

  test('year change: Uge 53 of 2026 is this week on 1 Jan 2027, Uge 1 of 2027 is next', () => {
    const newYearsDay = new Date(2027, 0, 1, 10, 0); // Fri, still ISO 2026-W53
    expect(getIsoWeekKey(newYearsDay)).toBe('2026-W53');
    const weeks = [
      week(new Date(2027, 0, 5)), // 2027-W01
      week(new Date(2026, 11, 28)), // 2026-W53
      week(new Date(2026, 11, 21)), // 2026-W52
      week(new Date(2026, 0, 2)), // 2026-W01: same week number a year earlier
    ];
    const { upcoming, past } = splitTimeline(weeks, newYearsDay);
    expect(keys(upcoming)).toEqual(['2026-W53', '2027-W01']);
    expect(keys(past)).toEqual(['2026-W52', '2026-W01']);
  });

  test('year change: 2027-W01 sorts after 2026-W53 and a Dec 30 deadline can be 2026-W01', () => {
    expect(compareWeekKeys('2026-W53', '2027-W01')).toBeLessThan(0);
    expect(compareWeekKeys('2027-W01', '2026-W53')).toBeGreaterThan(0);
    // 2025-12-29 belongs to ISO 2026-W01: it is upcoming on 2 Jan 2026.
    const { upcoming, past } = splitTimeline([week(new Date(2025, 11, 29))], new Date(2026, 0, 2));
    expect(keys(upcoming)).toEqual(['2026-W01']);
    expect(past).toEqual([]);
  });

  test('a handed-in assignment due today (already past its time) stays in Denne uge', () => {
    const today = new Date(2026, 11, 16, 18, 0); // Wed evening
    const dueThisMorning = week(new Date(2026, 11, 16, 8, 0), 'afleveret');
    const dueMonday = week(new Date(2026, 11, 14, 8, 0), 'mangler');
    const { upcoming, past } = splitTimeline([dueThisMorning, dueMonday], today);
    expect(keys(upcoming)).toEqual(['2026-W51', '2026-W51']);
    expect(past).toEqual([]);
  });

  test('nothing upcoming: everything is past, newest first', () => {
    const today = new Date(2027, 5, 30); // end of school year
    const weeks = [week(new Date(2027, 4, 3)), week(new Date(2027, 5, 14)), week(new Date(2026, 8, 1))];
    const { upcoming, past } = splitTimeline(weeks, today);
    expect(upcoming).toEqual([]);
    expect(keys(past)).toEqual(['2027-W24', '2027-W18', '2026-W36']);
  });

  test('nothing past: a new school year with only upcoming work', () => {
    const today = new Date(2026, 7, 10); // Mon 10 Aug 2026
    const weeks = [week(new Date(2026, 7, 28)), week(new Date(2026, 7, 12))];
    const { upcoming, past } = splitTimeline(weeks, today);
    expect(keys(upcoming)).toEqual(['2026-W33', '2026-W35']);
    expect(past).toEqual([]);
  });

  test('no weeks at all', () => {
    expect(splitTimeline([], new Date(2026, 11, 19))).toEqual({ upcoming: [], past: [] });
  });

  test('does not mutate the input array', () => {
    const weeks = [week(new Date(2026, 11, 22)), week(new Date(2026, 11, 1))];
    const copy = [...weeks];
    splitTimeline(weeks, new Date(2026, 11, 19));
    expect(weeks).toEqual(copy);
  });
});

describe('resolvePastSection', () => {
  test('follows the saved choice in the plain view', () => {
    expect(resolvePastSection({ savedExpanded: false, narrowed: false, upcomingEmpty: false }))
      .toEqual({ expanded: false, forced: false });
    expect(resolvePastSection({ savedExpanded: true, narrowed: false, upcomingEmpty: false }))
      .toEqual({ expanded: true, forced: false });
  });

  test('opens (without a toggle) while searching or filtering', () => {
    expect(resolvePastSection({ savedExpanded: false, narrowed: true, upcomingEmpty: false }))
      .toEqual({ expanded: true, forced: true });
  });

  test('opens (without a toggle) when nothing is upcoming', () => {
    expect(resolvePastSection({ savedExpanded: false, narrowed: false, upcomingEmpty: true }))
      .toEqual({ expanded: true, forced: true });
  });
});

describe('past expanded storage', () => {
  function memoryStorage() {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v); },
    };
  }

  test('key is per school and student', () => {
    expect(pastExpandedKey('94', '123')).toBe('bl-opgaver-past-expanded:94:123');
    expect(pastExpandedKey('94', null)).toBe('bl-opgaver-past-expanded:94:anon');
    expect(pastExpandedKey('94', '1')).not.toBe(pastExpandedKey('94', '2'));
  });

  test('collapsed by default, remembers a choice', () => {
    const storage = memoryStorage();
    const key = pastExpandedKey('94', '1');
    expect(readPastExpanded(key, storage)).toBe(false);
    writePastExpanded(key, true, storage);
    expect(readPastExpanded(key, storage)).toBe(true);
    writePastExpanded(key, false, storage);
    expect(readPastExpanded(key, storage)).toBe(false);
  });

  test('blocked storage never throws', () => {
    const broken = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceeded'); },
    };
    expect(readPastExpanded('k', broken)).toBe(false);
    expect(() => writePastExpanded('k', true, broken)).not.toThrow();
    expect(readPastExpanded('k', null)).toBe(false);
  });
});
