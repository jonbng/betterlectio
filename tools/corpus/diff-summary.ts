// Short, human-readable summary of how a parser's canonical output differs
// from its golden, printed above bun's full diff when a corpus test fails.
// The full diff of a 400-line model is hard to read; "holds: 12 items → 0"
// says at a glance that Lectio's markup moved away from the parser.

type Json = unknown;

function kind(v: Json): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? '' : 's'}`;
  if (typeof v === 'object') return 'object';
  return JSON.stringify(v).slice(0, 60);
}

export function summarizeModelDiff(expected: Json, actual: Json, max = 8): string[] {
  const out: string[] = [];
  let total = 0;
  const add = (line: string) => {
    total++;
    if (out.length < max) out.push(line);
  };
  const walk = (e: Json, a: Json, path: string) => {
    if (JSON.stringify(e) === JSON.stringify(a)) return;
    const label = path || '(root)';
    if (Array.isArray(e) && Array.isArray(a)) {
      if (e.length !== a.length) {
        add(`${label}: ${kind(e)} → ${kind(a)}`);
        return;
      }
      e.forEach((item, i) => walk(item, a[i], `${path}[${i}]`));
      return;
    }
    if (e && a && typeof e === 'object' && typeof a === 'object' && !Array.isArray(e) && !Array.isArray(a)) {
      const keys = new Set([...Object.keys(e as object), ...Object.keys(a as object)]);
      for (const k of keys) {
        walk((e as Record<string, Json>)[k], (a as Record<string, Json>)[k], path ? `${path}.${k}` : k);
      }
      return;
    }
    add(`${label}: ${e === undefined ? 'missing' : kind(e)} → ${a === undefined ? 'missing' : kind(a)}`);
  };
  walk(expected, actual, '');
  if (total > out.length) out.push(`… and ${total - out.length} more difference${total - out.length === 1 ? '' : 's'}`);
  return out;
}
