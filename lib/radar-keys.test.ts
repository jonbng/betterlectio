// The kill-switch key registry must list every key the code checks, so the
// admin key picker (which vendors lib/radar-keys.json) never drifts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACT_PAGES, RADAR_KEYS, radarKeySet, radarKeysJson } from './radar-keys';
import { ALL_PAGES_KEY, LAYOUT_KEY, REMOTE_CAPABILITIES, isContractKey, parseRemoteConfig } from './remote-config';
import { COMPARE_REMOTE_KEY } from './schedule-compare';
import { offlineKillKey, type OfflinePage } from './offline-copy/policy';
import { PARSED_PAGES } from './parser-telemetry';

const ROOT = join(import.meta.dir, '..');
const CONTENT = readFileSync(join(ROOT, 'entrypoints', 'content.tsx'), 'utf8');

const CALLS = ['isRemoteNative', 'isRemoteFeatureOff', 'getRemoteOverride', 'safeInject', 'safeStep'] as const;
/** Non-literal first arguments we know about (each resolves to registry keys, checked below). */
const DYNAMIC_ARGS = new Set(['key', 'page', 'beskederKey', 'LAYOUT_KEY', 'offlineKillKey(page)']);

/** The full argument text of every `name(` call (balanced parentheses, strings skipped). */
function callArgs(source: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`(?<![\\w.])${name}\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = m.index + m[0].length;
    let quote: string | null = null;
    for (; i < source.length && depth > 0; i++) {
      const c = source[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    out.push(source.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

function firstArg(args: string): string {
  const literal = /^\s*(["'])([^"']*)\1/.exec(args);
  if (literal) return `"${literal[2]}"`;
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) return args.slice(0, i).trim();
  }
  return args.trim();
}

/** Literal keys used by content.tsx, plus the safeStep remoteKeys arrays. */
function scanContent(): { literals: Map<string, string>; dynamic: Set<string> } {
  const literals = new Map<string, string>();
  const dynamic = new Set<string>();
  for (const name of CALLS) {
    for (const args of callArgs(CONTENT, name)) {
      const first = firstArg(args);
      if (first.startsWith('"')) literals.set(first.slice(1, -1), name);
      else if (!/^\w+\s*:/.test(first)) dynamic.add(first); // skip the declarations (`page: string`)
      if (name === 'safeStep') {
        const remote = /,\s*\[([^\]]*)\]\s*$/.exec(args);
        if (remote) for (const k of remote[1].matchAll(/["']([^"']+)["']/g)) literals.set(k[1], 'safeStep remoteKeys');
      }
    }
  }
  return { literals, dynamic };
}

describe('radar key registry', () => {
  test('content.tsx uses only registered keys', () => {
    const { literals } = scanContent();
    expect(literals.size).toBeGreaterThan(40); // the scanner actually found the calls
    const known = radarKeySet();
    const missing = [...literals.keys()].filter((k) => !known.has(k));
    expect(missing).toEqual([]);
  });

  test('non-literal keys are the known dynamic ones', () => {
    const { dynamic } = scanContent();
    expect([...dynamic].filter((d) => !DYNAMIC_ARGS.has(d))).toEqual([]);
  });

  test('dynamic keys resolve to registered keys', () => {
    const known = radarKeySet();
    for (const page of ['lektier', 'opgaver', 'karakterer', 'fravaer', 'skema'] as OfflinePage[]) {
      expect(known.has(offlineKillKey(page))).toBe(true);
    }
    for (const k of ['beskeder', 'beskeder-thread', 'beskeder-compose', LAYOUT_KEY, ALL_PAGES_KEY, COMPARE_REMOTE_KEY]) {
      expect(known.has(k)).toBe(true);
    }
  });

  test('every key is valid for the remote config parser in its modes', () => {
    for (const k of RADAR_KEYS) {
      for (const mode of k.modes) {
        const parsed = parseRemoteConfig({ rules: [{ key: k.key, mode }] })!;
        expect(parsed.rules.map((r) => r.key)).toEqual([k.key.toLowerCase()]);
      }
      expect(k.kind === 'contract').toBe(isContractKey(k.key));
    }
  });

  test('keys are unique and carry a version', () => {
    const keys = RADAR_KEYS.map((k) => k.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of RADAR_KEYS) expect(k.sinceVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('every contract page reports parser_run and every parser_run page with a contract has a contract key', () => {
    for (const page of CONTRACT_PAGES) expect(PARSED_PAGES.has(page)).toBe(true);
    const contractKeys = RADAR_KEYS.filter((k) => k.kind === 'contract').map((k) => k.key);
    expect(contractKeys).toEqual(CONTRACT_PAGES.map((p) => `contract:${p}`));
  });

  test('lib/radar-keys.json is up to date (run: bun run tools/write-radar-keys.ts)', () => {
    const json = readFileSync(join(import.meta.dir, 'radar-keys.json'), 'utf8');
    expect(json).toBe(radarKeysJson());
    expect(JSON.parse(json).protocol.capabilities).toEqual([...REMOTE_CAPABILITIES]);
  });
});
