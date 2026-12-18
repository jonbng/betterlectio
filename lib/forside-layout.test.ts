import { describe, expect, test } from 'bun:test';
import {
  canMove,
  cardPosition,
  defaultForsideLayout,
  extraCardId,
  moveCard,
  resolveForsideLayout,
  sanitizeForsideLayout,
  setCardHidden,
  visibleColumns,
} from './forside-layout';

const ALL = ['brugForDig', 'tonight', 'aktuelInfo', 'lektier', 'holdGroups', 'opgaver', 'beskeder'];

describe('defaults', () => {
  test('built-ins plus alternating extras', () => {
    const layout = defaultForsideLayout(['extra:a', 'extra:b', 'extra:c']);
    expect(layout.left).toEqual(['brugForDig', 'tonight', 'aktuelInfo', 'lektier', 'holdGroups', 'extra:a', 'extra:c']);
    expect(layout.right).toEqual(['opgaver', 'beskeder', 'extra:b']);
  });

  test('no saved layout resolves to defaults', () => {
    expect(resolveForsideLayout(null, ALL)).toEqual(defaultForsideLayout());
  });

  test('extra ids are stable', () => {
    expect(extraCardId('s_m_Content_Content_RegistreringerIsland_pa', 'Registreringer')).toBe('extra:s_m_Content_Content_RegistreringerIsland_pa');
    expect(extraCardId('', 'Mine Bøger')).toBe('extra:title:mine-bøger');
  });
});

describe('sanitize', () => {
  test('drops junk, duplicates and aktuelInfo from hidden', () => {
    expect(sanitizeForsideLayout({ left: ['a', 'a', 3, ''], right: ['a', 'b'], hidden: ['aktuelInfo', 'b'] }))
      .toEqual({ left: ['a'], right: ['b'], hidden: ['b'] });
    expect(sanitizeForsideLayout('nope')).toBeNull();
    expect(sanitizeForsideLayout(null)).toBeNull();
  });
});

describe('resolve', () => {
  test('new cards slot in after their default neighbour', () => {
    // A layout saved before Hold og grupper and an extra existed.
    const saved = { left: ['lektier', 'aktuelInfo'], right: ['beskeder', 'opgaver'], hidden: [] };
    const resolved = resolveForsideLayout(saved, [...ALL, 'extra:x']);
    expect(resolved.left).toEqual(['brugForDig', 'tonight', 'lektier', 'holdGroups', 'extra:x', 'aktuelInfo']);
    expect(resolved.right).toEqual(['beskeder', 'opgaver']);
  });

  test('a new card follows its neighbour even across columns', () => {
    const saved = { left: ['aktuelInfo', 'opgaver'], right: ['beskeder'], hidden: [] };
    const resolved = resolveForsideLayout(saved, ['aktuelInfo', 'lektier', 'opgaver', 'beskeder', 'holdGroups']);
    // lektier's default predecessor is aktuelInfo (left); holdGroups follows lektier.
    expect(resolved.left).toEqual(['aktuelInfo', 'lektier', 'holdGroups', 'opgaver']);
  });

  test('cards missing on this page keep their saved place', () => {
    const saved = { left: ['holdGroups', 'lektier'], right: ['opgaver', 'beskeder'], hidden: [] };
    const resolved = resolveForsideLayout(saved, ['lektier', 'opgaver', 'beskeder']);
    expect(resolved.left).toEqual(['holdGroups', 'lektier']);
    expect(visibleColumns(resolved, ['lektier', 'opgaver', 'beskeder']).left).toEqual(['lektier']);
  });

  test('hidden cards and the aktuelInfo setting are filtered from view', () => {
    const resolved = resolveForsideLayout({ left: ['aktuelInfo', 'lektier'], right: ['opgaver', 'beskeder'], hidden: ['beskeder'] }, ALL);
    const view = visibleColumns(resolved, ALL, ['aktuelInfo']);
    expect(view.left).toEqual(['brugForDig', 'tonight', 'lektier', 'holdGroups']);
    expect(view.right).toEqual(['opgaver']);
  });
});

describe('Brug for dig migration', () => {
  test('default layouts put it at the top of the left column', () => {
    expect(defaultForsideLayout().left[0]).toBe('brugForDig');
    expect(resolveForsideLayout(null, ALL).left[0]).toBe('brugForDig');
    // An empty saved layout (only hidden ids) is treated as the defaults.
    expect(resolveForsideLayout({ left: [], right: [], hidden: ['beskeder'] }, ALL))
      .toEqual({ ...defaultForsideLayout(), hidden: ['beskeder'] });
  });

  test('a saved layout gets it right before I aften', () => {
    const saved = { left: ['tonight', 'aktuelInfo', 'lektier', 'holdGroups'], right: ['opgaver', 'beskeder'], hidden: [] };
    const resolved = resolveForsideLayout(saved, ALL);
    expect(resolved.left).toEqual(['brugForDig', 'tonight', 'aktuelInfo', 'lektier', 'holdGroups']);
    expect(resolved.right).toEqual(['opgaver', 'beskeder']);
  });

  test('it follows I aften when the student moved that card', () => {
    const saved = { left: ['lektier', 'aktuelInfo'], right: ['opgaver', 'tonight', 'beskeder'], hidden: [] };
    const resolved = resolveForsideLayout(saved, ALL);
    expect(resolved.right).toEqual(['opgaver', 'brugForDig', 'tonight', 'beskeder']);
    expect(resolved.left).toEqual(['lektier', 'holdGroups', 'aktuelInfo']);
  });

  test('a hidden I aften still anchors it, and it is not hidden itself', () => {
    const saved = { left: ['aktuelInfo', 'tonight', 'lektier'], right: ['opgaver', 'beskeder'], hidden: ['tonight'] };
    const resolved = resolveForsideLayout(saved, ALL);
    expect(resolved.left).toEqual(['aktuelInfo', 'brugForDig', 'tonight', 'lektier', 'holdGroups']);
    expect(visibleColumns(resolved, ALL).left).toEqual(['aktuelInfo', 'brugForDig', 'lektier', 'holdGroups']);
  });

  test('a layout saved after it shipped keeps the student\'s choice', () => {
    const saved = { left: ['tonight', 'lektier'], right: ['opgaver', 'beskeder', 'brugForDig'], hidden: ['brugForDig'] };
    const resolved = resolveForsideLayout(saved, ALL);
    expect(resolved.right).toEqual(['opgaver', 'beskeder', 'brugForDig']);
    expect(resolved.hidden).toEqual(['brugForDig']);
    expect(visibleColumns(resolved, ALL).right).toEqual(['opgaver', 'beskeder']);
  });

  test('re-resolving is stable', () => {
    const saved = { left: ['lektier', 'aktuelInfo'], right: ['opgaver', 'tonight', 'beskeder'], hidden: [] };
    const once = resolveForsideLayout(saved, ALL);
    expect(resolveForsideLayout(once, ALL)).toEqual(once);
  });

  test('it can be moved and hidden like any card', () => {
    const base = resolveForsideLayout(null, ALL);
    const down = moveCard(base, 'brugForDig', 'down', ALL);
    expect(down.left.slice(0, 2)).toEqual(['tonight', 'brugForDig']);
    const right = moveCard(base, 'brugForDig', 'right', ALL);
    expect(right.right[0]).toBe('brugForDig');
    expect(setCardHidden(base, 'brugForDig', true).hidden).toEqual(['brugForDig']);
  });
});

describe('moves', () => {
  const base = defaultForsideLayout();

  test('up/down within a column', () => {
    const moved = moveCard(base, 'lektier', 'up', ALL);
    expect(moved.left).toEqual(['brugForDig', 'tonight', 'lektier', 'aktuelInfo', 'holdGroups']);
    expect(moveCard(moved, 'lektier', 'down', ALL).left).toEqual(base.left);
    expect(base.left).toEqual(['brugForDig', 'tonight', 'aktuelInfo', 'lektier', 'holdGroups']); // immutable
  });

  test('edges are no-ops and reported by canMove', () => {
    expect(canMove(base, 'brugForDig', 'up', ALL)).toBe(false);
    expect(canMove(base, 'tonight', 'up', ALL)).toBe(true);
    expect(canMove(base, 'holdGroups', 'down', ALL)).toBe(false);
    expect(canMove(base, 'opgaver', 'right', ALL)).toBe(false);
    expect(canMove(base, 'lektier', 'left', ALL)).toBe(false);
    expect(moveCard(base, 'brugForDig', 'up', ALL)).toBe(base);
    expect(moveCard(base, 'nope', 'down', ALL)).toBe(base);
  });

  test('moves skip cards that are not on this page', () => {
    const available = ['aktuelInfo', 'lektier', 'opgaver', 'beskeder']; // no holdGroups
    const layout = { left: ['lektier', 'holdGroups', 'aktuelInfo'], right: ['opgaver', 'beskeder'], hidden: [] };
    const moved = moveCard(layout, 'aktuelInfo', 'up', available);
    expect(moved.left).toEqual(['aktuelInfo', 'lektier', 'holdGroups']);
    expect(canMove(layout, 'lektier', 'up', available)).toBe(false);
  });

  test('moving to the other column keeps the visual row', () => {
    const moved = moveCard(base, 'aktuelInfo', 'right', ALL);
    expect(moved.left).toEqual(['brugForDig', 'tonight', 'lektier', 'holdGroups']);
    expect(moved.right).toEqual(['opgaver', 'beskeder', 'aktuelInfo']);
    const last = moveCard(base, 'holdGroups', 'right', ALL);
    expect(last.right).toEqual(['opgaver', 'beskeder', 'holdGroups']);
  });

  test('position for announcements', () => {
    expect(cardPosition(base, 'lektier', ALL)).toEqual({ column: 'left', position: 4, total: 5 });
  });
});

describe('hide', () => {
  test('toggle hidden; aktuelInfo is controlled by its own setting', () => {
    const base = defaultForsideLayout();
    const hidden = setCardHidden(base, 'beskeder', true);
    expect(hidden.hidden).toEqual(['beskeder']);
    expect(setCardHidden(hidden, 'beskeder', false).hidden).toEqual([]);
    expect(setCardHidden(base, 'aktuelInfo', true)).toBe(base);
  });
});
