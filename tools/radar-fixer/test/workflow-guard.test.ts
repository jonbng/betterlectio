// Static guards: the fixer never merges, releases, force-pushes or touches
// main, and untrusted workflow input never reaches a shell unvalidated.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { buildPlan } from '../src/cli';
import { assertDraftBranch, draftBranchName, prTitle } from '../src/github';
import { DEFAULT_TARGETS, resolveBase } from '../src/pages';

const root = join(import.meta.dir, '..');
const workflow = readFileSync(join(root, '../../.github/workflows/radar-fixer.yml'), 'utf8');
const buildYml = readFileSync(join(root, '../../.github/workflows/build.yml'), 'utf8');

interface Step { name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown> }
interface Job { needs?: string | string[]; if?: string; environment?: string; permissions?: unknown; env?: Record<string, string>; steps: Step[]; strategy?: unknown }
const wf = Bun.YAML.parse(workflow) as { permissions: unknown; jobs: Record<string, Job> };
const build = Bun.YAML.parse(buildYml) as { jobs: Record<string, Job> };
const text = (v: unknown) => JSON.stringify(v ?? '');
const stepNamed = (job: Job, re: RegExp) => {
  const step = job.steps.find((s) => re.test(s.name ?? ''));
  if (!step) throw new Error(`no step matching ${re}`);
  return step;
};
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
  test('every checkout leaves no credentials behind', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      for (const step of job.steps.filter((s) => s.uses?.startsWith('actions/checkout@'))) {
        expect(`${name}: ${step.with?.['persist-credentials']}`).toBe(`${name}: false`);
      }
    }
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

describe('C5: draft and publish are separate jobs', () => {
  const { plan, draft, publish } = wf.jobs;

  test('three jobs: plan → draft → publish, both later jobs gated by the radar environment', () => {
    expect(Object.keys(wf.jobs).sort()).toEqual(['draft', 'plan', 'publish']);
    expect(draft.needs).toBe('plan');
    expect(publish.needs).toEqual(['plan', 'draft']);
    expect(draft.environment).toBe('radar');
    expect(publish.environment).toBe('radar');
    expect(plan.environment).toBeUndefined();
  });

  test('the draft job has no token permissions and no repository write token anywhere', () => {
    expect(draft.permissions).toEqual({});
    const all = text(draft);
    expect(all).not.toContain('secrets.RADAR_GH_TOKEN');
    expect(all).not.toContain('GITHUB_TOKEN');
    expect(all).not.toMatch(/contents: write|pull-requests: write/);
  });

  test('in the draft job secrets appear only in steps that run no target code', () => {
    const allowed = /^(Check out target|Read anonymized input|Stage model key and denylist)$/;
    for (const step of draft.steps) {
      if (text(step).includes('secrets.')) expect(step.name ?? '').toMatch(allowed);
    }
    // The Supabase credentials only in the input step, which runs before any target install.
    const supabaseSteps = draft.steps.filter((s) => /SUPABASE/.test(text(s.env)));
    expect(supabaseSteps.map((s) => s.name)).toEqual(['Read anonymized input']);
    const order = draft.steps.map((s) => s.name ?? s.uses ?? '');
    expect(order.indexOf('Read anonymized input')).toBeLessThan(order.indexOf('Install target dependencies (extension)'));
    // The step that runs the tests has no secret in its environment at all.
    const draftStep = stepNamed(draft, /^Draft fix/);
    expect(text(draftStep.env)).not.toContain('secrets.');
    expect(draftStep.run).toContain('--anthropic-key-file');
    expect(draftStep.run).toContain('--denylist-file');
    expect(draftStep.run).toContain('--input-file');
    expect(draftStep.run).not.toContain('--repo');
  });

  test('the service-role key is passed only when the owner opts in; the narrow RPC is the default', () => {
    const input = stepNamed(draft, /^Read anonymized input$/);
    expect(input.env?.RADAR_SUPABASE_READ_MODE).toBe("${{ vars.RADAR_SUPABASE_READ_MODE || 'rpc' }}");
    expect(input.env?.SUPABASE_SERVICE_ROLE_KEY).toBe("${{ vars.RADAR_SUPABASE_READ_MODE == 'service_role' && secrets.RADAR_SUPABASE_SERVICE_ROLE_KEY || '' }}");
  });

  test('staged secrets are removed even when the draft fails, and the Gradle cache is read-only', () => {
    const cleanup = stepNamed(draft, /^Remove staged secrets$/);
    expect(cleanup.if).toBe('always()');
    expect(cleanup.run).toContain('radar-secrets');
    const gradle = draft.steps.find((s) => s.uses?.startsWith('gradle/actions/setup-gradle'))!;
    expect(gradle.with?.['cache-read-only']).toBe(true);
  });

  test('the publish job runs no target code: no install, test or build in the target checkout', () => {
    const all = text(publish.steps);
    expect(all).not.toMatch(/working-directory":"target|cd target|gradlew|bun test|bun run|xcodebuild|setup-java|setup-gradle/);
    expect(all).not.toContain('ANTHROPIC');
    expect(all).not.toContain('SUPABASE');
    const pub = stepNamed(publish, /^Publish draft PR$/);
    expect(pub.run).toContain('cli.ts publish');
    expect(pub.run).toContain('--bundle radar-in/draft.json');
  });

  test('only the publish job can write, and it does not run for dry runs or cancelled runs', () => {
    expect(publish.permissions).toEqual({ contents: 'write', 'pull-requests': 'write', issues: 'write' });
    expect(publish.if).toContain('!cancelled()');
    expect(publish.if).toContain("needs.plan.outputs.dry_run != 'true'");
    expect(plan.permissions).toEqual({ contents: 'read' });
  });
});

describe('C6: per-platform base and checkout ref', () => {
  test('the iOS base is never main', () => {
    expect(DEFAULT_TARGETS.ios.base).toBe('release/ios-next');
    expect(DEFAULT_TARGETS.ios.base).not.toBe('main');
    expect(() => resolveBase('ios', 'main')).toThrow();
  });

  test('no checkout ref or PR base is hard-coded to main; both come from the plan', () => {
    expect(workflow).not.toMatch(/ref:\s*main\b/);
    expect(workflow).not.toMatch(/--base\s+main\b/);
    for (const name of ['draft', 'publish'] as const) {
      const job = wf.jobs[name];
      expect(job.env?.TARGET_BASE).toBe('${{ fromJSON(needs.plan.outputs.targets)[matrix.platform].base }}');
      const checkout = stepNamed(job, /^Check out target$/);
      expect(checkout.with?.ref).toBe('${{ env.TARGET_BASE }}');
    }
    expect(stepNamed(wf.jobs.draft, /^Draft fix/).run).toContain('--base "$TARGET_BASE"');
    expect(stepNamed(wf.jobs.publish, /^Publish draft PR$/).run).toContain('--base "$TARGET_BASE"');
  });

  test('the plan job receives every base/repo override so the CLI can validate them', () => {
    const env = stepNamed(wf.jobs.plan, /^Validate inputs/).env ?? {};
    for (const k of ['RADAR_EXTENSION_BASE', 'RADAR_ANDROID_BASE', 'RADAR_IOS_BASE', 'RADAR_ANDROID_REPO', 'RADAR_IOS_REPO']) {
      expect(env[k]).toBe(`\${{ vars.${k} }}`);
    }
  });
});

describe('T21: the plan job checks the allowlist against each target', () => {
  test('checks out each planned target at its base and runs check-paths', () => {
    const plan = wf.jobs.plan;
    for (const p of ['extension', 'android', 'ios']) {
      const step = stepNamed(plan, new RegExp(`^Check out ${p} target$`));
      expect(step.with?.ref).toBe(`\${{ steps.plan.outputs.${p}_base }}`);
      expect(step.with?.path).toBe(`targets/${p}`);
    }
    expect(stepNamed(plan, /^Verify the parser allowlist/).run).toContain('cli.ts check-paths --platform "$platform" --target-dir "targets/$platform"');
  });
});

describe('extension CI (build.yml)', () => {
  test('T8: a Deno job runs the edge-function tests with a pinned Deno version', () => {
    const deno = build.jobs['deno-tests'];
    expect(deno).toBeDefined();
    const setup = deno.steps.find((s) => s.uses?.startsWith('denoland/setup-deno@'))!;
    expect(String(setup.with?.['deno-version'])).toMatch(/^\d+\.\d+\.\d+$/);
    const run = deno.steps.find((s) => s.run?.includes('deno test'))!;
    expect(run.run).toContain('supabase/functions/');
    expect(text(deno)).not.toContain('secrets.');
    expect(deno.permissions).toEqual({ contents: 'read' });
  });

  test('T20: the bun suite is pinned by the preload, and parsers also run under Pacific/Kiritimati', () => {
    const bunfig = readFileSync(join(root, '../../bunfig.toml'), 'utf8');
    expect(bunfig).toMatch(/preload\s*=\s*\[\s*"\.\/tools\/test-setup\/tz\.ts"\s*\]/);
    const extreme = stepNamed(build.jobs.build, /Pacific\/Kiritimati/);
    expect(extreme.env?.BL_TEST_TZ).toBe('Pacific/Kiritimati');
    expect(extreme.run).toContain('./tools/corpus');
    expect(extreme.run).toContain('bun test');
  });
});
