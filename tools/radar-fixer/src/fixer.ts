// Orchestrator: inputs → leak gate → model (≤ 2 attempts, cost-capped) →
// apply → tests. Leaves the patch applied in the working tree on success.
// buildDraftBundle() then re-verifies the working tree (C4) and exports the
// diff plus PR text for the publish job, which alone holds a write token.
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { BUNDLE_VERSION, type DraftBundle } from './bundle';
import { budgetMaxTokens, costOf, DEFAULT_MAX_OUTPUT_TOKENS } from './cost';
import type { Exec } from './exec';
import type { FixInput } from './inputs';
import { assertRequestSafe, checkSource, sanitizeTestOutput, type LeakContext } from './leak-check';
import type { LlmClient } from './llm';
import { editablePaths, getTarget, type Platform } from './pages';
import { applyPatches, assertOnlyEditableChanges, exportPatch, PatchError, resetWorkingTree, splitCombinedPatch, type ApplyResult } from './patch';
import { buildRequestParams, MODEL, type PreviousAttempt, type SourceFile } from './prompt';
import { commitMessage, prBody } from './report';
import { OutputError, parseFixOutput, type FixOutput } from './schema';
import { runPlatformTests, type TestResult } from './tests';

export const MAX_ATTEMPTS = 2;

export interface AttemptRecord {
  n: number;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number;
  result: 'refused' | 'truncated' | 'invalid_output' | 'model_outcome' | 'patch_failed' | 'tests_failed' | 'ok' | 'over_budget';
  detail: string;
}

export type FixerOutcome =
  | 'pr_ready' // patch applied (tests passed, not run, or still failing after the last attempt)
  | 'model_declined' // field_removed / needs_human / no_change_needed
  | 'no_patch' // attempts exhausted without an applicable patch
  | 'refused'
  | 'over_budget'
  | 'dry_run';

export interface FixerReport {
  outcome: FixerOutcome;
  page: string;
  platform: Platform;
  attempts: AttemptRecord[];
  costUsd: number;
  output: FixOutput | null;
  applied: ApplyResult | null;
  baselineTests: TestResult | null;
  tests: TestResult | null;
  /** Leak-checked tail of the final test output, or null when withheld. */
  testOutputForPr: string | null;
  requestChars: number;
  message: string;
}

export interface FixerOptions {
  platform: Platform;
  input: FixInput;
  repoDir: string;
  capUsd: number;
  ctx: LeakContext;
  date: string;
  /** null = dry run: build + leak-check the request, never call the API. */
  llm: LlmClient | null;
  exec: Exec;
  runBaseline?: boolean;
  maxAttempts?: number;
  log?: (msg: string) => void;
}

export function readSources(repoDir: string, page: string, platform: Platform, ctx: LeakContext): SourceFile[] {
  const target = getTarget(page, platform);
  const out: SourceFile[] = [];
  for (const path of [...target.files, ...(target.removeOnlyFiles ?? [])]) {
    const abs = join(repoDir, path);
    if (!existsSync(abs)) {
      if (target.files.includes(path)) throw new Error(`parser file missing in target checkout: ${path}`);
      continue; // optional remove-only file (e.g. corpus not merged yet)
    }
    const content = readFileSync(abs, 'utf8');
    checkSource(content, ctx, `source:${path}`);
    out.push({ path, content });
  }
  return out;
}

/** What the leak gate inspects: every string that leaves the process. */
export function requestText(params: ReturnType<typeof buildRequestParams>): string {
  return JSON.stringify({ system: params.system, messages: params.messages, output_config: params.output_config });
}

export async function runFixer(opts: FixerOptions): Promise<FixerReport> {
  const log = opts.log ?? (() => {});
  const { platform, input, repoDir, ctx } = opts;
  const maxAttempts = Math.min(opts.maxAttempts ?? MAX_ATTEMPTS, MAX_ATTEMPTS);
  const editable = editablePaths(input.page, platform);
  const removeOnly = getTarget(input.page, platform).removeOnlyFiles ?? [];
  const sources = readSources(repoDir, input.page, platform, ctx);

  const report: FixerReport = {
    outcome: 'no_patch',
    page: input.page,
    platform,
    attempts: [],
    costUsd: 0,
    output: null,
    applied: null,
    baselineTests: null,
    tests: null,
    testOutputForPr: null,
    requestChars: 0,
    message: '',
  };

  if (!opts.llm) {
    const params = buildRequestParams({ input, platform, sources, date: opts.date, maxTokens: DEFAULT_MAX_OUTPUT_TOKENS });
    const text = requestText(params);
    assertRequestSafe(text, ctx);
    report.requestChars = text.length;
    report.outcome = 'dry_run';
    report.message = `dry run: request built and leak-checked (${text.length} characters, ~${Math.round(text.length / 3.5)} tokens); no API call made`;
    return report;
  }

  if (opts.runBaseline !== false) {
    log('running baseline tests (before any change)');
    report.baselineTests = await runPlatformTests(opts.exec, platform, repoDir);
    log(`baseline: ${report.baselineTests.status} ${report.baselineTests.summary}`);
  }
  const baselineNote = report.baselineTests && report.baselineTests.status !== 'not_run'
    ? `Baseline before your change: ${report.baselineTests.status}${report.baselineTests.summary ? ` (${report.baselineTests.summary})` : ''}.`
    : '';

  let previous: PreviousAttempt | null = null;
  for (let n = 1; n <= maxAttempts; n++) {
    const record: AttemptRecord = { n, model: null, inputTokens: null, outputTokens: null, costUsd: 0, result: 'invalid_output', detail: '' };
    report.attempts.push(record);

    const draftParams = buildRequestParams({ input, platform, sources, date: opts.date, previous, maxTokens: DEFAULT_MAX_OUTPUT_TOKENS });
    const text = requestText(draftParams);
    // The gate: every attempt, on the exact content about to be sent.
    assertRequestSafe(text, ctx);
    report.requestChars = Math.max(report.requestChars, text.length);

    const inputTokens = await opts.llm.countTokens(draftParams);
    record.inputTokens = inputTokens;
    const maxTokens = budgetMaxTokens({ model: MODEL, inputTokens, spentUsd: report.costUsd, capUsd: opts.capUsd });
    if (maxTokens === null) {
      record.result = 'over_budget';
      record.detail = `attempt would exceed the ${opts.capUsd} USD cap (${inputTokens} input tokens, ${report.costUsd.toFixed(3)} USD spent)`;
      report.outcome = report.applied ? report.outcome : 'over_budget';
      report.message = record.detail;
      break;
    }
    const params = { ...draftParams, max_tokens: maxTokens };
    log(`attempt ${n}: ${inputTokens} input tokens, max_tokens ${maxTokens}`);

    const result = await opts.llm.generate(params);
    record.model = result.model;
    record.outputTokens = result.usage.output_tokens;
    record.costUsd = costOf(result.model, result.usage);
    report.costUsd += record.costUsd;

    if (result.stopReason === 'refusal') {
      record.result = 'refused';
      record.detail = `model declined (category ${result.refusalCategory ?? 'unknown'})`;
      report.outcome = 'refused';
      report.message = record.detail;
      break;
    }
    if (result.stopReason === 'max_tokens') {
      record.result = 'truncated';
      record.detail = 'output hit max_tokens before the JSON was complete';
      previous = { files: [], failure: 'Your previous answer was cut off at the output limit. Be more concise: smaller diffs, shorter rationale.' };
      continue;
    }

    let output: FixOutput;
    try {
      output = parseFixOutput(result.text, editable);
    } catch (err) {
      if (!(err instanceof OutputError)) throw err;
      record.result = 'invalid_output';
      record.detail = err.message;
      previous = { files: [], failure: `Your previous answer was rejected by validation: ${err.message}.` };
      continue;
    }
    report.output = output;

    if (output.outcome !== 'patch') {
      record.result = 'model_outcome';
      record.detail = output.outcome;
      report.outcome = 'model_declined';
      report.message = `model answered ${output.outcome}: ${output.summary}`;
      break;
    }

    try {
      report.applied = await applyPatches({ exec: opts.exec, repoDir, files: output.files, editable, removeOnly });
    } catch (err) {
      if (!(err instanceof PatchError)) throw err;
      await resetWorkingTree(opts.exec, repoDir);
      record.result = 'patch_failed';
      record.detail = err.message.slice(0, 2000);
      previous = { files: output.files, failure: `The diff did not apply: ${record.detail}` };
      continue;
    }

    report.tests = await runPlatformTests(opts.exec, platform, repoDir);
    const sanitized = report.tests.outputTail ? sanitizeTestOutput(report.tests.outputTail, ctx) : null;
    report.testOutputForPr = sanitized;
    log(`attempt ${n}: tests ${report.tests.status} ${report.tests.summary}`);

    if (report.tests.status === 'passed' || report.tests.status === 'not_run') {
      record.result = 'ok';
      record.detail = `tests ${report.tests.status}`;
      report.outcome = 'pr_ready';
      report.message = `patch applied; tests ${report.tests.status}`;
      break;
    }

    record.result = 'tests_failed';
    record.detail = `tests ${report.tests.status}${report.tests.summary ? ` (${report.tests.summary})` : ''}`;
    if (n < maxAttempts) {
      await resetWorkingTree(opts.exec, repoDir);
      report.applied = null;
      previous = {
        files: output.files,
        failure: [
          `The diff applied but tests ${report.tests.status}${report.tests.summary ? ` (${report.tests.summary})` : ''}. ${baselineNote}`,
          sanitized ? `Test output (last lines):\n${sanitized}` : 'Test output withheld by the leak check.',
        ].join('\n'),
      };
      continue;
    }
    // Last attempt: keep the patch so a human can look at it, flagged as failing.
    report.outcome = 'pr_ready';
    report.message = `patch applied but tests ${report.tests.status} after ${n} attempts`;
  }

  if (report.outcome === 'no_patch' && !report.message) {
    report.message = `no applicable patch after ${report.attempts.length} attempt(s)`;
  }
  return report;
}

/**
 * Turn a pr_ready run into the publish job's input. Runs after the target's
 * tests, so the checkout is untrusted: the working tree is re-diffed against
 * the base commit and anything outside the page's allowlist (a planted
 * `.github/workflows/*.yml`, a touched package.json, a commit made by the
 * test run) refuses the whole draft (C4). Only the allowlisted diff leaves.
 */
export async function buildDraftBundle(opts: {
  exec: Exec;
  repoDir: string;
  report: FixerReport;
  input: FixInput;
  ctx: LeakContext;
  date: string;
  base: string;
  baseSha: string;
  runUrl?: string;
}): Promise<DraftBundle> {
  const { exec, repoDir, report } = opts;
  if (report.outcome !== 'pr_ready' || !report.output) throw new Error(`nothing to publish (outcome ${report.outcome})`);
  const editable = editablePaths(report.page, report.platform);
  const changed = await assertOnlyEditableChanges(exec, repoDir, editable, opts.baseSha);
  const patch = await exportPatch(exec, repoDir, changed, opts.baseSha);
  const sections = splitCombinedPatch(patch, editable); // same check the publish job runs
  if (sections.length !== changed.length) throw new PatchError('exported patch does not cover exactly the changed files');
  const body = prBody({ report, input: opts.input, date: opts.date, runUrl: opts.runUrl });
  const message = commitMessage(report, opts.date);
  // The PR may be public: same gate as the API request.
  assertRequestSafe(body, opts.ctx);
  assertRequestSafe(message, opts.ctx);
  assertRequestSafe(patch, opts.ctx);
  return {
    v: BUNDLE_VERSION,
    platform: report.platform,
    page: report.page,
    date: opts.date,
    base: opts.base,
    baseSha: opts.baseSha,
    patch,
    changedFiles: changed,
    commitMessage: message,
    prBody: body,
    testsStatus: report.tests?.status ?? null,
    costUsd: Math.round(report.costUsd * 1000) / 1000,
  };
}
