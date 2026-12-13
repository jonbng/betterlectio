import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Every Lectio-hosted image must go through the session-safe image gate
// (<LectioImg>, <AvatarImage>, or lectioImageSrc). A raw <img> pointing at
// Lectio loads in parallel with the serialized queue and, on a stale
// session, presents the single-use autologin key alongside it.
// Raw <img> is only allowed for sources that can never be Lectio-hosted.
const ALLOWED_RAW_SRC = [
  /^logoUrl$/,
  /^soroeLogoUrl$/,
  /^defaultLogoUrl$/,
  /^safeRuntimeUrl\(/,
  /^item\.coverUrl$/, // announcement covers (BetterLectio storage)
  /^authorAvatar$/, // announcement author (BetterLectio storage)
  /^previewUrl$/, // feedback screenshot (local blob)
  /^gated$/, // LectioImg itself
  /^"\/icon\//,
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (path.endsWith('.tsx') && !path.includes('.test.')) out.push(path);
  }
  return out;
}

describe('Lectio image gate', () => {
  test('no raw <img> renders a possibly Lectio-hosted source', () => {
    const offenders: string[] = [];
    const root = join(import.meta.dir, '..');
    for (const file of [...walk(join(root, 'components')), ...walk(join(root, 'entrypoints'))]) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/<img\b([^>]*?)\/?>/gs)) {
        const src = match[1].match(/\bsrc=(?:\{([^}]*)\}|("[^"]*"))/);
        if (!src) continue;
        const expr = (src[1] ?? src[2]).trim();
        if (!ALLOWED_RAW_SRC.some((re) => re.test(expr))) offenders.push(`${file.slice(root.length + 1)}: src={${expr}}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
