// Step 3c: branch, commit, push and open a DRAFT pull request.
//
// Hard rules (also asserted by test/workflow-guard.test.ts):
// - only branches named radar/draft-<platform>-<page>-<date>-<suffix>;
// - plain `git push` of HEAD to that new ref: never --force, never main;
// - only allowlisted paths are committed (`git add -- <paths>`, never --all),
//   re-checked right before and right after the commit (C4);
// - `gh pr create --draft` only; this module has no merge, tag, release or
//   label-removal code paths.
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { DraftBundle } from './bundle';
import type { Exec } from './exec';
import { assertRequestSafe, type LeakContext } from './leak-check';
import { editablePaths, getTarget, isSafeRef, type Platform } from './pages';
import { applyPatches, assertOnlyEditableChanges, GIT_SAFE, headSha, PatchError, splitCombinedPatch } from './patch';

export const DRAFT_LABEL = 'radar-draft';
const BRANCH_RE = /^radar\/draft-(extension|android|ios)-[a-z_]{1,40}-\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,40}$/;
const PROTECTED = /^(?:main|master|develop|release.*|prod.*|production|gh-pages)$/i;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function draftBranchName(platform: Platform, page: string, date: string, suffix: string): string {
  const clean = suffix.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'run';
  const name = `radar/draft-${platform}-${page}-${date}-${clean}`;
  assertDraftBranch(name);
  return name;
}

export function assertDraftBranch(name: string): void {
  if (PROTECTED.test(name) || !BRANCH_RE.test(name)) throw new Error(`refusing to use branch "${name}": not a radar draft branch`);
}

export function prTitle(page: string, date: string): string {
  return `radar: draft fix for ${page} (${date})`;
}

export class GitHubError extends Error {}

export interface GitHubDeps {
  exec: Exec;
  repoDir: string;
  /** owner/name of the repository the PR goes to. */
  repo: string;
  /** Token with contents:write + pull-requests:write on `repo` only. */
  token: string;
  base: string;
}

function ghEnv(token: string): Record<string, string> {
  return { GH_TOKEN: token, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
}

/** Open draft PRs from earlier radar runs for the same page/platform. */
export async function findOpenDraft(deps: GitHubDeps, platform: Platform, page: string): Promise<string | null> {
  if (!REPO_RE.test(deps.repo)) throw new GitHubError('invalid repository name');
  const res = await deps.exec(
    ['gh', 'pr', 'list', '--repo', deps.repo, '--state', 'open', '--label', DRAFT_LABEL, '--json', 'headRefName,url', '--limit', '100'],
    { cwd: deps.repoDir, env: ghEnv(deps.token) },
  );
  if (res.code !== 0) return null; // label may not exist yet; not fatal
  try {
    const prs = JSON.parse(res.stdout) as Array<{ headRefName: string; url: string }>;
    const prefix = `radar/draft-${platform}-${page}-`;
    return prs.find((p) => p.headRefName.startsWith(prefix))?.url ?? null;
  } catch {
    return null;
  }
}

/**
 * Commit exactly the allowlisted changes on a new draft branch.
 *
 * C4: anything in the checkout may have been touched by the time we get here
 * (the target's test run executes model-written code). Right before the
 * commit the working tree is re-diffed against the starting commit, tracked
 * and untracked, and the commit is refused unless every changed path is in
 * `allowed`. Only those paths are staged, and the resulting commit is checked
 * again so nothing staged by someone else rides along.
 */
export async function createBranchAndCommit(deps: GitHubDeps, branch: string, message: string, allowed: readonly string[]): Promise<string[]> {
  assertDraftBranch(branch);
  if (!allowed.length) throw new GitHubError('refusing to commit: empty allowlist');
  const { exec, repoDir } = deps;
  const run = async (label: string, cmd: string[]) => {
    const res = await exec(cmd, { cwd: repoDir });
    if (res.code !== 0) throw new GitHubError(`git ${label} failed: ${(res.stderr || res.stdout).trim().slice(0, 400)}`);
    return res;
  };
  const base = await headSha(exec, repoDir);
  const paths = await assertOnlyEditableChanges(exec, repoDir, allowed, base);
  // Clear anything a test run may have staged, then stage only `paths`.
  await run('reset', ['git', ...GIT_SAFE, 'reset', '-q', '--', '.']);
  await run('checkout', ['git', ...GIT_SAFE, 'checkout', '-b', branch]);
  await run('add', ['git', ...GIT_SAFE, '--literal-pathspecs', 'add', '--', ...paths]);
  const staged = await run('diff --cached', ['git', ...GIT_SAFE, 'diff', '--cached', '--no-ext-diff', '--no-renames', '--name-only', '-z']);
  const stagedPaths = staged.stdout.split('\0').filter(Boolean).sort();
  if (stagedPaths.join('\n') !== [...paths].sort().join('\n')) throw new PatchError('refusing to commit: the index does not match the verified paths');
  await run('commit', [
    'git', ...GIT_SAFE, '-c', 'commit.gpgsign=false', '-c', 'user.name=betterlectio-radar[bot]', '-c', 'user.email=radar-bot@users.noreply.github.com',
    'commit', '--no-verify', '-q', '-m', message,
  ]);
  // The commit itself: exactly one parent (base) and only allowlisted paths.
  const committed = await run('diff', ['git', ...GIT_SAFE, 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, 'HEAD']);
  const committedPaths = committed.stdout.split('\0').filter(Boolean);
  if (committedPaths.some((p) => !allowed.includes(p))) throw new PatchError('refusing to push: the commit contains a path outside the allowlist');
  const parent = await run('rev-parse', ['git', ...GIT_SAFE, 'rev-parse', 'HEAD^']);
  if (parent.stdout.trim() !== base) throw new PatchError('refusing to push: the draft commit is not on top of the base');
  return paths;
}

/** Push HEAD to a NEW remote branch. The token is passed per command, never stored in .git/config. */
export async function pushDraftBranch(deps: GitHubDeps, branch: string): Promise<void> {
  assertDraftBranch(branch);
  if (!REPO_RE.test(deps.repo)) throw new GitHubError('invalid repository name');
  const basic = Buffer.from(`x-access-token:${deps.token}`).toString('base64');
  const res = await deps.exec(
    [
      'git', ...GIT_SAFE, '-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
      'push', '--no-verify', `https://github.com/${deps.repo}.git`, `HEAD:refs/heads/${branch}`,
    ],
    { cwd: deps.repoDir },
  );
  if (res.code !== 0) {
    // Never echo the command (it carries the header).
    throw new GitHubError(`git push failed (exit ${res.code}): ${res.stderr.replace(/AUTHORIZATION:[^\s]+\s+\S+/gi, '***').trim().slice(0, 400)}`);
  }
}

/** Create the label if missing (an "already exists" failure is fine). */
export async function ensureLabel(deps: GitHubDeps): Promise<void> {
  await deps.exec(
    ['gh', 'label', 'create', DRAFT_LABEL, '--repo', deps.repo, '--color', 'FBCA04', '--description', 'AI-drafted parser fix from the Lectio radar. Needs human review.'],
    { cwd: deps.repoDir, env: ghEnv(deps.token) },
  );
}

export async function openDraftPr(deps: GitHubDeps, opts: { branch: string; title: string; bodyFile: string }): Promise<string> {
  assertDraftBranch(opts.branch);
  if (!isSafeRef(deps.base)) throw new GitHubError('invalid base branch');
  await ensureLabel(deps);
  const res = await deps.exec(
    [
      'gh', 'pr', 'create', '--repo', deps.repo, '--base', deps.base, '--head', opts.branch,
      '--draft', '--title', opts.title, '--body-file', opts.bodyFile, '--label', DRAFT_LABEL,
    ],
    { cwd: deps.repoDir, env: ghEnv(deps.token) },
  );
  if (res.code !== 0) throw new GitHubError(`gh pr create failed: ${res.stderr.trim().slice(0, 400)}`);
  const url = res.stdout.trim().split('\n').pop() ?? '';
  return url;
}

export type PublishResult = { status: 'opened'; prUrl: string; branch: string; baseMoved: boolean } | { status: 'skipped'; reason: string };

/**
 * The publish job (C5): runs no target code. Re-validates the untrusted bundle
 * from the draft job, applies its patch to a fresh checkout of the base,
 * commits only allowlisted paths and opens the draft PR.
 */
export async function publishDraft(opts: {
  gh: GitHubDeps;
  bundle: DraftBundle;
  ctx: LeakContext;
  branchSuffix: string;
  allowDuplicate?: boolean;
  log?: (msg: string) => void;
}): Promise<PublishResult> {
  const { gh, bundle, ctx } = opts;
  const log = opts.log ?? (() => {});
  if (!gh.token || !REPO_RE.test(gh.repo)) throw new GitHubError('a PR token and a valid --repo are required to publish');
  if (gh.base !== bundle.base) throw new GitHubError('bundle base does not match the publish base');
  // Same gate as every outgoing request: the PR may be public.
  assertRequestSafe(bundle.prBody, ctx);
  assertRequestSafe(bundle.commitMessage, ctx);
  assertRequestSafe(bundle.patch, ctx);

  const editable = editablePaths(bundle.page, bundle.platform);
  const removeOnly = getTarget(bundle.page, bundle.platform).removeOnlyFiles ?? [];
  const files = splitCombinedPatch(bundle.patch, editable);
  const listed = [...bundle.changedFiles].sort().join('\n');
  if (files.map((f) => f.path).sort().join('\n') !== listed) throw new PatchError('bundle patch and changedFiles disagree');

  if (!opts.allowDuplicate) {
    const existing = await findOpenDraft(gh, bundle.platform, bundle.page);
    if (existing) return { status: 'skipped', reason: `an open radar draft already exists: ${existing}` };
  }

  const start = await headSha(gh.exec, gh.repoDir);
  const baseMoved = start !== bundle.baseSha;
  if (baseMoved) log(`base ${gh.base} moved since the draft (${bundle.baseSha.slice(0, 8)} → ${start.slice(0, 8)}); applying onto the new tip`);
  await applyPatches({ exec: gh.exec, repoDir: gh.repoDir, files, editable, removeOnly });

  const branch = draftBranchName(bundle.platform, bundle.page, bundle.date, opts.branchSuffix);
  await createBranchAndCommit(gh, branch, bundle.commitMessage, editable);
  await pushDraftBranch(gh, branch);
  const dir = mkdtempSync(join(tmpdir(), 'radar-pr-'));
  try {
    const bodyFile = join(dir, 'body.md');
    const note = baseMoved ? `\n\n> Note: \`${gh.base}\` moved between drafting and publishing; the tests above ran against ${bundle.baseSha.slice(0, 12)}.` : '';
    writeFileSync(bodyFile, bundle.prBody + note);
    const prUrl = await openDraftPr(gh, { branch, title: prTitle(bundle.page, bundle.date), bodyFile });
    return { status: 'opened', prUrl, branch, baseMoved };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
