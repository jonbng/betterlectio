import { describe, expect, test } from 'bun:test';
import { mergeCachedMissing, type OpgaverScan } from './missing-opgaver';

// Synthetic rows only.
const NOW = new Date(2026, 11, 12, 12, 0);
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);
const row = (id: string, status: 'mangler' | 'venter' | 'afleveret', deadline: Date, studentTime = '2') => ({
  title: `Opgave ${id}`,
  hold: '2x MA',
  deadline,
  deadlineText: '',
  url: `/lectio/1/ElevAflevering.aspx?elevid=1&exerciseid=${id}`,
  status,
  studentTime,
});
const scan = (missingIds: string[], submitted: string[] = []): OpgaverScan => ({
  missing: missingIds.map((id) => ({ ...row(id, 'mangler', daysAgo(3)) })),
  submittedIds: new Set(submitted),
});

describe('mergeCachedMissing (no filter postback on the forside)', () => {
  test('adds cached missing rows the filtered GET did not show', () => {
    const merged = mergeCachedMissing(scan(['1']), [row('2', 'mangler', daysAgo(20))], NOW);
    expect(merged.missing.map((m) => m.url.split('=').pop())).toEqual(['1', '2']);
  });

  test('never duplicates, never re-adds submitted, ignores non-missing and future rows', () => {
    const merged = mergeCachedMissing(
      scan(['1'], ['3']),
      [
        row('1', 'mangler', daysAgo(3)),
        row('3', 'mangler', daysAgo(5)),
        row('4', 'venter', daysAgo(1)),
        row('5', 'mangler', new Date(NOW.getTime() + 60_000)),
      ],
      NOW,
    );
    expect(merged.missing).toHaveLength(1);
  });

  test('same age rule as the page: 60 days, 7 for zero-elevtid assignments', () => {
    const merged = mergeCachedMissing(
      scan([]),
      [row('6', 'mangler', daysAgo(61)), row('7', 'mangler', daysAgo(10), '0'), row('8', 'mangler', daysAgo(6), '0')],
      NOW,
    );
    expect(merged.missing.map((m) => m.url.split('=').pop())).toEqual(['8']);
  });

  test('no cache → scan unchanged', () => {
    const s = scan(['1']);
    expect(mergeCachedMissing(s, null, NOW)).toBe(s);
  });
});
