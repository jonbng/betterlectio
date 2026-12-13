/**
 * Hide holds on the own schedule ("Skjul hold").
 *
 * The student picks holds (Lectio context-card ids `HE…`/`GE…`) to hide. A
 * lesson brick disappears only when **every** hold on it is hidden, so a
 * shared lesson (e.g. "Alle 1.g" + "1x Ma") stays. Cancelled or changed
 * lessons of hidden holds stay visible as a faint ghost so a real change is
 * never missed.
 *
 * Storage: `schedule.hiddenHolds` in the synced settings blob (follows the
 * student across devices), each entry scoped by school.
 */

import { getSettings, updateSetting } from '@/lib/settings-storage';

export {
  HIDDEN_HOLDS_EVENT,
  MAX_HIDDEN_HOLDS,
  makeHiddenHoldMatcher,
  sanitizeHiddenHolds,
  type HiddenHold,
  type HiddenHoldMatcher,
} from '@/lib/hidden-holds-model';
import {
  HIDDEN_HOLDS_EVENT,
  HOLD_ID,
  makeHiddenHoldMatcher,
  sanitizeHiddenHolds,
  type HiddenHold,
  type HiddenHoldMatcher,
} from '@/lib/hidden-holds-model';

export function getHiddenHolds(): HiddenHold[] {
  return sanitizeHiddenHolds(getSettings().schedule?.hiddenHolds);
}

export function getHiddenHoldMatcher(school: string): HiddenHoldMatcher {
  return makeHiddenHoldMatcher(getHiddenHolds(), school);
}

/** Add or remove one hold. Saves through settings (synced) and notifies. */
export function setHoldHidden(school: string, hold: { id: string; code: string }, hidden: boolean): void {
  const current = getHiddenHolds().filter((h) => !(h.school === school && h.id === hold.id));
  const next = hidden ? [...current, { school, id: hold.id, code: hold.code }] : current;
  updateSetting('schedule', 'hiddenHolds', sanitizeHiddenHolds(next));
  window.dispatchEvent(new CustomEvent(HIDDEN_HOLDS_EVENT));
}

// ── DOM ─────────────────────────────────────────────────────────────────

export interface BrickHold {
  id: string;
  code: string;
}

function cardId(el: Element): string {
  return el.getAttribute('data-lectiocontextcard') ?? el.getAttribute('data-lectioContextCard') ?? '';
}

/**
 * Hold/group context cards on one brick. Matched by attribute value (not a
 * CSS attribute selector): browsers lowercase `data-lectioContextCard`,
 * linkedom (tests) keeps Lectio's casing.
 */
export function brickHolds(brick: Element): BrickHold[] {
  const out: BrickHold[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(brick.querySelectorAll('*'))) {
    const id = cardId(node);
    if (!HOLD_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const code = (node.getAttribute('title') || node.textContent || '').replace(/\s+/g, ' ').trim();
    out.push({ id, code });
  }
  return out;
}

/** Lesson bricks of the week grid (never deadline bricks or our overlays). */
export function lessonBricks(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('td[data-date] .s2skemabrik.s2bgbox')).filter(
    (b) => !b.classList.contains('il-deadline-brick'),
  );
}

/**
 * Tag each lesson brick with its holds before brick enhancement relabels the
 * hold spans with display names. Idempotent.
 */
export function tagBrickHolds(root: ParentNode): void {
  for (const brick of lessonBricks(root)) {
    if (brick.hasAttribute('data-bl-holds')) continue;
    const holds = brickHolds(brick);
    brick.setAttribute('data-bl-holds', holds.map((h) => `${h.id}|${h.code.replace(/[|;]/g, ' ')}`).join(';'));
  }
}

export function readTaggedHolds(brick: Element): BrickHold[] {
  const raw = brick.getAttribute('data-bl-holds');
  if (raw === null) return brickHolds(brick);
  if (!raw) return [];
  return raw.split(';').map((part) => {
    const [id, code = ''] = part.split('|');
    return { id, code };
  }).filter((h) => HOLD_ID.test(h.id));
}

export interface WeekHold extends BrickHold {
  /** Lessons in this week carrying the hold. */
  lessons: number;
}

/** Distinct holds on this week's lesson bricks, most frequent first. */
export function collectWeekHolds(root: ParentNode): WeekHold[] {
  const byId = new Map<string, WeekHold>();
  for (const brick of lessonBricks(root)) {
    for (const hold of readTaggedHolds(brick)) {
      const entry = byId.get(hold.id);
      if (entry) entry.lessons++;
      else byId.set(hold.id, { ...hold, lessons: 1 });
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.lessons - a.lessons || a.code.localeCompare(b.code, 'da'));
}

export interface HideResult {
  /** Hidden lesson count per YYYY-MM-DD. */
  hiddenByDate: Map<string, number>;
  total: number;
}

/**
 * Apply hiding to the grid. `peek` shows hidden bricks again (faded) without
 * changing the setting. Returns what was hidden so headers can show "N skjulte".
 */
export function applyHiddenHolds(root: ParentNode, matcher: HiddenHoldMatcher, peek = false): HideResult {
  const hiddenByDate = new Map<string, number>();
  let total = 0;
  for (const brick of lessonBricks(root)) {
    brick.classList.remove('bl-hold-hidden', 'bl-hold-ghost', 'bl-hold-peek');
    if (matcher.size === 0) continue;
    if (brick.style.display === 'none') continue; // absorbed by a merged replacement
    if (!matcher.allHidden(readTaggedHolds(brick))) continue;
    const changed = brick.classList.contains('s2cancelled') || brick.classList.contains('s2changed');
    if (changed) {
      brick.classList.add('bl-hold-ghost');
      continue;
    }
    brick.classList.add(peek ? 'bl-hold-peek' : 'bl-hold-hidden');
    const date = brick.closest('td[data-date]')?.getAttribute('data-date') ?? '';
    hiddenByDate.set(date, (hiddenByDate.get(date) ?? 0) + 1);
    total++;
  }
  return { hiddenByDate, total };
}
