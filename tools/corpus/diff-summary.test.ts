import { describe, expect, test } from 'bun:test';
import { summarizeModelDiff } from './diff-summary';

describe('summarizeModelDiff', () => {
  test('equal models give no lines', () => {
    expect(summarizeModelDiff({ a: [1, 2], b: { c: 'x' } }, { a: [1, 2], b: { c: 'x' } })).toEqual([]);
  });
  test('a parser that lost its table reads as counts, not a 400-line diff', () => {
    const golden = { holds: [{ hold: 'A' }, { hold: 'B' }], totals: { regular: { pct: '1,0%' } }, period: { start: '2026-08-01' } };
    const actual = { holds: [], totals: null, period: { start: '2026-08-01' } };
    expect(summarizeModelDiff(golden, actual)).toEqual(['holds: 2 items → 0 items', 'totals: object → null']);
  });
  test('scalar and missing-field changes name their path', () => {
    expect(summarizeModelDiff({ rows: [{ pct: '5,0%', kind: 'x' }] }, { rows: [{ pct: '50%' }] })).toEqual([
      'rows[0].pct: "5,0%" → "50%"',
      'rows[0].kind: "x" → missing',
    ]);
  });
  test('long lists are capped', () => {
    const e = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
    const lines = summarizeModelDiff(e, {}, 3);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe('… and 9 more differences');
  });
});
