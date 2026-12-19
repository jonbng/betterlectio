// Type-error ratchet (tools/tsc-baseline.mjs): parsing and comparison only;
// CI runs the real tsc.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-expect-error plain .mjs tool without type declarations
import { compareWithBaseline, formatBaseline, parseTscOutput } from './tsc-baseline.mjs';

describe('parseTscOutput', () => {
  test('counts errors per file, global errors separately, and skips continuation lines', () => {
    const out = [
      "components/ui/card.tsx(3,7): error TS2322: Type 'x' is not assignable to type 'y'.",
      "  Type 'string' is not assignable to type 'number'.",
      'components/ui/card.tsx(9,1): error TS2554: Expected 1 arguments, but got 0.',
      'lib\\win.ts(1,1): error TS2304: Cannot find name \'foo\'.',
      "error TS5083: Cannot read file 'tsconfig.json'.",
      'Found 4 errors in 2 files.',
    ].join('\n');
    expect(parseTscOutput(out)).toEqual({
      files: { 'components/ui/card.tsx': 2, 'lib/win.ts': 1, '<global>': 1 },
      ignored: 0,
    });
  });

  test('environment-only bun type errors are ignored, lookalikes are not', () => {
    const out = [
      "lib/a.test.ts(1,38): error TS2307: Cannot find module 'bun:test' or its corresponding type declarations.",
      "lib/a.test.ts(5,30): error TS2339: Property 'dir' does not exist on type 'ImportMeta'.",
      "lib/a.ts(1,20): error TS2307: Cannot find module './missing' or its corresponding type declarations.",
    ].join('\n');
    expect(parseTscOutput(out)).toEqual({ files: { 'lib/a.ts': 1 }, ignored: 2 });
  });
});

describe('compareWithBaseline', () => {
  test('a rise or a new file regresses; a drop or a fixed file improves', () => {
    const result = compareWithBaseline(
      { 'a.tsx': 2, 'b.tsx': 3, 'c.tsx': 1 },
      { 'a.tsx': 3, 'b.tsx': 1, 'd.ts': 1 },
    );
    expect(result.regressions).toEqual([
      { file: 'a.tsx', before: 2, after: 3 },
      { file: 'd.ts', before: 0, after: 1 },
    ]);
    expect(result.improvements).toEqual([
      { file: 'b.tsx', before: 3, after: 1 },
      { file: 'c.tsx', before: 1, after: 0 },
    ]);
  });

  test('equal counts pass', () => {
    expect(compareWithBaseline({ 'a.tsx': 2 }, { 'a.tsx': 2 })).toEqual({ regressions: [], improvements: [] });
  });
});

test('the committed baseline is in the generated format', () => {
  const committed = readFileSync(join(import.meta.dir, 'tsc-baseline.json'), 'utf8');
  expect(formatBaseline(JSON.parse(committed).files)).toBe(committed);
});
