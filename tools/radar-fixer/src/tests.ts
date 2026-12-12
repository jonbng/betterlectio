// Step 3b: run the target platform's tests (without any secrets in the
// child environment, see exec.ts).
import { tail, type Exec } from './exec';
import type { Platform } from './pages';

export interface TestPlan {
  cmd: string[];
  timeoutMs: number;
  label: string;
}

export const TEST_PLANS: Record<Platform, TestPlan | null> = {
  extension: { cmd: ['bun', 'test', './lib', './components', './tools'], timeoutMs: 15 * 60_000, label: 'bun test ./lib ./components ./tools' },
  android: {
    cmd: ['./gradlew', ':app:testDebugUnitTest', '--console=plain', '--no-daemon', '--stacktrace'],
    timeoutMs: 30 * 60_000,
    label: './gradlew :app:testDebugUnitTest',
  },
  // iOS needs macOS + Xcode; the PR triggers the iOS repo's own CI instead.
  ios: null,
};

export interface TestResult {
  status: 'passed' | 'failed' | 'timed_out' | 'not_run';
  label: string;
  durationMs: number;
  /** Last lines of output (NOT yet leak-checked; callers sanitize before reuse). */
  outputTail: string;
  summary: string;
}

/** Extract a one-line summary from common runners' output. */
export function summarizeTestOutput(platform: Platform, output: string): string {
  if (platform === 'extension') {
    const pass = output.match(/(\d+)\s+pass/);
    const fail = output.match(/(\d+)\s+fail/);
    if (pass || fail) return `${pass?.[1] ?? 0} pass, ${fail?.[1] ?? 0} fail`;
  }
  if (platform === 'android') {
    const m = output.match(/(\d+) tests completed, (\d+) failed/);
    if (m) return `${m[1]} tests, ${m[2]} failed`;
    if (/BUILD SUCCESSFUL/.test(output)) return 'BUILD SUCCESSFUL';
    if (/BUILD FAILED/.test(output)) return 'BUILD FAILED';
  }
  return '';
}

export async function runPlatformTests(exec: Exec, platform: Platform, repoDir: string): Promise<TestResult> {
  const plan = TEST_PLANS[platform];
  if (!plan) {
    return { status: 'not_run', label: 'iOS CI on the pull request', durationMs: 0, outputTail: '', summary: 'not run here; the iOS repository CI runs on the PR' };
  }
  const started = Date.now();
  const res = await exec(plan.cmd, { cwd: repoDir, timeoutMs: plan.timeoutMs });
  const output = `${res.stdout}\n${res.stderr}`;
  return {
    status: res.timedOut ? 'timed_out' : res.code === 0 ? 'passed' : 'failed',
    label: plan.label,
    durationMs: Date.now() - started,
    outputTail: tail(output),
    summary: summarizeTestOutput(platform, output),
  };
}
