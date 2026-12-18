// Step 3a: validate and apply the model's diffs. Only the editable files of
// the (page, platform) can change; remove-only files may only lose lines.
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Exec } from './exec';
import type { FilePatch } from './schema';

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchError';
  }
}

const FORBIDDEN_LINE = /^(?:new file mode|deleted file mode|rename from|rename to|copy from|copy to|similarity index|old mode|new mode|GIT binary patch|Binary files )/;

/**
 * Git options for every command that runs after target code may have run in
 * the checkout: no hooks and no fsmonitor command. Diff commands also pass
 * --no-ext-diff --no-textconv so a planted diff driver never runs.
 */
export const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const;

const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Normalize one model diff: strip fences, enforce headers for exactly `path`. */
export function normalizeDiff(patch: FilePatch, removeOnly: boolean): string {
  let text = patch.diff.replace(/\r\n/g, '\n');
  text = text.replace(/^```[a-z]*\n/, '').replace(/\n```\s*$/, '\n');
  const lines = text.split('\n');
  let sawMinus = false;
  let sawPlus = false;
  let sawHunk = false;
  const out: string[] = [];
  for (const line of lines) {
    if (FORBIDDEN_LINE.test(line)) throw new PatchError(`${patch.path}: diff creates, deletes, renames or changes modes`);
    if (line.startsWith('diff --git ')) {
      if (line !== `diff --git a/${patch.path} b/${patch.path}`) throw new PatchError(`${patch.path}: diff touches another file`);
      continue; // headers below are enough
    }
    if (line.startsWith('index ')) continue;
    if (line.startsWith('--- ')) {
      if (sawHunk || sawMinus) throw new PatchError(`${patch.path}: more than one file header`);
      if (line.trim() !== `--- a/${patch.path}` && line.trim() !== `--- ${patch.path}`) {
        throw new PatchError(`${patch.path}: "---" header names another file`);
      }
      sawMinus = true;
      out.push(`--- a/${patch.path}`);
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (sawHunk || sawPlus) throw new PatchError(`${patch.path}: more than one file header`);
      if (line.trim() !== `+++ b/${patch.path}` && line.trim() !== `+++ ${patch.path}`) {
        throw new PatchError(`${patch.path}: "+++" header names another file`);
      }
      sawPlus = true;
      out.push(`+++ b/${patch.path}`);
      continue;
    }
    if (line.startsWith('@@')) {
      if (!sawMinus || !sawPlus) throw new PatchError(`${patch.path}: hunk before file headers`);
      sawHunk = true;
    } else if (sawHunk && removeOnly && line.startsWith('+')) {
      throw new PatchError(`${patch.path}: remove-only file may not gain lines`);
    }
    out.push(line);
  }
  if (!sawHunk) throw new PatchError(`${patch.path}: no hunks`);
  let joined = out.join('\n');
  if (!joined.endsWith('\n')) joined += '\n';
  return joined;
}

export interface ApplyResult {
  changedFiles: string[];
  stat: string;
}

/**
 * Apply all diffs atomically with `git apply` (--recount tolerates slightly
 * wrong hunk line counts, a common LLM slip). Verifies afterwards that only
 * allowed files changed; otherwise the working tree is reset.
 */
export async function applyPatches(opts: {
  exec: Exec;
  repoDir: string;
  files: FilePatch[];
  editable: string[];
  removeOnly: string[];
}): Promise<ApplyResult> {
  const { exec, repoDir } = opts;
  const combined = opts.files
    .map((f) => {
      if (!opts.editable.includes(f.path)) throw new PatchError(`${f.path} is not editable`);
      return normalizeDiff(f, opts.removeOnly.includes(f.path));
    })
    .join('');
  const status = await exec(['git', ...GIT_SAFE, 'status', '--porcelain', '--untracked-files=all'], { cwd: repoDir });
  if (status.code !== 0) throw new PatchError('target is not a git checkout');
  if (status.stdout.trim()) throw new PatchError('target working tree is not clean before applying the draft');
  const dir = mkdtempSync(join(tmpdir(), 'radar-patch-'));
  const patchPath = join(dir, 'draft.patch');
  writeFileSync(patchPath, combined);
  try {
    const check = await exec(['git', ...GIT_SAFE, 'apply', '--check', '--recount', '--whitespace=nowarn', patchPath], { cwd: repoDir });
    if (check.code !== 0) throw new PatchError(`git apply --check failed:\n${(check.stderr || check.stdout).trim()}`);
    const apply = await exec(['git', ...GIT_SAFE, 'apply', '--recount', '--whitespace=nowarn', patchPath], { cwd: repoDir });
    if (apply.code !== 0) throw new PatchError(`git apply failed:\n${(apply.stderr || apply.stdout).trim()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const { changed } = await listChangedPaths(exec, repoDir, 'HEAD');
  const illegal = changed.filter((p) => !opts.editable.includes(p));
  if (illegal.length) {
    await resetWorkingTree(exec, repoDir);
    throw new PatchError(`patch changed files outside the allowlist (${illegal.length})`);
  }
  if (!changed.length) throw new PatchError('patch applied but changed nothing');
  const stat = await exec(['git', ...GIT_SAFE, 'diff', '--no-ext-diff', '--no-textconv', '--stat'], { cwd: repoDir });
  return { changedFiles: changed, stat: stat.stdout.trim() };
}

function splitZ(out: string): string[] {
  return out.split('\0').filter(Boolean);
}

export async function headSha(exec: Exec, repoDir: string): Promise<string> {
  const res = await exec(['git', ...GIT_SAFE, 'rev-parse', '--verify', 'HEAD^{commit}'], { cwd: repoDir });
  const sha = res.stdout.trim();
  if (res.code !== 0 || !SHA_RE.test(sha)) throw new PatchError('target checkout has no HEAD commit');
  return sha;
}

/**
 * Every path that differs from `base` in the working tree (tracked changes,
 * staged or not, and commits made on top of `base`) plus every untracked,
 * non-ignored file. `-z` keeps odd file names from being quoted past the
 * allowlist comparison.
 */
export async function listChangedPaths(exec: Exec, repoDir: string, base: string): Promise<{ changed: string[]; headMoved: boolean }> {
  if (base !== 'HEAD' && !SHA_RE.test(base)) throw new PatchError('base must be a full commit sha');
  const diff = await exec(['git', ...GIT_SAFE, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base], { cwd: repoDir });
  if (diff.code !== 0) throw new PatchError(`git diff failed: ${(diff.stderr || diff.stdout).trim().slice(0, 300)}`);
  const untracked = await exec(['git', ...GIT_SAFE, 'ls-files', '--others', '--exclude-standard', '-z'], { cwd: repoDir });
  if (untracked.code !== 0) throw new PatchError('git ls-files failed');
  const changed = [...new Set([...splitZ(diff.stdout), ...splitZ(untracked.stdout)])].sort();
  const headMoved = base !== 'HEAD' && (await headSha(exec, repoDir)) !== base;
  return { changed, headMoved };
}

/**
 * C4: the last gate before anything is committed or exported. Refuses unless
 * every changed or new path is one of `allowed` and nothing was committed on
 * top of `base` (the test run executes drafted code, which can write anywhere
 * in the checkout, e.g. `.github/workflows/`). Returns the changed paths.
 */
export async function assertOnlyEditableChanges(exec: Exec, repoDir: string, allowed: readonly string[], base: string): Promise<string[]> {
  const { changed, headMoved } = await listChangedPaths(exec, repoDir, base);
  if (headMoved) throw new PatchError('refusing to commit: HEAD moved away from the base commit during the run');
  const illegal = changed.filter((p) => !allowed.includes(p));
  if (illegal.length) {
    const shown = illegal.slice(0, 5).map((p) => JSON.stringify(p.slice(0, 120))).join(', ');
    throw new PatchError(`refusing to commit: ${illegal.length} path(s) outside the allowlist changed (${shown}${illegal.length > 5 ? ', …' : ''})`);
  }
  if (!changed.length) throw new PatchError('refusing to commit: nothing changed');
  return changed;
}

/** The verified change as one patch (what the publish job applies). */
export async function exportPatch(exec: Exec, repoDir: string, paths: readonly string[], base: string): Promise<string> {
  if (!SHA_RE.test(base)) throw new PatchError('base must be a full commit sha');
  const res = await exec(
    ['git', ...GIT_SAFE, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', base, '--', ...paths],
    { cwd: repoDir },
  );
  if (res.code !== 0) throw new PatchError(`git diff failed: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
  if (!res.stdout.trim()) throw new PatchError('exported patch is empty');
  return res.stdout;
}

/**
 * Split a combined `git diff` back into per-file patches, accepting only
 * `diff --git a/<p> b/<p>` sections for allowlisted paths. Each section still
 * goes through normalizeDiff (via applyPatches), which rejects creates,
 * deletes, renames, mode changes and binary patches.
 */
export function splitCombinedPatch(text: string, editable: readonly string[]): FilePatch[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const sections: Array<{ path: string; lines: string[] }> = [];
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const path = editable.find((p) => line === `diff --git a/${p} b/${p}`);
      if (!path) throw new PatchError('patch section for a file outside the allowlist');
      if (sections.some((s) => s.path === path)) throw new PatchError(`${path}: more than one patch section`);
      sections.push({ path, lines: [line] });
      continue;
    }
    const last = sections[sections.length - 1];
    if (last) last.lines.push(line);
    else if (line.trim()) throw new PatchError('patch has content before the first file header');
  }
  if (!sections.length) throw new PatchError('patch has no file sections');
  return sections.map((s) => ({ path: s.path, diff: s.lines.join('\n').replace(/\n+$/, '') + '\n' }));
}

export async function resetWorkingTree(exec: Exec, repoDir: string): Promise<void> {
  await exec(['git', ...GIT_SAFE, 'checkout', '--', '.'], { cwd: repoDir });
  await exec(['git', ...GIT_SAFE, 'clean', '-fdq'], { cwd: repoDir });
}
