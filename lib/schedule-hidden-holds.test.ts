import { describe, expect, test } from 'bun:test';
import {
  applyHiddenHolds,
  collectWeekHolds,
  makeHiddenHoldMatcher,
  readTaggedHolds,
  sanitizeHiddenHolds,
  tagBrickHolds,
} from './schedule-hidden-holds';
import { docFrom, weekHtml } from './schedule-extras.fixture';

describe('sanitizeHiddenHolds', () => {
  test('keeps valid entries, drops junk and duplicates, bounds the list', () => {
    expect(sanitizeHiddenHolds('x')).toEqual([]);
    expect(sanitizeHiddenHolds([
      { school: '94', id: 'HE123', code: '  1x   Ma ' },
      { school: '94', id: 'HE123', code: 'dup' },
      { school: '94', id: 'T123', code: 'teacher' },
      { school: 'abc', id: 'HE1', code: 'x' },
      { school: '94', id: 'GE7' },
      null,
    ])).toEqual([
      { school: '94', id: 'HE123', code: '1x Ma' },
      { school: '94', id: 'GE7', code: '' },
    ]);
    const many = Array.from({ length: 100 }, (_, i) => ({ school: '1', id: `HE${i}`, code: '' }));
    expect(sanitizeHiddenHolds(many)).toHaveLength(60);
  });
});

describe('matcher', () => {
  const m = makeHiddenHoldMatcher([
    { school: '999', id: 'HE1', code: 'Kor' },
    { school: '1', id: 'HE2', code: '1a Ma' },
  ], '999');
  test('scoped to the school; all holds must be hidden', () => {
    expect(m.size).toBe(1);
    expect(m.allHidden([{ id: 'HE1' }])).toBe(true);
    expect(m.allHidden([{ id: 'HE1' }, { id: 'HE3' }])).toBe(false);
    expect(m.allHidden([{ id: 'HE2' }])).toBe(false); // other school
    expect(m.allHidden([])).toBe(false);
    expect(m.allCodesHidden(['kor'])).toBe(true);
    expect(m.allCodesHidden(['Kor', '1a Ma'])).toBe(false);
  });
});

describe('DOM', () => {
  const html = weekHtml([
    { date: '2026-12-14', from: '08:10', to: '09:50', holds: [['HE1', 'Kor']] },
    { date: '2026-12-14', from: '10:00', to: '11:40', holds: [['HE1', 'Kor'], ['HE2', '1a Ma']] },
    { date: '2026-12-15', from: '08:10', to: '09:50', holds: [['HE1', 'Kor']], cls: 's2changed' },
    { date: '2026-12-16', from: '08:10', to: '09:50', holds: [['HE2', '1a Ma']] },
  ]);

  test('tags holds before enhancement relabels them', () => {
    const doc = docFrom(html);
    tagBrickHolds(doc);
    const first = doc.querySelector('td[data-date] .s2skemabrik')!;
    first.querySelector('span')!.textContent = 'Kor (relabelled)';
    expect(readTaggedHolds(first)).toEqual([{ id: 'HE1', code: 'Kor' }]);
    expect(collectWeekHolds(doc).map((h) => [h.id, h.lessons])).toEqual([['HE1', 3], ['HE2', 2]]);
  });

  test('hides a lesson only when every hold is hidden; changed lessons stay as ghosts', () => {
    const doc = docFrom(html);
    tagBrickHolds(doc);
    const result = applyHiddenHolds(doc, makeHiddenHoldMatcher([{ school: '999', id: 'HE1', code: 'Kor' }], '999'));
    expect(result.total).toBe(1);
    expect(result.hiddenByDate.get('2026-12-14')).toBe(1);
    const bricks = Array.from(doc.querySelectorAll('td[data-date] .s2skemabrik'));
    expect(bricks.map((b) => b.className.match(/bl-hold-\w+/)?.[0] ?? '')).toEqual(['bl-hold-hidden', '', 'bl-hold-ghost', '']);
  });

  test('peek shows hidden lessons faded, and clearing the list restores everything', () => {
    const doc = docFrom(html);
    tagBrickHolds(doc);
    const matcher = makeHiddenHoldMatcher([{ school: '999', id: 'HE1', code: 'Kor' }], '999');
    expect(applyHiddenHolds(doc, matcher, true).total).toBe(1);
    expect(doc.querySelectorAll('.bl-hold-peek')).toHaveLength(1);
    expect(doc.querySelectorAll('.bl-hold-hidden')).toHaveLength(0);
    applyHiddenHolds(doc, makeHiddenHoldMatcher([], '999'));
    expect(doc.querySelectorAll('.bl-hold-peek, .bl-hold-hidden, .bl-hold-ghost')).toHaveLength(0);
  });
});
