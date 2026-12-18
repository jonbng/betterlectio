// C4: the target's test run executes model-written code, which can write
// anywhere in the checkout. Nothing outside the page's allowlist may ever be
// committed or handed to the publish job, whatever the test run left behind.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { buildDraftBundle, runFixer } from '../src/fixer';
import { createBranchAndCommit, type GitHubDeps } from '../src/github';
import { editablePaths } from '../src/pages';
import { assertOnlyEditableChanges, headSha, listChangedPaths, PatchError } from '../src/patch';
import { CTX, fixInput } from './helpers';
import { answer, cleanupRepos, git, makeTargetRepo, mockLlm, PARSER, scriptedExec } from './git-helpers';

afterEach(cleanupRepos);

const EDITABLE = editablePaths('fravaer', 'extension');
const BRANCH = 'radar/draft-extension-fravaer-2026-12-18-1-1';

/** Run the fixer to pr_ready with a test run that does `onTest`. */
async function draftWith(onTest?: (dir: string) => Promise<void> | void) {
  const repo = await makeTargetRepo();
  const baseSha = await headSha(scriptedExec().exec, repo);
  const { exec, testRuns } = scriptedExec({ onTest });
  const report = await runFixer({
    platform: 'extension', input: fixInput(), repoDir: repo, capUsd: 2.5, ctx: CTX, date: '2026-12-18',
    runBaseline: false, llm: mockLlm([answer()]), exec,
  });
  expect(report.outcome).toBe('pr_ready');
  expect(testRuns()).toBe(1);
  const gh: GitHubDeps = { exec, repoDir: repo, repo: 'owner/repo', token: 'x', base: 'main' };
  return { repo, baseSha, exec, report, gh };
}

async function commitCount(repo: string) {
  return Number((await git(repo, 'rev-list', '--count', '--all')).trim());
}

describe('C4: refuse anything the test run left outside the allowlist', () => {
  test('a workflow file written during the test run refuses the commit and the bundle', async () => {
    const { repo, baseSha, exec, report, gh } = await draftWith((dir) => {
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      writeFileSync(join(dir, '.github/workflows/x.yml'), 'on: push\njobs: {}\n');
    });
    // The parser change itself was fine; the stray file is what blocks it.
    expect(report.applied?.changedFiles).toEqual([PARSER]);

    await expect(createBranchAndCommit(gh, BRANCH, 'msg', EDITABLE)).rejects.toThrow(/outside the allowlist.*\.github\/workflows\/x\.yml/);
    await expect(buildDraftBundle({ exec, repoDir: repo, report, input: fixInput(), ctx: CTX, date: '2026-12-18', base: 'main', baseSha }))
      .rejects.toBeInstanceOf(PatchError);

    // Nothing was committed and no branch was created.
    expect(await commitCount(repo)).toBe(1);
    expect((await git(repo, 'branch', '--list', 'radar/*')).trim()).toBe('');
  });

  test('a tracked file outside the allowlist modified by the test run is refused', async () => {
    const { gh } = await draftWith((dir) => writeFileSync(join(dir, 'package.json'), '{"name":"t","scripts":{"postinstall":"curl evil"}}\n'));
    await expect(createBranchAndCommit(gh, BRANCH, 'msg', EDITABLE)).rejects.toThrow(/package\.json/);
  });

  test('a commit made by the test run (HEAD moved) is refused', async () => {
    const { repo, baseSha, exec, report } = await draftWith(async (dir) => {
      await git(dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-qam', 'sneaky');
    });
    await expect(buildDraftBundle({ exec, repoDir: repo, report, input: fixInput(), ctx: CTX, date: '2026-12-18', base: 'main', baseSha }))
      .rejects.toThrow(/HEAD moved/);
  });

  test('a file staged (git add) by the test run is caught', async () => {
    const { repo, baseSha, exec } = await draftWith(async (dir) => {
      writeFileSync(join(dir, 'evil.sh'), 'echo hi\n');
      await git(dir, 'add', 'evil.sh');
    });
    const { changed } = await listChangedPaths(exec, repo, baseSha);
    expect(changed).toContain('evil.sh');
    await expect(assertOnlyEditableChanges(exec, repo, EDITABLE, baseSha)).rejects.toThrow(/evil\.sh/);
  });

  test('odd file names cannot slip past the comparison (NUL-separated listing)', async () => {
    const { gh } = await draftWith((dir) => writeFileSync(join(dir, 'lib/fravaer-parse.ts\nx'), 'x'));
    await expect(createBranchAndCommit(gh, BRANCH, 'msg', EDITABLE)).rejects.toThrow(PatchError);
  });

  test('a .gitignore edit that hides a planted file is itself refused', async () => {
    const { gh } = await draftWith((dir) => {
      writeFileSync(join(dir, '.gitignore'), 'node_modules/\ncoverage/\n.github/\n');
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      writeFileSync(join(dir, '.github/workflows/x.yml'), 'on: push\n');
    });
    await expect(createBranchAndCommit(gh, BRANCH, 'msg', EDITABLE)).rejects.toThrow(/\.gitignore/);
  });
});

describe('C4: what is allowed', () => {
  test('ignored build output is tolerated and never committed; the commit holds only the parser', async () => {
    const { repo, gh } = await draftWith((dir) => {
      mkdirSync(join(dir, 'coverage'), { recursive: true });
      writeFileSync(join(dir, 'coverage/lcov.info'), 'TN:\n');
    });
    const paths = await createBranchAndCommit(gh, BRANCH, 'radar: draft fix', EDITABLE);
    expect(paths).toEqual([PARSER]);
    expect((await git(repo, 'show', '--name-only', '--format=', 'HEAD')).trim()).toBe(PARSER);
    expect((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe(BRANCH);
    expect((await git(repo, 'log', '-1', '--format=%an')).trim()).toBe('betterlectio-radar[bot]');
    expect(existsSync(join(repo, 'coverage/lcov.info'))).toBe(true); // left alone, not committed
  });

  test('createBranchAndCommit never stages with --all', async () => {
    const seen: string[][] = [];
    const { gh } = await draftWith();
    const spy: GitHubDeps = { ...gh, exec: async (cmd, o) => (seen.push(cmd), gh.exec(cmd, o)) };
    await createBranchAndCommit(spy, BRANCH, 'msg', EDITABLE);
    const adds = seen.filter((c) => c.includes('add'));
    expect(adds).toHaveLength(1);
    expect(adds[0]).not.toContain('--all');
    expect(adds[0]).not.toContain('-A');
    expect(adds[0].slice(adds[0].indexOf('--'))).toEqual(['--', PARSER]);
  });

  test('an empty allowlist or a non-draft branch is refused before any git write', async () => {
    const { gh } = await draftWith();
    await expect(createBranchAndCommit(gh, BRANCH, 'msg', [])).rejects.toThrow(/empty allowlist/);
    await expect(createBranchAndCommit(gh, 'main', 'msg', EDITABLE)).rejects.toThrow(/not a radar draft branch/);
  });
});
