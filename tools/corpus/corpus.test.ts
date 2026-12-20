// Golden corpus: parse every vendored fixture with the extension's parsers,
// map to the canonical model and compare with the golden. Fixtures listed in
// expected-failures.json must differ (with a reason that matches a correction
// in corrections.ts applied to that golden); everything else must match
// exactly, real and synthetic alike. Adversarial fixtures (expectHealth fail)
// are skipped here: their golden is the degraded parse of a deliberately
// broken page, not truth, and contracts.test.ts pins their verdict instead.
// Re-sync the corpus with `bun run vendor <extension>/test-corpus` in
// lectio-corpus (or tools/corpus/sync-test-corpus.sh).
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { canonicalizeEntry, type CorpusEntry } from './canonical';
import { CORRECTIONS } from './corrections';
import { summarizeModelDiff } from './diff-summary';
import expectedFailures from './expected-failures.json';

// LECTIO_CORPUS_DIR runs the same assertions against a candidate corpus (e.g. a
// fixture with new Lectio markup) without touching the vendored copy.
const root = process.env.LECTIO_CORPUS_DIR || join(import.meta.dir, '../../test-corpus');
type Entry = CorpusEntry & { expectHealth?: { result: 'ok' | 'fail'; reason?: string } };
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as { entries: Entry[] };
const xfail = Object.fromEntries(Object.entries(expectedFailures as Record<string, string>).filter(([k]) => !k.startsWith('$')));
const adversarial = (e: Entry) => e.expectHealth?.result === 'fail';

describe('lectio corpus', () => {
  test('manifest is non-empty and every file exists', () => {
    expect(manifest.entries.length).toBeGreaterThan(0);
    for (const e of manifest.entries) {
      expect(existsSync(join(root, e.fixture))).toBe(true);
      expect(existsSync(join(root, e.golden))).toBe(true);
    }
  });

  test('expected failures refer to compared fixtures and carry a correction reason', () => {
    const fixtures = new Map(manifest.entries.map((e) => [e.fixture, e]));
    const reasons = new Set(CORRECTIONS.map((c) => c.reason));
    for (const [key, reason] of Object.entries(xfail)) {
      const entry = fixtures.get(key);
      expect(entry, `${key} is not in the manifest`).toBeDefined();
      expect(adversarial(entry!), `${key} is adversarial; its golden is never compared`).toBe(false);
      expect(typeof reason === 'string' && reason.trim().length > 0, `${key} needs a reason`).toBe(true);
      // A parser gap is recorded once, in corrections.ts, and the golden says it was applied.
      expect(reasons.has(reason), `${key}: reason must equal a corrections.ts reason`).toBe(true);
      const golden = JSON.parse(readFileSync(join(root, entry!.golden), 'utf8'));
      const ids = CORRECTIONS.filter((c) => c.reason === reason).map((c) => c.id);
      expect((golden.corrections as string[]).some((id) => ids.includes(id)), `${key}: golden lacks the correction`).toBe(true);
    }
  });

  test('adversarial fixtures are synthetic and name a failure reason', () => {
    for (const e of manifest.entries.filter(adversarial)) {
      expect(e.kind, e.fixture).toBe('synthetic');
      expect(e.expectHealth?.reason ?? '', e.fixture).toMatch(/^[a-z0-9_]{1,60}$/);
    }
  });

  for (const entry of manifest.entries.filter((e) => !adversarial(e))) {
    const reason = xfail[entry.fixture];
    test(`${entry.fixture}${reason ? ' (expected failure)' : ''}`, async () => {
      const html = readFileSync(join(root, entry.fixture), 'utf8');
      const golden = JSON.parse(readFileSync(join(root, entry.golden), 'utf8'));
      const actual = JSON.parse(JSON.stringify(await canonicalizeEntry(entry, html)));
      if (reason) {
        // Must still differ; if it matches, the bug is fixed — drop the entry.
        expect(actual).not.toEqual(golden.model);
      } else {
        const summary = summarizeModelDiff(golden.model, actual);
        if (summary.length) {
          console.error(
            `\n${entry.page} (${entry.fixture}, Lectio ${entry.lectioVersion}) no longer matches its golden:\n  ` +
              summary.join('\n  ') +
              '\n  If Lectio changed its markup, fix the parser. If the golden is wrong, regenerate it and review the diff.\n',
          );
        }
        expect(actual).toEqual(golden.model);
      }
    });
  }
});
