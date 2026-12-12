#!/usr/bin/env bun
// Radar D CLI.
//
//   bun tools/radar-fixer/src/cli.ts plan     # GitHub Actions: validate the event, emit the matrix
//   bun tools/radar-fixer/src/cli.ts draft \  # one platform: inputs → model → patch → tests → draft PR
//     --platform extension --page fravaer --target-dir ../target [--alert-id 12 | --source fixture --old-fixture … --new-fixture …]
//
// Never merges, signs, releases, tags or pushes to a protected branch.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { parseArgs } from 'util';
import { exec, redact } from './exec';
import { runFixer, type FixerReport } from './fixer';
import {
  createBranchAndCommit,
  draftBranchName,
  findOpenDraft,
  openDraftPr,
  prTitle,
  pushDraftBranch,
  type GitHubDeps,
} from './github';
import { CanaryReader, installEgressGuard, loadCanaryInput, loadFixtureInput, type FixInput } from './inputs';
import { assertRequestSafe, LeakError, parseDenylist, secretValuesFromEnv, type LeakContext } from './leak-check';
import type { LlmClient } from './llm';
import { PAGE_KEYS, PLATFORMS, platformsFor, type Platform } from './pages';
import { commitMessage, jobSummary, prBody } from './report';

const env = process.env;
const SECRETS = secretValuesFromEnv(env);
const DENY = parseDenylist(env.RADAR_LEAK_DENYLIST);
const log = (msg: string) => console.log(redact(`[radar-fixer] ${msg}`, [...SECRETS, ...DENY]));

function setOutput(name: string, value: string) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  else console.log(`${name}=${value}`);
}

function summary(text: string) {
  const safe = redact(text, [...SECRETS, ...DENY]);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, safe);
  else console.log(safe);
}

const FIXTURE_RE = /^fixtures\/[a-z-]{1,40}\/[A-Za-z0-9._-]{1,80}\.html$/;
const DATE = () => new Date().toISOString().slice(0, 10);

export interface PlanInput {
  page: string;
  platforms: string;
  alertId: string;
  source: string;
  oldFixture: string;
  newFixture: string;
  maxCostUsd: string;
  dryRun: string;
}

export interface Plan {
  page: string;
  platforms: Platform[];
  alertId: number | null;
  source: 'canary' | 'fixture';
  oldFixture: string;
  newFixture: string;
  capPerJob: number;
  dryRun: boolean;
}

/** Validate untrusted workflow inputs / repository_dispatch payloads. */
export function buildPlan(raw: PlanInput): Plan {
  const page = raw.page.trim();
  if (!PAGE_KEYS.includes(page)) throw new Error(`unknown page "${page.slice(0, 40)}"`);
  const supported = platformsFor(page);
  const wanted = raw.platforms.trim() || 'all';
  let platforms: Platform[];
  if (wanted === 'all') platforms = supported;
  else {
    const list = wanted.split(',').map((s) => s.trim());
    for (const p of list) if (!PLATFORMS.includes(p as Platform)) throw new Error(`unknown platform "${p.slice(0, 20)}"`);
    platforms = supported.filter((p) => list.includes(p));
  }
  if (!platforms.length) throw new Error(`page "${page}" has no parser on the requested platform(s)`);
  const alertRaw = raw.alertId.trim();
  if (alertRaw && !/^\d{1,12}$/.test(alertRaw)) throw new Error('alert id must be numeric');
  const source = (raw.source.trim() || 'canary') as Plan['source'];
  if (source !== 'canary' && source !== 'fixture') throw new Error('source must be canary or fixture');
  if (source === 'fixture') {
    if (!FIXTURE_RE.test(raw.oldFixture.trim()) || !FIXTURE_RE.test(raw.newFixture.trim())) {
      throw new Error('fixture mode needs old_fixture and new_fixture like fixtures/<page>/<name>.html');
    }
  }
  const cap = Number(raw.maxCostUsd.trim() || '2.50');
  if (!Number.isFinite(cap) || cap <= 0 || cap > 20) throw new Error('max_cost_usd must be between 0 and 20');
  return {
    page,
    platforms,
    alertId: alertRaw ? Number(alertRaw) : null,
    source,
    oldFixture: source === 'fixture' ? raw.oldFixture.trim() : '',
    newFixture: source === 'fixture' ? raw.newFixture.trim() : '',
    // The cap is per workflow run, split evenly across the platform jobs.
    capPerJob: Math.floor((cap / platforms.length) * 100) / 100,
    dryRun: raw.dryRun.trim() === 'true',
  };
}

function planCommand() {
  // Values come in through env vars set by the workflow (never interpolated into shell).
  let raw: PlanInput = {
    page: env.RADAR_PAGE ?? '',
    platforms: env.RADAR_PLATFORMS ?? '',
    alertId: env.RADAR_ALERT_ID ?? '',
    source: env.RADAR_SOURCE ?? '',
    oldFixture: env.RADAR_OLD_FIXTURE ?? '',
    newFixture: env.RADAR_NEW_FIXTURE ?? '',
    maxCostUsd: env.RADAR_MAX_COST_USD ?? '',
    dryRun: env.RADAR_DRY_RUN ?? '',
  };
  if (env.GITHUB_EVENT_NAME === 'repository_dispatch' && env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) as { client_payload?: Record<string, unknown> };
    const p = event.client_payload ?? {};
    const s = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
    raw = {
      page: s(p.page),
      platforms: s(p.platforms),
      alertId: s(p.alert_id),
      source: 'canary', // dispatches always come from the canary
      oldFixture: '',
      newFixture: '',
      maxCostUsd: env.RADAR_DEFAULT_MAX_COST_USD ?? '',
      dryRun: '',
    };
  }
  const plan = buildPlan(raw);
  setOutput('page', plan.page);
  setOutput('matrix', JSON.stringify(plan.platforms));
  setOutput('alert_id', plan.alertId === null ? '' : String(plan.alertId));
  setOutput('source', plan.source);
  setOutput('old_fixture', plan.oldFixture);
  setOutput('new_fixture', plan.newFixture);
  setOutput('cap_per_job', String(plan.capPerJob));
  setOutput('dry_run', String(plan.dryRun));
  log(`plan: ${plan.page} on ${plan.platforms.join(', ')} (${plan.source}${plan.alertId ? `, alert ${plan.alertId}` : ''}), cap ${plan.capPerJob} USD per job${plan.dryRun ? ', dry run' : ''}`);
}

async function draftCommand(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      platform: { type: 'string' },
      page: { type: 'string' },
      source: { type: 'string', default: 'canary' },
      'alert-id': { type: 'string', default: '' },
      'old-fixture': { type: 'string', default: '' },
      'new-fixture': { type: 'string', default: '' },
      'target-dir': { type: 'string' },
      'corpus-dir': { type: 'string', default: '' },
      repo: { type: 'string', default: '' },
      base: { type: 'string', default: 'main' },
      cap: { type: 'string', default: '2.50' },
      'dry-run': { type: 'boolean', default: false },
      'allow-duplicate': { type: 'boolean', default: false },
      'no-baseline': { type: 'boolean', default: false },
      'run-url': { type: 'string', default: '' },
    },
    strict: true,
  });
  const plan = buildPlan({
    page: values.page ?? '',
    platforms: values.platform ?? '',
    alertId: values['alert-id'] ?? '',
    source: values.source ?? 'canary',
    oldFixture: values['old-fixture'] ?? '',
    newFixture: values['new-fixture'] ?? '',
    maxCostUsd: values.cap ?? '2.50',
    dryRun: String(values['dry-run']),
  });
  if (plan.platforms.length !== 1) throw new Error('draft needs exactly one --platform');
  const platform = plan.platforms[0];
  const page = plan.page;
  if (!values['target-dir']) throw new Error('--target-dir is required');
  const repoDir = resolve(values['target-dir']);
  const ctx: LeakContext = { denylist: DENY, secrets: SECRETS };
  const date = DATE();
  const token = env.RADAR_GH_TOKEN || env.GITHUB_TOKEN || '';
  const gh: GitHubDeps = { exec, repoDir, repo: values.repo ?? '', token, base: values.base ?? 'main' };

  const hosts = ['api.anthropic.com'];
  if (plan.source === 'canary') {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('canary source needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
    hosts.push(new URL(env.SUPABASE_URL).hostname);
  }
  installEgressGuard(hosts);

  if (!plan.dryRun && !values['allow-duplicate'] && token && gh.repo) {
    const existing = await findOpenDraft(gh, platform, page);
    if (existing) {
      summary(jobSummary({ report: null, page, platform, skipped: `an open radar draft already exists: ${existing}` }));
      log(`skip: open draft exists (${existing})`);
      return 0;
    }
  }

  let input: FixInput;
  const corpusDir = values['corpus-dir'] ? resolve(values['corpus-dir']) : null;
  if (plan.source === 'canary') {
    const reader = new CanaryReader(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);
    input = await loadCanaryInput({ reader, page, alertId: plan.alertId, ctx, corpusDir });
  } else {
    if (!corpusDir) throw new Error('fixture source needs --corpus-dir');
    input = loadFixtureInput({ corpusDir, page, oldFixture: plan.oldFixture, newFixture: plan.newFixture, ctx });
  }
  log(`input: ${input.source}, old ${input.oldStructure.text.length} chars, new ${input.newStructure.text.length} chars, ${input.goldens.length} golden(s)`);

  let llm: LlmClient | null = null;
  if (!plan.dryRun) {
    if (!env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');
    const { createAnthropicClient } = await import('./claude');
    llm = createAnthropicClient(env.ANTHROPIC_API_KEY);
  }

  const report: FixerReport = await runFixer({
    platform, input, repoDir, capUsd: plan.capPerJob, ctx, date, llm, exec, log,
    runBaseline: !values['no-baseline'],
  });

  let prUrl: string | null = null;
  if (report.outcome === 'pr_ready' && !plan.dryRun) {
    if (!token || !gh.repo) throw new Error('a PR token (RADAR_GH_TOKEN or GITHUB_TOKEN) and --repo are required to open the PR');
    const body = prBody({ report, input, date, runUrl: values['run-url'] || undefined });
    assertRequestSafe(body, ctx); // the PR may be public: same gate as the API request
    const runSuffix = env.GITHUB_RUN_ID ? `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? '1'}` : String(Date.now());
    const branch = draftBranchName(platform, page, date, runSuffix);
    await createBranchAndCommit(gh, branch, commitMessage(report, date));
    await pushDraftBranch(gh, branch);
    const dir = mkdtempSync(join(tmpdir(), 'radar-pr-'));
    try {
      const bodyFile = join(dir, 'body.md');
      writeFileSync(bodyFile, body);
      prUrl = await openDraftPr(gh, { branch, title: prTitle(page, date), bodyFile });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    log(`draft PR: ${prUrl}`);
  }

  summary(jobSummary({ report, page, platform, prUrl }));
  log(`${report.outcome}: ${report.message} (cost $${report.costUsd.toFixed(3)})`);
  if (report.outcome === 'model_declined') console.log(`::notice title=Radar D (${platform})::${report.message.replace(/\n/g, ' ').slice(0, 300)}`);
  return ['pr_ready', 'model_declined', 'dry_run'].includes(report.outcome) ? 0 : 1;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'plan') {
      planCommand();
      process.exit(0);
    }
    if (command === 'draft') process.exit(await draftCommand(rest));
    console.error('usage: cli.ts plan | draft --platform <p> --page <key> --target-dir <dir> [options]');
    process.exit(2);
  } catch (err) {
    const message = err instanceof LeakError ? err.message : err instanceof Error ? err.message : String(err);
    const safe = redact(message, [...SECRETS, ...DENY]);
    console.error(`[radar-fixer] error: ${safe}`);
    summary(jobSummary({ report: null, page: env.RADAR_PAGE ?? '?', platform: '?', error: safe }));
    process.exit(1);
  }
}

if (import.meta.main) await main();
