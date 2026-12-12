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
  const status = await exec(['git', 'status', '--porcelain'], { cwd: repoDir });
  if (status.code !== 0) throw new PatchError('target is not a git checkout');
  if (status.stdout.trim()) throw new PatchError('target working tree is not clean before applying the draft');
  const dir = mkdtempSync(join(tmpdir(), 'radar-patch-'));
  const patchPath = join(dir, 'draft.patch');
  writeFileSync(patchPath, combined);
  try {
    const check = await exec(['git', 'apply', '--check', '--recount', '--whitespace=nowarn', patchPath], { cwd: repoDir });
    if (check.code !== 0) throw new PatchError(`git apply --check failed:\n${(check.stderr || check.stdout).trim()}`);
    const apply = await exec(['git', 'apply', '--recount', '--whitespace=nowarn', patchPath], { cwd: repoDir });
    if (apply.code !== 0) throw new PatchError(`git apply failed:\n${(apply.stderr || apply.stdout).trim()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const names = await exec(['git', 'diff', '--name-only'], { cwd: repoDir });
  const untracked = await exec(['git', 'ls-files', '--others', '--exclude-standard'], { cwd: repoDir });
  const changed = [...names.stdout.split('\n'), ...untracked.stdout.split('\n')].map((s) => s.trim()).filter(Boolean);
  const illegal = changed.filter((p) => !opts.editable.includes(p));
  if (illegal.length) {
    await resetWorkingTree(exec, repoDir);
    throw new PatchError(`patch changed files outside the allowlist (${illegal.length})`);
  }
  if (!changed.length) throw new PatchError('patch applied but changed nothing');
  const stat = await exec(['git', 'diff', '--stat'], { cwd: repoDir });
  return { changedFiles: changed, stat: stat.stdout.trim() };
}

export async function resetWorkingTree(exec: Exec, repoDir: string): Promise<void> {
  await exec(['git', 'checkout', '--', '.'], { cwd: repoDir });
  await exec(['git', 'clean', '-fdq'], { cwd: repoDir });
}
