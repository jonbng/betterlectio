#!/usr/bin/env bun
// Radar D CLI. The workflow runs these as separate steps and jobs so that no
// step that executes model-written code holds a write token, the Supabase key
// or the model key in its environment (C5):
//
//   plan         # plan job: validate the event, emit matrix + per-platform repo/base
//   check-paths  # plan job: every allowlisted parser path exists in a target checkout
//   input        # draft job, before target code: read anonymized input → input.json
//   draft        # draft job: model → patch → target tests → verified bundle (no push)
//   publish      # publish job, no target code: re-validate bundle → commit → push → draft PR
//
// Never merges, signs, releases, tags or pushes to a protected branch.
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs } from 'util';
import { BUNDLE_FILE, parseBundle, serializeBundle } from './bundle';
import { parseReadMode, RpcCanaryReader } from './canary-rpc';
import { exec, redact } from './exec';
import { buildDraftBundle, runFixer, type FixerReport } from './fixer';
import { publishDraft, type GitHubDeps } from './github';
import { CanaryReader, installEgressGuard, loadCanaryInput, loadFixtureInput, type FixInput } from './inputs';
import { LeakError, parseDenylist, secretValuesFromEnv, type LeakContext } from './leak-check';
import type { LlmClient } from './llm';
import { getPage, missingPlatformPaths, PAGE_KEYS, PLATFORMS, platformsFor, resolveBase, resolveRepo, type Platform } from './pages';
import { headSha } from './patch';
import { jobSummary } from './report';

const env = process.env;
// Mutable: secrets read from files (draft step) are added at runtime.
const SECRETS: string[] = [...secretValuesFromEnv(env), ...[env.RADAR_SUPABASE_READ_TOKEN].filter((v): v is string => !!v && v.length >= 8)];
const DENY: string[] = parseDenylist(env.RADAR_LEAK_DENYLIST);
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

export type Targets = Partial<Record<Platform, { repo: string; base: string }>>;

/**
 * Per-platform target repository and base branch (C6). Overrides come from
 * repository variables; defaults and the "iOS never targets main" rule live in
 * pages.ts.
 */
export function resolveTargets(platforms: Platform[], vars: Record<string, string | undefined>): Targets {
  const out: Targets = {};
  for (const p of platforms) {
    const key = p.toUpperCase();
    out[p] = { repo: resolveRepo(p, vars[`RADAR_${key}_REPO`], vars.GITHUB_REPOSITORY), base: resolveBase(p, vars[`RADAR_${key}_BASE`]) };
  }
  return out;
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
  const targets = resolveTargets(plan.platforms, env);
  setOutput('page', plan.page);
  setOutput('matrix', JSON.stringify(plan.platforms));
  setOutput('targets', JSON.stringify(targets));
  for (const p of PLATFORMS) {
    setOutput(`${p}_repo`, targets[p]?.repo ?? '');
    setOutput(`${p}_base`, targets[p]?.base ?? '');
  }
  setOutput('alert_id', plan.alertId === null ? '' : String(plan.alertId));
  setOutput('source', plan.source);
  setOutput('old_fixture', plan.oldFixture);
  setOutput('new_fixture', plan.newFixture);
  setOutput('cap_per_job', String(plan.capPerJob));
  setOutput('dry_run', String(plan.dryRun));
  const where = plan.platforms.map((p) => `${p} → ${targets[p]!.repo}@${targets[p]!.base}`).join(', ');
  log(`plan: ${plan.page} on ${where} (${plan.source}${plan.alertId ? `, alert ${plan.alertId}` : ''}), cap ${plan.capPerJob} USD per job${plan.dryRun ? ', dry run' : ''}`);
}

/** T21: fail loudly when a target repo renamed or removed an allowlisted parser file. */
function checkPathsCommand(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { platform: { type: 'string' }, 'target-dir': { type: 'string' } }, strict: true });
  const platform = values.platform as Platform;
  if (!PLATFORMS.includes(platform)) throw new Error('--platform must be extension, android or ios');
  if (!values['target-dir']) throw new Error('--target-dir is required');
  const missing = missingPlatformPaths(platform, resolve(values['target-dir']));
  if (missing.length) {
    for (const m of missing) console.log(`::error title=Radar D allowlist (${platform})::${m} is listed in tools/radar-fixer/src/pages.ts but missing in the target checkout`);
    return 1;
  }
  log(`${platform}: every allowlisted parser path exists`);
  return 0;
}

function ctxNow(): LeakContext {
  return { denylist: DENY, secrets: SECRETS };
}

/** Read a staged secret file and delete it at once, so code run later in this step never finds it. */
function takeSecretFile(path: string | undefined): string | null {
  if (!path) return null;
  if (!existsSync(path)) throw new Error('a secret file named on the command line does not exist');
  try {
    return readFileSync(path, 'utf8');
  } finally {
    unlinkSync(path);
  }
}

async function readInput(opts: { page: string; source: 'canary' | 'fixture'; alertId: number | null; oldFixture: string; newFixture: string; corpusDir: string | null }): Promise<FixInput> {
  const ctx = ctxNow();
  if (opts.source === 'fixture') {
    if (!opts.corpusDir) throw new Error('fixture source needs --corpus-dir');
    return loadFixtureInput({ corpusDir: opts.corpusDir, page: opts.page, oldFixture: opts.oldFixture, newFixture: opts.newFixture, ctx });
  }
  if (!env.SUPABASE_URL) throw new Error('canary source needs SUPABASE_URL');
  const mode = parseReadMode(env.RADAR_SUPABASE_READ_MODE);
  installEgressGuard([new URL(env.SUPABASE_URL).hostname]);
  let reader: CanaryReader;
  if (mode === 'rpc') {
    reader = new RpcCanaryReader(env.SUPABASE_URL, { apiKey: env.RADAR_SUPABASE_ANON_KEY ?? '', token: env.RADAR_SUPABASE_READ_TOKEN ?? '' }, opts.page, opts.alertId);
  } else {
    if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('service_role read mode needs SUPABASE_SERVICE_ROLE_KEY');
    reader = new CanaryReader(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  }
  log(`canary read mode: ${mode}`);
  return loadCanaryInput({ reader, page: opts.page, alertId: opts.alertId, ctx, corpusDir: opts.corpusDir });
}

const SOURCE_OPTIONS = {
  platform: { type: 'string' },
  page: { type: 'string' },
  source: { type: 'string', default: 'canary' },
  'alert-id': { type: 'string', default: '' },
  'old-fixture': { type: 'string', default: '' },
  'new-fixture': { type: 'string', default: '' },
  'corpus-dir': { type: 'string', default: '' },
  cap: { type: 'string', default: '2.50' },
  'dry-run': { type: 'boolean', default: false },
} as const;

function planFromArgs(values: Record<string, string | boolean | undefined>): Plan {
  return buildPlan({
    page: String(values.page ?? ''),
    platforms: String(values.platform ?? ''),
    alertId: String(values['alert-id'] ?? ''),
    source: String(values.source ?? 'canary'),
    oldFixture: String(values['old-fixture'] ?? ''),
    newFixture: String(values['new-fixture'] ?? ''),
    maxCostUsd: String(values.cap ?? '2.50'),
    dryRun: String(values['dry-run'] ?? false),
  });
}

/** Validate a staged input.json (written by the `input` step of the same job). */
export function parseInputFile(raw: string, page: string): FixInput {
  const v = JSON.parse(raw) as FixInput;
  const block = (b: unknown) => !!b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' && typeof (b as { label?: unknown }).label === 'string';
  if (!v || v.page !== page) throw new Error('input file is for another page');
  if (v.source !== 'canary' && v.source !== 'fixture') throw new Error('input file has an invalid source');
  if (!block(v.oldStructure) || !block(v.newStructure) || !block(v.structureDiff)) throw new Error('input file is malformed');
  if (!Array.isArray(v.provenance) || !Array.isArray(v.goldens) || !Array.isArray(v.notes)) throw new Error('input file is malformed');
  return v;
}

async function inputCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { ...SOURCE_OPTIONS, out: { type: 'string' } }, strict: true });
  const plan = planFromArgs(values);
  if (!values.out) throw new Error('--out is required');
  const input = await readInput({
    page: plan.page,
    source: plan.source,
    alertId: plan.alertId,
    oldFixture: plan.oldFixture,
    newFixture: plan.newFixture,
    corpusDir: values['corpus-dir'] ? resolve(values['corpus-dir']) : null,
  });
  writeFileSync(values.out, JSON.stringify(input), { mode: 0o600 });
  log(`input: ${input.source}, old ${input.oldStructure.text.length} chars, new ${input.newStructure.text.length} chars, ${input.goldens.length} golden(s)`);
  return 0;
}

async function draftCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...SOURCE_OPTIONS,
      'input-file': { type: 'string', default: '' },
      'target-dir': { type: 'string' },
      'out-dir': { type: 'string', default: '' },
      base: { type: 'string', default: '' },
      'anthropic-key-file': { type: 'string', default: '' },
      'denylist-file': { type: 'string', default: '' },
      'no-baseline': { type: 'boolean', default: false },
      'run-url': { type: 'string', default: '' },
    },
    strict: true,
  });
  // Secrets staged as files are read and deleted before anything else runs.
  const keyFromFile = takeSecretFile(values['anthropic-key-file'] || undefined)?.trim() || null;
  const denyFromFile = takeSecretFile(values['denylist-file'] || undefined);
  if (keyFromFile && keyFromFile.length >= 8) SECRETS.push(keyFromFile);
  if (denyFromFile) for (const t of parseDenylist(denyFromFile)) if (!DENY.includes(t)) DENY.push(t);

  const plan = planFromArgs(values);
  if (plan.platforms.length !== 1) throw new Error('draft needs exactly one --platform');
  const platform = plan.platforms[0];
  const page = plan.page;
  const base = resolveBase(platform, values.base);
  if (!values['target-dir']) throw new Error('--target-dir is required');
  const repoDir = resolve(values['target-dir']);
  const ctx = ctxNow();
  const date = DATE();

  let input: FixInput;
  if (values['input-file']) {
    input = parseInputFile(readFileSync(values['input-file'], 'utf8'), page);
  } else {
    // Local convenience only; the workflow always stages input.json first.
    input = await readInput({
      page, source: plan.source, alertId: plan.alertId, oldFixture: plan.oldFixture, newFixture: plan.newFixture,
      corpusDir: values['corpus-dir'] ? resolve(values['corpus-dir']) : null,
    });
  }
  installEgressGuard(['api.anthropic.com']);
  log(`input: ${input.source}, old ${input.oldStructure.text.length} chars, new ${input.newStructure.text.length} chars, ${input.goldens.length} golden(s)`);

  let llm: LlmClient | null = null;
  if (!plan.dryRun) {
    const key = keyFromFile || env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('no Anthropic key (--anthropic-key-file or ANTHROPIC_API_KEY)');
    const { createAnthropicClient } = await import('./claude');
    llm = createAnthropicClient(key);
  }

  const baseSha = await headSha(exec, repoDir);
  const report: FixerReport = await runFixer({
    platform, input, repoDir, capUsd: plan.capPerJob, ctx, date, llm, exec, log,
    runBaseline: !values['no-baseline'],
  });

  let note: string | null = null;
  if (report.outcome === 'pr_ready' && !plan.dryRun) {
    if (!values['out-dir']) throw new Error('--out-dir is required to hand the draft to the publish job');
    const bundle = await buildDraftBundle({ exec, repoDir, report, input, ctx, date, base, baseSha, runUrl: values['run-url'] || undefined });
    mkdirSync(values['out-dir'], { recursive: true });
    writeFileSync(join(values['out-dir'], BUNDLE_FILE), serializeBundle(bundle));
    note = `verified draft for ${bundle.changedFiles.join(', ')} handed to the publish job`;
    log(note);
  }

  summary(jobSummary({ report, page, platform, skipped: note }));
  log(`${report.outcome}: ${report.message} (cost $${report.costUsd.toFixed(3)})`);
  if (report.outcome === 'model_declined') console.log(`::notice title=Radar D (${platform})::${report.message.replace(/\n/g, ' ').slice(0, 300)}`);
  return ['pr_ready', 'model_declined', 'dry_run'].includes(report.outcome) ? 0 : 1;
}

async function publishCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      platform: { type: 'string' },
      page: { type: 'string' },
      'target-dir': { type: 'string' },
      bundle: { type: 'string' },
      repo: { type: 'string', default: '' },
      base: { type: 'string', default: '' },
      'allow-duplicate': { type: 'boolean', default: false },
    },
    strict: true,
  });
  installEgressGuard([]); // git and gh run as child processes; this process fetches nothing
  const platform = values.platform as Platform;
  if (!PLATFORMS.includes(platform)) throw new Error('--platform must be extension, android or ios');
  const page = String(values.page ?? '');
  getPage(page);
  const base = resolveBase(platform, values.base);
  if (!values['target-dir'] || !values.bundle) throw new Error('--target-dir and --bundle are required');
  if (!existsSync(values.bundle)) {
    summary(jobSummary({ report: null, page, platform, skipped: 'the draft job produced no bundle (declined, failed or dry run)' }));
    log('no bundle: nothing to publish');
    return 0;
  }
  const bundle = parseBundle(readFileSync(values.bundle, 'utf8'), { platform, page, base });
  const token = env.RADAR_GH_TOKEN || env.GITHUB_TOKEN || '';
  const gh: GitHubDeps = { exec, repoDir: resolve(values['target-dir']), repo: values.repo ?? '', token, base };
  const runSuffix = env.GITHUB_RUN_ID ? `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? '1'}` : String(Date.now());
  const result = await publishDraft({ gh, bundle, ctx: ctxNow(), branchSuffix: runSuffix, allowDuplicate: values['allow-duplicate'], log });
  if (result.status === 'skipped') {
    summary(jobSummary({ report: null, page, platform, skipped: result.reason }));
    log(`skip: ${result.reason}`);
    return 0;
  }
  summary(jobSummary({ report: null, page, platform, prUrl: result.prUrl }));
  log(`draft PR: ${result.prUrl}`);
  return 0;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'plan') {
      planCommand();
      process.exit(0);
    }
    if (command === 'check-paths') process.exit(checkPathsCommand(rest));
    if (command === 'input') process.exit(await inputCommand(rest));
    if (command === 'draft') process.exit(await draftCommand(rest));
    if (command === 'publish') process.exit(await publishCommand(rest));
    console.error('usage: cli.ts plan | check-paths | input | draft | publish [options] (see tools/radar-fixer/README.md)');
    process.exit(2);
  } catch (err) {
    const message = err instanceof LeakError ? err.message : err instanceof Error ? err.message : String(err);
    const safe = redact(message, [...SECRETS, ...DENY]);
    console.error(`[radar-fixer] error: ${safe}`);
    summary(jobSummary({ report: null, page: env.RADAR_PAGE ?? '?', platform: env.PLATFORM ?? '?', error: safe }));
    process.exit(1);
  }
}

if (import.meta.main) await main();
