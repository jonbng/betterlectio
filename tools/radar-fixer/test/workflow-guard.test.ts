// Static guards: the fixer never merges, releases, force-pushes or touches
// main, and untrusted workflow input never reaches a shell unvalidated.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { buildPlan } from '../src/cli';
import { assertDraftBranch, draftBranchName, prTitle } from '../src/github';

const root = join(import.meta.dir, '..');
const workflow = readFileSync(join(root, '../../.github/workflows/radar-fixer.yml'), 'utf8');
const sources = readdirSync(join(root, 'src')).map((f) => readFileSync(join(root, 'src', f), 'utf8')).join('\n');

describe('never merge, release or push to main', () => {
  const forbidden: Array<[string, RegExp]> = [
    ['gh pr merge', /gh\s+pr\s+merge|'merge'\]|"merge"\]|pulls\/\d*\/?merge/],
    ['force push', /--force(?!-with-lease)?\b(?!['"]\])|push\s+-f\b|\+refs\/heads/],
    ['push to main', /git\s+push[^\n]*\bmain\b|refs\/heads\/main/],
    ['releases / store submit', /gh\s+release|wxt\s+submit|bun\s+run\s+(?:submit|release|zip)|softprops\/action-gh-release|fastlane|xcrun\s+altool|play\s+publish/],
    ['signing', /codesign|apksigner|jarsigner|gpg\s+--sign/],
    ['tags', /git\s+tag\b|refs\/tags/],
  ];
  for (const [name, re] of forbidden) {
    test(`workflow has no ${name}`, () => expect(workflow).not.toMatch(re));
  }
  test('fixer source has no merge/release/tag code paths', () => {
    expect(sources).not.toMatch(/gh',\s*'pr',\s*'merge'|'release'|'tag'|'--force'/);
  });
  test('the only label call is create --force on the radar-draft label (idempotent)', () => {
    const forces = sources.match(/'--force'/g) ?? [];
    expect(forces).toHaveLength(0);
  });
});

describe('branch and PR naming', () => {
  test('draft branches only', () => {
    expect(draftBranchName('extension', 'fravaer', '2026-12-12', '12345-1')).toBe('radar/draft-extension-fravaer-2026-12-12-12345-1');
    expect(() => assertDraftBranch('main')).toThrow();
    expect(() => assertDraftBranch('radar/draft-extension-fravaer-2026-12-12-x/../main')).toThrow();
    expect(() => assertDraftBranch('release/1.0')).toThrow();
  });
  test('title format', () => {
    expect(prTitle('fravaer', '2026-12-12')).toBe('radar: draft fix for fravaer (2026-12-12)');
  });
});

describe('workflow hygiene', () => {
  test('no ${{ }} expressions inside run: scripts (inputs travel via env)', () => {
    const lines = workflow.split('\n');
    let inRun = false;
    let runIndent = 0;
    for (const line of lines) {
      const indent = line.length - line.trimStart().length;
      if (/^\s*run:\s*(\||>)?\s*$/.test(line) || /^\s*run:\s+\S/.test(line)) {
        if (/^\s*run:\s+\S/.test(line) && !/run:\s*[|>]/.test(line)) expect(line).not.toContain('${{');
        inRun = /run:\s*[|>]\s*$/.test(line);
        runIndent = indent;
        continue;
      }
      if (inRun) {
        if (line.trim() && indent <= runIndent) inRun = false;
        else expect(line).not.toContain('${{');
      }
    }
  });
  test('top-level permissions are read-only and secrets live in an environment', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read/m);
    expect(workflow).toMatch(/environment: radar/);
    expect(workflow).toMatch(/persist-credentials: false/);
  });
  test('triggers are workflow_dispatch and repository_dispatch only', () => {
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).toMatch(/repository_dispatch:\n\s+types: \[lectio-radar-alert\]/);
    expect(workflow).not.toMatch(/^\s+(push|pull_request|pull_request_target|schedule):/m);
  });
});

describe('plan validation (untrusted inputs)', () => {
  const raw = { page: 'fravaer', platforms: 'all', alertId: '', source: 'canary', oldFixture: '', newFixture: '', maxCostUsd: '3', dryRun: 'false' };
  test('expands platforms the page supports and splits the cap', () => {
    const plan = buildPlan(raw);
    expect(plan.platforms).toEqual(['extension', 'android', 'ios']);
    expect(plan.capPerJob).toBe(1);
    expect(buildPlan({ ...raw, page: 'forside' }).platforms).toEqual(['extension']);
  });
  test('rejects injection attempts and nonsense', () => {
    expect(() => buildPlan({ ...raw, page: 'fravaer"; rm -rf /' })).toThrow('unknown page');
    expect(() => buildPlan({ ...raw, alertId: '1; echo' })).toThrow('numeric');
    expect(() => buildPlan({ ...raw, platforms: 'windows' })).toThrow('unknown platform');
    expect(() => buildPlan({ ...raw, maxCostUsd: '500' })).toThrow('between');
    expect(() => buildPlan({ ...raw, source: 'fixture', oldFixture: '../secret.html', newFixture: 'fixtures/a/b.html' })).toThrow('fixture mode');
  });
});
