// End-to-end orchestration with a mocked model (no API calls) and a real
// temporary git repository; the platform test command is intercepted.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { exec as realExec, scrubbedEnv, type Exec } from '../src/exec';
import { runFixer } from '../src/fixer';
import { LeakError } from '../src/leak-check';
import type { LlmClient, LlmResult, RequestParams } from '../src/llm';
import { normalizeDiff, PatchError } from '../src/patch';
import { CTX, fixInput } from './helpers';

const PARSER = 'lib/fravaer-parse.ts';
const ORIGINAL = ['export function headerKey(label: string): string | null {', "  if (label === 'opgjort') return 'assessed';", "  if (label === 'periode') return 'period';", '  return null;', '}', ''].join('\n');
const GOOD_DIFF = [
  `--- a/${PARSER}`,
  `+++ b/${PARSER}`,
  '@@ -1,5 +1,6 @@',
  ' export function headerKey(label: string): string | null {',
  "   if (label === 'opgjort') return 'assessed';",
  "+  if (label === 'procent') return 'assessed';",
  "   if (label === 'periode') return 'period';",
  '   return null;',
  ' }',
  '',
].join('\n');
const BAD_DIFF = [`--- a/${PARSER}`, `+++ b/${PARSER}`, '@@ -1,3 +1,4 @@', ' this context does not exist', '+x', ' nor this', ''].join('\n');

let repo: string;

async function git(...args: string[]) {
  const r = await realExec(['git', ...args], { cwd: repo });
  if (r.code !== 0) throw new Error(r.stderr);
}

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'radar-fixer-test-'));
  mkdirSync(join(repo, 'lib'));
  writeFileSync(join(repo, PARSER), ORIGINAL);
  await git('init', '-q', '-b', 'main');
  await git('add', '.');
  await git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** Real git, fake test runner. */
function execWithTests(results: Array<{ code: number; out: string }>): { exec: Exec; testRuns: () => number } {
  let runs = 0;
  const exec: Exec = async (cmd, opts) => {
    if (cmd[0] === 'bun' && cmd[1] === 'test') {
      const r = results[Math.min(runs, results.length - 1)];
      runs++;
      return { code: r.code, stdout: r.out, stderr: '', timedOut: false };
    }
    return realExec(cmd, opts);
  };
  return { exec, testRuns: () => runs };
}

function answer(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    outcome: 'patch', summary: 'Map the new Procent header to assessed', rationale: 'Lectio renamed the column.',
    confidence: 'medium', files: [{ path: PARSER, diff: GOOD_DIFF }], removed_fields: [], risks: [], ...over,
  });
}

function mockLlm(texts: Array<string | Partial<LlmResult>>, inputTokens = 20_000) {
  const requests: RequestParams[] = [];
  let i = 0;
  const llm: LlmClient = {
    countTokens: async () => inputTokens,
    generate: async (params) => {
      requests.push(params);
      const t = texts[Math.min(i++, texts.length - 1)];
      const base: LlmResult = {
        text: '', stopReason: 'end_turn', refusalCategory: null, model: 'claude-sonnet-5-5',
        usage: { input_tokens: 1000, output_tokens: 2000, cache_creation_input_tokens: 15_000, cache_read_input_tokens: 0 },
      };
      return typeof t === 'string' ? { ...base, text: t } : { ...base, ...t };
    },
  };
  return { llm, requests };
}

const base = (over: Record<string, unknown> = {}) => ({
  platform: 'extension' as const, input: fixInput(), repoDir: repo, capUsd: 2.5, ctx: CTX, date: '2026-12-12', runBaseline: false, ...over,
});

function lastUserText(p: RequestParams): string {
  const c = p.messages[0].content;
  return typeof c === 'string' ? c : (c ?? []).map((b) => (b.type === 'text' ? b.text : '')).join('\n');
}

describe('runFixer', () => {
  test('happy path: valid patch applies, tests pass, PR is ready', async () => {
    const { llm, requests } = mockLlm([answer()]);
    const { exec } = execWithTests([{ code: 0, out: '12 pass\n0 fail' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(report.outcome).toBe('pr_ready');
    expect(report.attempts).toHaveLength(1);
    expect(report.tests?.status).toBe('passed');
    expect(report.tests?.summary).toBe('12 pass, 0 fail');
    expect(report.applied?.changedFiles).toEqual([PARSER]);
    expect(readFileSync(join(repo, PARSER), 'utf8')).toContain("label === 'procent'");
    expect(report.costUsd).toBeGreaterThan(0);
    expect(requests).toHaveLength(1);
  });

  test('retries once when the diff does not apply, feeding the error back', async () => {
    const { llm, requests } = mockLlm([answer({ files: [{ path: PARSER, diff: BAD_DIFF }] }), answer()]);
    const { exec } = execWithTests([{ code: 0, out: '1 pass' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(report.outcome).toBe('pr_ready');
    expect(report.attempts.map((a) => a.result)).toEqual(['patch_failed', 'ok']);
    expect(lastUserText(requests[1])).toContain('<previous_attempt>');
    expect(lastUserText(requests[1])).toContain('did not apply');
  });

  test('never more than 2 model calls; failing tests after the last attempt still yield a flagged draft', async () => {
    const { llm, requests } = mockLlm([answer(), answer(), answer()]);
    const { exec, testRuns } = execWithTests([{ code: 1, out: '10 pass\n2 fail\nExpected: "someone@school.dk"' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(requests).toHaveLength(2);
    expect(testRuns()).toBe(2);
    expect(report.outcome).toBe('pr_ready');
    expect(report.tests?.status).toBe('failed');
    expect(report.attempts.map((a) => a.result)).toEqual(['tests_failed', 'tests_failed']);
    // The e-mail in the test output never reaches the model or the PR.
    expect(lastUserText(requests[1])).toContain('Test output withheld by the leak check');
    expect(lastUserText(requests[1])).not.toContain('someone@school.dk');
    expect(report.testOutputForPr).toBeNull();
  });

  test('field_removed: no patch, no file change, no tests', async () => {
    const { llm } = mockLlm([answer({ outcome: 'field_removed', files: [], removed_fields: ['totals.written.year'] })]);
    const { exec, testRuns } = execWithTests([{ code: 0, out: '' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(report.outcome).toBe('model_declined');
    expect(report.output?.removed_fields).toEqual(['totals.written.year']);
    expect(testRuns()).toBe(0);
    expect(readFileSync(join(repo, PARSER), 'utf8')).toBe(ORIGINAL);
  });

  test('the leak gate stops the run before any API call', async () => {
    const { llm, requests } = mockLlm([answer()]);
    let counted = 0;
    const guarded: LlmClient = { ...llm, countTokens: async (p) => (counted++, llm.countTokens(p)) };
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    const input = fixInput({ newStructure: { label: 'new', text: '<td>Testperson Hansen</td>', truncated: false } });
    await expect(runFixer({ ...base({ input }), llm: guarded, exec })).rejects.toBeInstanceOf(LeakError);
    expect(counted).toBe(0);
    expect(requests).toHaveLength(0);
  });

  test('a parser source with personal data is refused before any API call', async () => {
    writeFileSync(join(repo, PARSER), ORIGINAL + '// reported by testperson hansen\n');
    await git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'x');
    const { llm, requests } = mockLlm([answer()]);
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    await expect(runFixer({ ...base(), llm, exec })).rejects.toBeInstanceOf(LeakError);
    expect(requests).toHaveLength(0);
  });

  test('cost cap: an attempt that could exceed the cap is never sent', async () => {
    const { llm, requests } = mockLlm([answer()], 1_300_000); // 1.3M input tokens ≈ $2.60 > $2.50 cap
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(report.outcome).toBe('over_budget');
    expect(requests).toHaveLength(0);
  });

  test('cost cap shrinks max_tokens to what the budget can pay for', async () => {
    const { llm, requests } = mockLlm([answer()], 100_000); // $0.20 input; cap 0.5 → 30k output tokens max
    const { exec } = execWithTests([{ code: 0, out: '1 pass' }]);
    await runFixer({ ...base({ capUsd: 0.5 }), llm, exec });
    expect(requests[0].max_tokens).toBe(30_000);
  });

  test('a refusal stops the run without retrying', async () => {
    const { llm, requests } = mockLlm([{ stopReason: 'refusal', refusalCategory: 'cyber', text: '' }]);
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    const report = await runFixer({ ...base(), llm, exec });
    expect(report.outcome).toBe('refused');
    expect(requests).toHaveLength(1);
  });

  test('a diff that touches another file is rejected and the tree stays clean', async () => {
    const other = GOOD_DIFF.replaceAll(PARSER, 'lib/other.ts');
    const { llm } = mockLlm([answer({ files: [{ path: PARSER, diff: other }] })]);
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    const report = await runFixer({ ...base({ maxAttempts: 1 }), llm, exec });
    expect(report.outcome).toBe('no_patch');
    expect(report.attempts[0].result).toBe('patch_failed');
    expect(readFileSync(join(repo, PARSER), 'utf8')).toBe(ORIGINAL);
  });

  test('dry run builds and leak-checks the request but never calls the model', async () => {
    const { exec } = execWithTests([{ code: 0, out: '' }]);
    const report = await runFixer({ ...base(), llm: null, exec });
    expect(report.outcome).toBe('dry_run');
    expect(report.requestChars).toBeGreaterThan(1000);
  });
});

describe('patch validation', () => {
  test('remove-only files may lose lines but never gain them', () => {
    const path = 'tools/corpus/expected-failures.json';
    const removal = `--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,2 @@\n {\n-  "fixtures/x.html": "bug"\n }\n`;
    expect(() => normalizeDiff({ path, diff: removal }, true)).not.toThrow();
    const addition = `--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,3 @@\n {\n+  "fixtures/y.html": "new"\n }\n`;
    expect(() => normalizeDiff({ path, diff: addition }, true)).toThrow(PatchError);
  });

  test('file creation, deletion, renames and binary patches are refused', () => {
    for (const header of ['new file mode 100644', 'deleted file mode 100644', 'rename from a', 'GIT binary patch']) {
      expect(() => normalizeDiff({ path: PARSER, diff: `${header}\n${GOOD_DIFF}` }, false)).toThrow(PatchError);
    }
  });

  test('markdown fences and plain headers are normalized', () => {
    const fenced = '```diff\n' + GOOD_DIFF.replace(`--- a/${PARSER}`, `--- ${PARSER}`) + '```\n';
    const out = normalizeDiff({ path: PARSER, diff: fenced }, false);
    expect(out.startsWith(`--- a/${PARSER}\n+++ b/${PARSER}\n`)).toBe(true);
    expect(out).not.toContain('```');
  });
});

describe('child environment', () => {
  test('secrets are never passed to child processes', () => {
    const env = scrubbedEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y', RADAR_GH_TOKEN: 'z', GITHUB_TOKEN: 'w' });
    expect(env.PATH).toBe('/bin');
    expect(Object.keys(env)).not.toContain('ANTHROPIC_API_KEY');
    expect(Object.keys(env)).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(Object.keys(env)).not.toContain('RADAR_GH_TOKEN');
    expect(Object.keys(env)).not.toContain('GITHUB_TOKEN');
  });
});
