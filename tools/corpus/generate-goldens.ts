// Regenerates goldens/<page>/<name>.json for every fixture listed in a corpus
// manifest, using the extension's parsers. Run from the corpus repo:
//   bun run <extension>/tools/corpus/generate-goldens.ts <corpusDir>
// Goldens are reviewed by hand before they are committed; a golden change is
// a reviewed diff, never an automatic refresh.
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { canonicalizeEntry, type CorpusEntry } from './canonical';
import { applyCorrections } from './corrections';

const corpusDir = process.argv[2];
if (!corpusDir) {
  console.error('usage: generate-goldens <corpusDir>');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(corpusDir, 'manifest.json'), 'utf8')) as { entries: CorpusEntry[] };
for (const entry of manifest.entries) {
  const html = readFileSync(join(corpusDir, entry.fixture), 'utf8');
  const { model, applied } = applyCorrections(entry, await canonicalizeEntry(entry, html), html);
  const out = join(corpusDir, entry.golden);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ page: entry.page, fixture: entry.fixture, lectioVersion: entry.lectioVersion, corrections: applied, model }, null, 2)}\n`);
  console.log(`golden ${entry.golden}${applied.length ? ` (corrected: ${applied.join(', ')})` : ''}`);
}
