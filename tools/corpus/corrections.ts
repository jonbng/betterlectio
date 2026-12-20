// Known-wrong extension output that must NOT become golden truth.
//
// Goldens are generated from the extension's parsers, so an extension bug
// would silently become "expected". Each correction below rewrites the
// golden to the agreed canonical truth; the extension corpus test lists the
// affected fixtures as expected failures with the same reason
// (tools/corpus/expected-failures.json). Keep this list short and reviewed.
//
// This covers real parser gaps on real and synthetic (expectHealth ok)
// fixtures alike. corpus.test.ts checks that every expected failure's reason
// is a reason below and that its golden lists the correction, and an expected
// failure that starts matching its golden fails the test. Adversarial
// fixtures (expectHealth fail) never need a correction: their golden is
// not compared (contracts.test.ts pins their failure reason instead).
import type { CorpusEntry } from './canonical';

export interface Correction {
  id: string;
  pages: string[];
  reason: string;
  apply: (model: any, html: string) => any;
}

/**
 * Empty today. The last correction ("multi-day-bricks": one clipped entry per
 * day column for bricks like "17/12-2026 07:00 til 19/12-2026 18:00") was
 * retired when the week parser started emitting exactly that
 * (lib/schedule-week-parse.ts + lib/brick-time.ts). Add an entry here only
 * together with an expected-failures.json entry carrying the same reason.
 */
export const CORRECTIONS: Correction[] = [];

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
