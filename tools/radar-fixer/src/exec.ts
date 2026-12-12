// Child-process helper. Children never inherit credentials: the environment
// is rebuilt from an allowlist, so a drafted patch that runs inside the test
// suite cannot read the Anthropic key, the Supabase service key or a GitHub
// token from its own environment.

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs?: number;
  /** Extra variables for this child only (e.g. GH_TOKEN for gh). */
  env?: Record<string, string>;
}

export type Exec = (cmd: string[], opts: ExecOptions) => Promise<ExecResult>;

const PASS_THROUGH = [
  'PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SHELL', 'TERM', 'CI',
  'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GRADLE_USER_HOME', 'GRADLE_OPTS',
  'BUN_INSTALL', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME',
  'RUNNER_TEMP', 'RUNNER_TOOL_CACHE', 'GITHUB_WORKSPACE',
];

export function scrubbedEnv(source: Record<string, string | undefined>, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS_THROUGH) {
    const v = source[k];
    if (typeof v === 'string') env[k] = v;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  return { ...env, ...extra };
}

export const exec: Exec = async (cmd, opts) => {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: scrubbedEnv(process.env, opts.env),
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
  });
  let timedOut = false;
  const timer = opts.timeoutMs
    ? setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, opts.timeoutMs)
    : null;
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);
  return { code: timedOut ? 124 : code, stdout, stderr, timedOut };
};

/** Keep the last `maxLines` lines and at most `maxChars` characters. */
export function tail(text: string, maxLines = 150, maxChars = 12_000): string {
  const lines = text.replace(/\r/g, '').split('\n');
  let out = lines.slice(-maxLines).join('\n');
  if (out.length > maxChars) out = out.slice(-maxChars);
  return (lines.length > maxLines ? `… [${lines.length - maxLines} earlier lines omitted]\n` : '') + out;
}

/** Replace any known secret value with ***. Applied to everything we print. */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('***');
  return out;
}
