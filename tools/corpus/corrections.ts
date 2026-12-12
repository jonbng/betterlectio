// Known-wrong extension output that must NOT become golden truth.
//
// Goldens are generated from the extension's parsers, so an extension bug
// would silently become "expected". Each correction below rewrites the
// golden to the agreed canonical truth; the extension corpus test lists the
// affected fixtures as expected failures with the same reason
// (tools/corpus/expected-failures.json). Keep this list short and reviewed.
import { parseHTML } from 'linkedom';
import { parseLessonTooltip, resolveLessonKey } from '../../lib/schedule-week-parse';
import type { CorpusEntry } from './canonical';

export interface Correction {
  id: string;
  pages: string[];
  reason: string;
  apply: (model: any, html: string) => any;
}

const MULTI_DAY = /(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{1,2}:\d{2})\s+(?:til|-)\s+(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{1,2}:\d{2})/;
const pad = (n: number | string) => String(n).padStart(2, '0');
const clock = (t: string) => `${pad(t.split(':')[0])}:${t.split(':')[1]}`;

/**
 * Canonical truth for multi-day bricks ("17/12-2026 07:00 til 19/12-2026
 * 18:00"): Lectio renders the brick in every day column it covers, and each
 * column is one entry, clipped to that day — first day start→23:59, middle
 * days all-day, last day 00:00→end (same rule as iOS fix/multiday-brick-times).
 * The extension's week parser drops these bricks (its time regex needs
 * "HH:mm til HH:mm") and keeps one entry per lesson key.
 */
function multiDayBricks(model: any, html: string): any {
  const { document } = parseHTML(html);
  const extra: any[] = [];
  for (const day of Array.from(document.querySelectorAll('table.s2skema td[data-date]')) as Element[]) {
    const date = day.getAttribute('data-date')!;
    for (const brick of Array.from(day.querySelectorAll('a.s2skemabrik.s2brik')) as Element[]) {
      const tooltip = brick.getAttribute('data-tooltip') ?? '';
      const m = MULTI_DAY.exec(tooltip);
      if (!m) continue;
      const startDate = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
      const endDate = `${m[7]}-${pad(m[6])}-${pad(m[5])}`;
      const start = date === startDate ? clock(m[4]) : date > startDate ? '00:00' : null;
      const end = date === endDate ? clock(m[8]) : date < endDate ? '23:59' : null;
      const allDay = date > startDate && date < endDate;
      const parsed = parseLessonTooltip(tooltip);
      const key = resolveLessonKey(brick.getAttribute('data-brikid'), brick.getAttribute('href'));
      if (!key) continue;
      const status = brick.classList.contains('s2cancelled') ? 'cancelled' : brick.classList.contains('s2changed') ? 'changed' : 'normal';
      extra.push({
        key,
        date,
        start: allDay ? null : start,
        end: allDay ? null : end,
        allDay,
        title: parsed.title,
        teacher: parsed.teacher,
        room: parsed.room,
        status,
        note: parsed.notes,
        homework: parsed.homework,
      });
    }
  }
  if (!extra.length) return model;
  const lessons = [...model.lessons, ...extra].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? ''),
  );
  return { ...model, lessons };
}

export const CORRECTIONS: Correction[] = [
  {
    id: 'multi-day-bricks',
    pages: ['schedule-week'],
    reason: 'extension drops multi-day bricks (time regex needs "HH:mm til HH:mm") and dedupes per lesson key',
    apply: multiDayBricks,
  },
];

/** Returns the corrected model and the ids of corrections that changed it. */
export function applyCorrections(entry: CorpusEntry, model: unknown, html: string): { model: unknown; applied: string[] } {
  let out = model;
  const applied: string[] = [];
  for (const c of CORRECTIONS) {
    if (!c.pages.includes(entry.page)) continue;
    const next = c.apply(structuredClone(out), html);
    if (JSON.stringify(next) !== JSON.stringify(out)) applied.push(c.id);
    out = next;
  }
  return { model: out, applied };
}
