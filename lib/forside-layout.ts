/**
 * Customisable forside — pure layout model (no DOM, no storage).
 *
 * The dashboard has two columns of cards. A saved layout is
 * `{ left, right, hidden }` of card ids, stored in the synced settings blob
 * (`forside.cardLayout`) so it follows the student across devices.
 *
 * Resolution rules:
 * - ids the page does not have right now (no Hold og grupper, an extra
 *   island this school lacks) keep their saved place but are not shown, and
 *   moves skip over them;
 * - a card the saved layout does not know yet (a card we ship later, a new
 *   native island) is slotted in after its default neighbour, so existing
 *   layouts are not scrambled; a card that is first in its default column
 *   (Brug for dig) goes before the card that follows it by default instead;
 * - Aktuel information visibility stays in `forside.showAktuelInfo` (older
 *   versions read it), never in `hidden`.
 */

export type ForsideColumn = 'left' | 'right';

export interface ForsideCardLayout {
  left: string[];
  right: string[];
  hidden: string[];
}

export const AKTUEL_INFO_CARD = 'aktuelInfo';
export const TONIGHT_CARD = 'tonight';
export const BRUG_FOR_DIG_CARD = 'brugForDig';

/** Built-in cards in their default columns/order. */
export const DEFAULT_LEFT: readonly string[] = ['brugForDig', 'tonight', 'aktuelInfo', 'lektier', 'holdGroups'];
export const DEFAULT_RIGHT: readonly string[] = ['opgaver', 'beskeder'];

const MAX_IDS = 60;
const MAX_ID_LENGTH = 160;

/** Stable id for a re-rendered native island. */
export function extraCardId(islandId: string | null | undefined, title: string): string {
  const base = (islandId || '').trim() || `title:${title.trim().toLowerCase().replace(/\s+/g, '-')}`;
  return `extra:${base}`.slice(0, MAX_ID_LENGTH);
}

/** Default layout: built-ins, then extras alternating left/right. */
export function defaultForsideLayout(extraIds: readonly string[] = []): ForsideCardLayout {
  return {
    left: [...DEFAULT_LEFT, ...extraIds.filter((_, i) => i % 2 === 0)],
    right: [...DEFAULT_RIGHT, ...extraIds.filter((_, i) => i % 2 === 1)],
    hidden: [],
  };
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const id of value) {
    if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_IDS) break;
  }
  return out;
}

/** Defensive parse of whatever came from storage/sync. */
export function sanitizeForsideLayout(raw: unknown): ForsideCardLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Record<keyof ForsideCardLayout, unknown>>;
  const left = cleanList(r.left);
  const right = cleanList(r.right).filter((id) => !left.includes(id));
  const hidden = cleanList(r.hidden).filter((id) => id !== AKTUEL_INFO_CARD);
  return { left, right, hidden };
}

/**
 * Full layout over `universe` (= cards on this page ∪ ids already saved):
 * every id placed exactly once, new ids slotted after their default
 * neighbour.
 */
export function resolveForsideLayout(
  saved: ForsideCardLayout | null | undefined,
  available: readonly string[],
): ForsideCardLayout {
  const extras = available.filter((id) => !DEFAULT_LEFT.includes(id) && !DEFAULT_RIGHT.includes(id));
  const defaults = defaultForsideLayout(extras);
  const clean = sanitizeForsideLayout(saved);
  if (!clean || (clean.left.length === 0 && clean.right.length === 0)) {
    return { ...defaults, hidden: clean?.hidden ?? [] };
  }
  const left = [...clean.left];
  const right = [...clean.right];
  const placed = (id: string) => left.includes(id) || right.includes(id);

  const insertNextTo = (neighbour: string, id: string, offset: 0 | 1): boolean => {
    const inLeft = left.indexOf(neighbour);
    if (inLeft >= 0) { left.splice(inLeft + offset, 0, id); return true; }
    const inRight = right.indexOf(neighbour);
    if (inRight >= 0) { right.splice(inRight + offset, 0, id); return true; }
    return false;
  };

  // After the closest placed default predecessor; top of the column if none.
  const slotAfter = (id: string, defaultCol: readonly string[], column: ForsideColumn) => {
    for (let i = defaultCol.indexOf(id) - 1; i >= 0; i--) {
      if (insertNextTo(defaultCol[i], id, 1)) return;
    }
    (column === 'left' ? left : right).unshift(id);
  };

  // A column's first card has no predecessor: it goes right before the
  // closest placed default successor, wherever the student moved that.
  const slotBefore = (id: string, defaultCol: readonly string[], column: ForsideColumn) => {
    for (let i = defaultCol.indexOf(id) + 1; i < defaultCol.length; i++) {
      if (insertNextTo(defaultCol[i], id, 0)) return;
    }
    (column === 'left' ? left : right).unshift(id);
  };

  for (const column of ['left', 'right'] as const) {
    const defaultCol = defaults[column];
    const leading: string[] = [];
    for (const id of defaultCol) {
      if (!available.includes(id) || placed(id)) continue;
      if (defaultCol.indexOf(id) === 0) leading.push(id);
      else slotAfter(id, defaultCol, column);
    }
    // Placed last so its successor (itself possibly new) has landed first.
    for (const id of leading) slotBefore(id, defaultCol, column);
  }
  return { left, right, hidden: clean.hidden };
}

/** What to render: available, not hidden, in resolved order. */
export function visibleColumns(
  layout: ForsideCardLayout,
  available: readonly string[],
  extraHidden: readonly string[] = [],
): { left: string[]; right: string[] } {
  const show = (id: string) => available.includes(id) && !layout.hidden.includes(id) && !extraHidden.includes(id);
  return { left: layout.left.filter(show), right: layout.right.filter(show) };
}

export type MoveDirection = 'up' | 'down' | 'left' | 'right';

function columnOf(layout: ForsideCardLayout, id: string): ForsideColumn | null {
  if (layout.left.includes(id)) return 'left';
  if (layout.right.includes(id)) return 'right';
  return null;
}

/** Can `id` move in `direction` (among cards present on this page)? */
export function canMove(layout: ForsideCardLayout, id: string, direction: MoveDirection, available: readonly string[]): boolean {
  const column = columnOf(layout, id);
  if (!column) return false;
  if (direction === 'left') return column === 'right';
  if (direction === 'right') return column === 'left';
  const list = layout[column].filter((c) => available.includes(c));
  const index = list.indexOf(id);
  return direction === 'up' ? index > 0 : index >= 0 && index < list.length - 1;
}

/**
 * Move a card one step among the cards present on this page (unavailable
 * ones keep their place), or to the other column at the same visual row.
 */
export function moveCard(
  layout: ForsideCardLayout,
  id: string,
  direction: MoveDirection,
  available: readonly string[],
): ForsideCardLayout {
  if (!canMove(layout, id, direction, available)) return layout;
  const column = columnOf(layout, id)!;
  const next: ForsideCardLayout = { left: [...layout.left], right: [...layout.right], hidden: [...layout.hidden] };
  const source = next[column];
  const visible = source.filter((c) => available.includes(c));
  const visibleIndex = visible.indexOf(id);
  source.splice(source.indexOf(id), 1);

  if (direction === 'up' || direction === 'down') {
    const neighbour = visible[direction === 'up' ? visibleIndex - 1 : visibleIndex + 1];
    const at = source.indexOf(neighbour);
    source.splice(direction === 'up' ? at : at + 1, 0, id);
    return next;
  }
  const target = next[direction === 'left' ? 'left' : 'right'];
  const targetVisible = target.filter((c) => available.includes(c));
  if (visibleIndex < targetVisible.length) target.splice(target.indexOf(targetVisible[visibleIndex]), 0, id);
  else target.push(id);
  return next;
}

export function setCardHidden(layout: ForsideCardLayout, id: string, hidden: boolean): ForsideCardLayout {
  if (id === AKTUEL_INFO_CARD) return layout;
  const rest = layout.hidden.filter((h) => h !== id);
  return { ...layout, hidden: hidden ? [...rest, id] : rest };
}

/** 1-based position among visible-in-editor cards of its column. */
export function cardPosition(layout: ForsideCardLayout, id: string, available: readonly string[]): { column: ForsideColumn; position: number; total: number } | null {
  const column = columnOf(layout, id);
  if (!column) return null;
  const list = layout[column].filter((c) => available.includes(c));
  return { column, position: list.indexOf(id) + 1, total: list.length };
}
