// Real temporary git repositories plus a scripted model and test runner, for
// end-to-end tests of draft → bundle → publish. Everything is synthetic.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { exec as realExec, type Exec, type ExecResult } from '../src/exec';
import type { LlmClient, LlmResult } from '../src/llm';

export const PARSER = 'lib/fravaer-parse.ts';
export const ORIGINAL = ['export function headerKey(label: string): string | null {', "  if (label === 'opgjort') return 'assessed';", "  if (label === 'periode') return 'period';", '  return null;', '}', ''].join('\n');
export const GOOD_DIFF = [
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

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await realExec(['git', ...args], { cwd });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const tmpDirs: string[] = [];

/** A repo with the parser file, a package.json and a .gitignore, one commit on main. */
export async function makeTargetRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), 'radar-target-'));
  tmpDirs.push(repo);
  mkdirSync(join(repo, 'lib'));
  writeFileSync(join(repo, PARSER), ORIGINAL);
  writeFileSync(join(repo, 'package.json'), '{"name":"t"}\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\ncoverage/\n');
  await git(repo, 'init', '-q', '-b', 'main');
  await git(repo, 'add', '.');
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
  return repo;
}

/** A fresh clone of `repo` (what the publish job's checkout looks like). */
export async function cloneRepo(repo: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'radar-publish-'));
  tmpDirs.push(dir);
  await git(dir, 'clone', '-q', repo, '.');
  return dir;
}

export function cleanupRepos() {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
}

/**
 * Real git; the platform test command is scripted. `onTest` runs in place of
 * the target's test suite, i.e. it stands for model-written code executing.
 */
export function scriptedExec(opts: { onTest?: (repoDir: string) => Promise<void> | void; testCode?: number } = {}): { exec: Exec; testRuns: () => number } {
  let runs = 0;
  const exec: Exec = async (cmd, o) => {
    if (cmd[0] === 'bun' && cmd[1] === 'test') {
      runs++;
      await opts.onTest?.(o.cwd);
      return { code: opts.testCode ?? 0, stdout: '12 pass\n0 fail', stderr: '', timedOut: false };
    }
    return realExec(cmd, o);
  };
  return { exec, testRuns: () => runs };
}

export interface GhCall {
  cmd: string[];
  env?: Record<string, string>;
}

/** Real git except `git push`; `gh` is fully faked. Records every intercepted call. */
export function publishExec(opts: { openDrafts?: Array<{ headRefName: string; url: string }> } = {}): { exec: Exec; calls: GhCall[] } {
  const calls: GhCall[] = [];
  const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '', timedOut: false });
  const exec: Exec = async (cmd, o) => {
    if (cmd[0] === 'gh') {
      calls.push({ cmd, env: o.env });
      if (cmd[1] === 'pr' && cmd[2] === 'list') return ok(JSON.stringify(opts.openDrafts ?? []));
      if (cmd[1] === 'pr' && cmd[2] === 'create') return ok('https://github.com/owner/repo/pull/7\n');
      return ok();
    }
    if (cmd[0] === 'git' && cmd.includes('push')) {
      calls.push({ cmd, env: o.env });
      return ok();
    }
    return realExec(cmd, o);
  };
  return { exec, calls };
}

export function answer(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    outcome: 'patch', summary: 'Map the new Procent header to assessed', rationale: 'Lectio renamed the column.',
    confidence: 'medium', files: [{ path: PARSER, diff: GOOD_DIFF }], removed_fields: [], risks: [], ...over,
  });
}

export function mockLlm(texts: string[]): LlmClient {
  let i = 0;
  return {
    countTokens: async () => 20_000,
    generate: async () => {
      const base: LlmResult = {
        text: texts[Math.min(i++, texts.length - 1)], stopReason: 'end_turn', refusalCategory: null, model: 'claude-sonnet-5-5',
        usage: { input_tokens: 1000, output_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      };
      return base;
    },
  };
}
