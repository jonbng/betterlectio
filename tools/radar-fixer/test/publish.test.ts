// C5: the draft job hands a bundle to the publish job, which holds the write
// token, runs no target code and treats the bundle as untrusted.
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { BundleError, parseBundle, serializeBundle, type DraftBundle } from '../src/bundle';
import { buildDraftBundle, runFixer } from '../src/fixer';
import { publishDraft, type GitHubDeps } from '../src/github';
import { LeakError } from '../src/leak-check';
import { headSha, PatchError } from '../src/patch';
import { CTX, fixInput } from './helpers';
import { answer, cleanupRepos, cloneRepo, git, GOOD_DIFF, makeTargetRepo, mockLlm, ORIGINAL, PARSER, publishExec, scriptedExec } from './git-helpers';

afterEach(cleanupRepos);

const EXPECT = { platform: 'extension' as const, page: 'fravaer', base: 'main' };

async function draftBundle(): Promise<{ repo: string; bundle: DraftBundle }> {
  const repo = await makeTargetRepo();
  const { exec } = scriptedExec();
  const baseSha = await headSha(exec, repo);
  const report = await runFixer({
    platform: 'extension', input: fixInput(), repoDir: repo, capUsd: 2.5, ctx: CTX, date: '2026-12-18',
    runBaseline: false, llm: mockLlm([answer()]), exec,
  });
  const bundle = await buildDraftBundle({ exec, repoDir: repo, report, input: fixInput(), ctx: CTX, date: '2026-12-18', base: 'main', baseSha, runUrl: 'https://github.com/o/r/actions/runs/1' });
  return { repo, bundle };
}

/** The publish job's checkout: a fresh clone of the base, before the draft. */
async function publishCheckout(repo: string) {
  const dir = await cloneRepo(repo);
  // The draft repo's working tree holds the applied patch; the clone has the commit only.
  expect(readFileSync(join(dir, PARSER), 'utf8')).toBe(ORIGINAL);
  return dir;
}

function deps(exec: GitHubDeps['exec'], repoDir: string, over: Partial<GitHubDeps> = {}): GitHubDeps {
  return { exec, repoDir, repo: 'owner/repo', token: 'ghs_test_token_value_123', base: 'main', ...over };
}

describe('draft bundle', () => {
  test('carries only the allowlisted diff, PR text and the base commit; round-trips through the validator', async () => {
    const { repo, bundle } = await draftBundle();
    expect(bundle.changedFiles).toEqual([PARSER]);
    expect(bundle.patch).toContain(`diff --git a/${PARSER} b/${PARSER}`);
    expect(bundle.patch).toContain("+  if (label === 'procent') return 'assessed';");
    expect(bundle.baseSha).toBe((await git(repo, 'rev-parse', 'HEAD')).trim());
    expect(bundle.prBody).toContain('AI-drafted parser fix');
    expect(bundle.testsStatus).toBe('passed');
    const parsed = parseBundle(serializeBundle(bundle), EXPECT);
    expect(parsed).toEqual(bundle);
  });

  test('parseBundle refuses a bundle for another platform, page or base', async () => {
    const { bundle } = await draftBundle();
    const text = serializeBundle(bundle);
    expect(() => parseBundle(text, { ...EXPECT, platform: 'android' })).toThrow(BundleError);
    expect(() => parseBundle(text, { ...EXPECT, page: 'karakterer' })).toThrow(BundleError);
    expect(() => parseBundle(text, { ...EXPECT, base: 'release/ios-next' })).toThrow(/another base/);
  });

  test('parseBundle refuses tampered fields', async () => {
    const { bundle } = await draftBundle();
    const bad = (over: Record<string, unknown>) => JSON.stringify({ ...bundle, ...over });
    expect(() => parseBundle(bad({ changedFiles: ['.github/workflows/x.yml'] }), EXPECT)).toThrow(/outside the allowlist/);
    expect(() => parseBundle(bad({ baseSha: 'HEAD~1' }), EXPECT)).toThrow(/sha/);
    expect(() => parseBundle(bad({ extra: 1 }), EXPECT)).toThrow(/unknown field/);
    expect(() => parseBundle(bad({ v: 2 }), EXPECT)).toThrow(/version/);
    expect(() => parseBundle(bad({ prBody: 'x'.repeat(70_000) }), EXPECT)).toThrow(/too long/);
    expect(() => parseBundle(bad({ costUsd: -1 }), EXPECT)).toThrow(/costUsd/);
    expect(() => parseBundle('not json', EXPECT)).toThrow(/not JSON/);
  });
});

describe('publishDraft (no target code, fresh checkout)', () => {
  test('applies the bundle, commits only the parser on a draft branch, pushes and opens a draft PR against the base', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec, calls } = publishExec();
    const result = await publishDraft({ gh: deps(exec, dir), bundle: parseBundle(serializeBundle(bundle), EXPECT), ctx: CTX, branchSuffix: '99-1' });
    expect(result.status).toBe('opened');
    if (result.status !== 'opened') return;
    expect(result.branch).toBe('radar/draft-extension-fravaer-2026-12-18-99-1');
    expect(result.prUrl).toBe('https://github.com/owner/repo/pull/7');
    expect(result.baseMoved).toBe(false);
    expect((await git(dir, 'show', '--name-only', '--format=', 'HEAD')).trim()).toBe(PARSER);
    expect(readFileSync(join(dir, PARSER), 'utf8')).toContain("label === 'procent'");

    const push = calls.find((c) => c.cmd[0] === 'git')!;
    expect(push.cmd).toContain('HEAD:refs/heads/radar/draft-extension-fravaer-2026-12-18-99-1');
    expect(push.cmd).toContain('--no-verify');
    expect(push.cmd.join(' ')).not.toMatch(/--force|\bmain\b/);
    const create = calls.find((c) => c.cmd[0] === 'gh' && c.cmd[2] === 'create' && c.cmd[1] === 'pr')!;
    expect(create.cmd).toContain('--draft');
    expect(create.cmd[create.cmd.indexOf('--base') + 1]).toBe('main');
  });

  test('a moved base is noted, and the patch still lands only on the parser', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    await git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    const { exec } = publishExec();
    const result = await publishDraft({ gh: deps(exec, dir), bundle, ctx: CTX, branchSuffix: '1-1' });
    expect(result.status === 'opened' && result.baseMoved).toBe(true);
  });

  test('a bundle whose patch smuggles in a workflow file is refused before anything is applied', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const smuggled = bundle.patch + 'diff --git a/.github/workflows/x.yml b/.github/workflows/x.yml\nnew file mode 100644\n--- /dev/null\n+++ b/.github/workflows/x.yml\n@@ -0,0 +1 @@\n+on: push\n';
    const { exec, calls } = publishExec();
    await expect(publishDraft({ gh: deps(exec, dir), bundle: { ...bundle, patch: smuggled }, ctx: CTX, branchSuffix: '1-1' })).rejects.toBeInstanceOf(PatchError);
    expect(calls).toHaveLength(0);
    expect((await git(dir, 'status', '--porcelain')).trim()).toBe('');
  });

  test('a section for an allowlisted path that creates a file or changes its mode is refused', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec, calls } = publishExec();
    const modeChange = bundle.patch.replace(`diff --git a/${PARSER} b/${PARSER}\n`, `diff --git a/${PARSER} b/${PARSER}\nold mode 100644\nnew mode 100755\n`);
    await expect(publishDraft({ gh: deps(exec, dir), bundle: { ...bundle, patch: modeChange }, ctx: CTX, branchSuffix: '1-1' })).rejects.toBeInstanceOf(PatchError);
    expect(calls.filter((c) => c.cmd[0] === 'git')).toHaveLength(0);
  });

  test('changedFiles and the patch must agree', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec } = publishExec();
    const other = { ...bundle, changedFiles: ['lib/fravaer-parse.ts', 'tools/corpus/expected-failures.json'] };
    await expect(publishDraft({ gh: deps(exec, dir), bundle: other, ctx: CTX, branchSuffix: '1-1' })).rejects.toThrow(/disagree/);
  });

  test('PR text with personal data or a secret never leaves', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec, calls } = publishExec();
    await expect(publishDraft({ gh: deps(exec, dir), bundle: { ...bundle, prBody: bundle.prBody + '\nTestperson Hansen' }, ctx: CTX, branchSuffix: '1-1' })).rejects.toBeInstanceOf(LeakError);
    await expect(publishDraft({ gh: deps(exec, dir), bundle: { ...bundle, commitMessage: `x ${CTX.secrets[0]}` }, ctx: CTX, branchSuffix: '1-1' })).rejects.toBeInstanceOf(LeakError);
    expect(calls).toHaveLength(0);
  });

  test('an open draft for the same page/platform skips publishing', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec, calls } = publishExec({ openDrafts: [{ headRefName: 'radar/draft-extension-fravaer-2026-12-17-5-1', url: 'https://github.com/owner/repo/pull/5' }] });
    const result = await publishDraft({ gh: deps(exec, dir), bundle, ctx: CTX, branchSuffix: '1-1' });
    expect(result).toEqual({ status: 'skipped', reason: 'an open radar draft already exists: https://github.com/owner/repo/pull/5' });
    expect(calls.some((c) => c.cmd[0] === 'git')).toBe(false);
  });

  test('without a token, or with a base that differs from the bundle, nothing happens', async () => {
    const { repo, bundle } = await draftBundle();
    const dir = await publishCheckout(repo);
    const { exec, calls } = publishExec();
    await expect(publishDraft({ gh: deps(exec, dir, { token: '' }), bundle, ctx: CTX, branchSuffix: '1-1' })).rejects.toThrow(/token/);
    await expect(publishDraft({ gh: deps(exec, dir, { base: 'develop' }), bundle, ctx: CTX, branchSuffix: '1-1' })).rejects.toThrow(/base/);
    expect(calls).toHaveLength(0);
  });

  test('the exported patch is exactly what git would apply (no context drift)', async () => {
    const { bundle } = await draftBundle();
    const body = bundle.patch.split('\n').filter((l) => /^[ +-]/.test(l) && !/^(---|\+\+\+) /.test(l));
    const expected = GOOD_DIFF.split('\n').filter((l) => /^[ +-]/.test(l) && !/^(---|\+\+\+) /.test(l));
    expect(body).toEqual(expected);
  });
});
