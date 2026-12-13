import { describe, expect, test } from 'bun:test';
import {
  STORE_EXTENSION_IDS,
  getStoreListing,
  isRatingEligible,
  isSameLocalDay,
  localPromptShownToday,
  markLocalPromptShown,
  readActivity,
  readRating,
  recordActiveDay,
  writeRating,
} from './product-prompts';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

const day = (iso: string, hour = 12) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, hour);
};

describe('active days', () => {
  test('records distinct local days and keeps the first day', () => {
    const storage = memoryStorage();
    recordActiveDay(storage, day('2026-12-01', 8));
    recordActiveDay(storage, day('2026-12-01', 20));
    recordActiveDay(storage, day('2026-12-03'));
    expect(readActivity(storage)).toEqual({ firstDay: '2026-12-01', days: ['2026-12-01', '2026-12-03'] });
  });

  test('ignores garbage in storage', () => {
    expect(readActivity(memoryStorage({ 'bl-active-days-v1': '{"firstDay":"x"}' }))).toBeNull();
  });
});

describe('rating prompt eligibility (once, after about two weeks of use)', () => {
  const activeDays = (n: number) => Array.from({ length: n }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);

  test('not before 14 days since first use', () => {
    expect(isRatingEligible({ firstDay: '2026-12-01', days: activeDays(10) }, null, day('2026-12-14'))).toBe(false);
    expect(isRatingEligible({ firstDay: '2026-12-01', days: activeDays(10) }, null, day('2026-12-15'))).toBe(true);
  });

  test('needs enough active days, not just calendar time', () => {
    expect(isRatingEligible({ firstDay: '2026-11-01', days: activeDays(7) }, null, day('2026-12-20'))).toBe(false);
    expect(isRatingEligible({ firstDay: '2026-11-01', days: activeDays(8) }, null, day('2026-12-20'))).toBe(true);
  });

  test('never again after it was shown, rated or dismissed', () => {
    const activity = { firstDay: '2026-11-01', days: activeDays(20) };
    for (const status of ['shown', 'rated', 'dismissed'] as const) {
      const storage = memoryStorage();
      writeRating(storage, status);
      expect(readRating(storage)?.status).toBe(status);
      expect(isRatingEligible(activity, readRating(storage), day('2027-01-20'))).toBe(false);
    }
  });

  test('no activity record means no prompt', () => {
    expect(isRatingEligible(null, null)).toBe(false);
  });
});

describe('store listing by extension id', () => {
  test('maps each published id to its own store', () => {
    expect(getStoreListing(STORE_EXTENSION_IDS.chrome)?.url).toContain('chromewebstore.google.com');
    expect(getStoreListing(STORE_EXTENSION_IDS.edge)?.url).toContain('microsoftedge.microsoft.com');
    expect(getStoreListing(STORE_EXTENSION_IDS.firefox)?.url).toContain('addons.mozilla.org');
  });

  test('Safari, dev and unknown ids get no listing', () => {
    expect(getStoreListing('dk.echolabs.betterlectio.app.Extension (ABCDE12345)')).toBeNull();
    expect(getStoreListing('abcdefghijklmnopabcdefghijklmnop')).toBeNull();
    expect(getStoreListing(undefined)).toBeNull();
  });
});

describe('one local prompt per day', () => {
  test('marks and checks the local day', () => {
    const storage = memoryStorage();
    expect(localPromptShownToday(storage, day('2026-12-14'))).toBe(false);
    markLocalPromptShown(storage, day('2026-12-14', 9));
    expect(localPromptShownToday(storage, day('2026-12-14', 23))).toBe(true);
    expect(localPromptShownToday(storage, day('2026-12-15', 1))).toBe(false);
  });

  test('same local day for timestamps from other prompts', () => {
    expect(isSameLocalDay(day('2026-12-14', 8).getTime(), day('2026-12-14', 22))).toBe(true);
    expect(isSameLocalDay(day('2026-12-13', 23).getTime(), day('2026-12-14', 1))).toBe(false);
    expect(isSameLocalDay(null)).toBe(false);
  });
});
