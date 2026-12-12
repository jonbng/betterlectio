// Step 3c: branch, commit, push and open a DRAFT pull request.
//
// Hard rules (also asserted by test/workflow-guard.test.ts):
// - only branches named radar/draft-<platform>-<page>-<date>-<suffix>;
// - plain `git push` of HEAD to that new ref: never --force, never main;
// - `gh pr create --draft` only; this module has no merge, tag, release or
//   label-removal code paths.
import type { Exec } from './exec';
import type { Platform } from './pages';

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

export async function createBranchAndCommit(deps: GitHubDeps, branch: string, message: string): Promise<void> {
  assertDraftBranch(branch);
  const { exec, repoDir } = deps;
  const steps: string[][] = [
    ['git', 'checkout', '-b', branch],
    ['git', 'add', '--all'],
    [
      'git', '-c', 'user.name=betterlectio-radar[bot]', '-c', 'user.email=radar-bot@users.noreply.github.com',
      'commit', '--no-verify', '-m', message,
    ],
  ];
  for (const cmd of steps) {
    const res = await exec(cmd, { cwd: repoDir });
    if (res.code !== 0) throw new GitHubError(`${cmd.slice(0, 2).join(' ')} failed: ${(res.stderr || res.stdout).trim().slice(0, 400)}`);
  }
}

/** Push HEAD to a NEW remote branch. The token is passed per command, never stored in .git/config. */
export async function pushDraftBranch(deps: GitHubDeps, branch: string): Promise<void> {
  assertDraftBranch(branch);
  if (!REPO_RE.test(deps.repo)) throw new GitHubError('invalid repository name');
  const basic = Buffer.from(`x-access-token:${deps.token}`).toString('base64');
  const res = await deps.exec(
    [
      'git', '-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
      'push', `https://github.com/${deps.repo}.git`, `HEAD:refs/heads/${branch}`,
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
