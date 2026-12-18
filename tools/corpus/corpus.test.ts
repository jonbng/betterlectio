// Golden corpus: parse every vendored fixture with the extension's parsers,
// map to the canonical model and compare with the golden. Fixtures listed in
// expected-failures.json must differ (with a reason); everything else must
// match exactly. Re-sync the corpus with tools/corpus/sync-test-corpus.sh.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { canonicalizeEntry, type CorpusEntry } from './canonical';
import { summarizeModelDiff } from './diff-summary';
import expectedFailures from './expected-failures.json';

// LECTIO_CORPUS_DIR runs the same assertions against a candidate corpus (e.g. a
// fixture with new Lectio markup) without touching the vendored copy.
const root = process.env.LECTIO_CORPUS_DIR || join(import.meta.dir, '../../test-corpus');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as { entries: CorpusEntry[] };
const xfail = expectedFailures as Record<string, string>;

describe('lectio corpus', () => {
  test('manifest is non-empty and every file exists', () => {
    expect(manifest.entries.length).toBeGreaterThan(0);
    for (const e of manifest.entries) {
      expect(existsSync(join(root, e.fixture))).toBe(true);
      expect(existsSync(join(root, e.golden))).toBe(true);
    }
  });

  test('expected failures refer to real fixtures', () => {
    const fixtures = new Set(manifest.entries.map((e) => e.fixture));
    for (const key of Object.keys(xfail).filter((k) => !k.startsWith('$'))) expect(fixtures.has(key)).toBe(true);
  });

  for (const entry of manifest.entries) {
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
