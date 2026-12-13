/**
 * Pure model for hidden holds (`schedule.hiddenHolds`). No imports, so the
 * settings schema can use `sanitizeHiddenHolds` without an import cycle.
 */

export interface HiddenHold {
  /** Lectio school id. */
  school: string;
  /** Context-card id, e.g. "HE24266285525". */
  id: string;
  /** Hold code as Lectio shows it ("1x Ma"); also used to match snapshot rows. */
  code: string;
}

export const HIDDEN_HOLDS_EVENT = 'betterlectio:hiddenHoldsChanged';
export const MAX_HIDDEN_HOLDS = 60;
export const HOLD_ID = /^(HE|GE)\d{1,20}$/;

/** Coerce anything (a synced value from any client version) to a valid list. */
export function sanitizeHiddenHolds(value: unknown): HiddenHold[] {
  if (!Array.isArray(value)) return [];
  const out: HiddenHold[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const { school, id, code } = raw as Record<string, unknown>;
    if (typeof school !== 'string' || !/^\d{1,6}$/.test(school)) continue;
    if (typeof id !== 'string' || !HOLD_ID.test(id)) continue;
    const cleanCode = typeof code === 'string' ? code.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const key = `${school}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ school, id, code: cleanCode });
    if (out.length >= MAX_HIDDEN_HOLDS) break;
  }
  return out;
}

export interface HiddenHoldMatcher {
  size: number;
  hasId(id: string): boolean;
  /** True when every hold is hidden (an empty list is never hidden). */
  allHidden(holds: Array<{ id?: string; code?: string }>): boolean;
  /** Same, for hold codes only (snapshot / recorded day rows). */
  allCodesHidden(codes: string[]): boolean;
}

function normCode(code: string): string {
  return code.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function makeHiddenHoldMatcher(list: HiddenHold[], school: string): HiddenHoldMatcher {
  const mine = list.filter((h) => h.school === school);
  const ids = new Set(mine.map((h) => h.id));
  const codes = new Set(mine.map((h) => normCode(h.code)).filter(Boolean));
  const holdHidden = (h: { id?: string; code?: string }) =>
    (!!h.id && ids.has(h.id)) || (!!h.code && codes.has(normCode(h.code)));
  return {
    size: mine.length,
    hasId: (id) => ids.has(id),
    allHidden: (holds) => holds.length > 0 && holds.every(holdHidden),
    allCodesHidden: (list) => list.length > 0 && list.every((c) => codes.has(normCode(c))),
  };
}

