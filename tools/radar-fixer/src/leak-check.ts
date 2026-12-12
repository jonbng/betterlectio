// Leak check: the last gate before anything reaches the Anthropic API.
//
// Two layers:
// 1. Per-input validators. Canary data (skeletons, diffs, findings) is checked
//    CLOSED-WORLD: every key and every value must match the canary's known
//    structural shapes (tag names, digit-free id/class tokens, Lectio header
//    vocabulary, count buckets). Anything unexpected aborts. Corpus fixtures
//    and goldens (already leak-checked against their raw source by
//    lectio-corpus/tools/build-corpus.ts) get a defense-in-depth pattern scan
//    and must be listed in the corpus manifest.
// 2. A final whole-request sweep (assertRequestSafe) over the exact system
//    prompt + messages that would be sent: denylist, CPR/e-mail/phone,
//    credentials, ASP.NET state, data: URIs, inline scripts.
//
// Errors NEVER contain the matched value (it may be a name); only the rule,
// the location and the length.

export class LeakError extends Error {
  constructor(
    readonly rule: string,
    readonly location: string,
    readonly detail = '',
  ) {
    super(`leak check failed: rule=${rule} at ${location}${detail ? ` (${detail})` : ''}`);
    this.name = 'LeakError';
  }
}

// ── Canary vocabulary (mirror of supabase/functions/_shared/lectio-skeleton.ts) ──
// Keep in sync with HEADER_VOCABULARY there. A header the canary keeps but this
// list lacks makes the check fail closed (safe), never open.
export const HEADER_VOCABULARY: ReadonlySet<string> = new Set([
  'dato', 'aktivitet', 'lektier', 'note', 'note & lektier', 'opgavetitel', 'opgave', 'frist',
  'hold', 'fag', 'hold/fag', 'xprs fag', 'årskarakter', 'karakter', 'karakterer', 'karaktertype',
  'karakternote', 'eksamenskarakter', '1.standpunkt', '2.standpunkt', '1. standpunkt', '2. standpunkt',
  'vægt', 'termin', 'skala', 'medtæller', 'evalueringsform', 'indskrevet', 'type', 'lærer', 'lærere',
  'elevnote', 'opgavenote', 'emne', 'seneste besked', 'afsender', 'modtagere', 'uge', 'registreret',
  'almindeligt fravær', 'skriftligt fravær', 'fravær', 'fraværsårsag', 'årsag', 'bemærkning',
  'opgjort', 'periode', 'moduler', 'procent', 'elevtid', 'status', 'afventer', 'afleveret',
  'titel', 'navn', 'ændret', 'sidst ændret', 'oprettet', 'størrelse', 'ejer', 'beskrivelse',
  'tidspunkt', 'lokale', 'lokaler', 'modul', 'timer', 'ansvarlig', 'kommentar', 'antal', 'i alt',
  'fra', 'til', 'ugedag', 'elev', 'elever',
]);
const HEADER_SHAPES = new Set(['#text', '#num', '#empty']);
const COUNT_BUCKETS = new Set(['0', '1-5', '6-20', '21+']);
const KEPT_ATTR_NAMES = new Set(['lec-role', 'colspan', 'rowspan', 'type', 'role', 'data-lectiocontextcard']);
const NODE_KEYS = new Set(['t', 'i', 'c', 'a', 'h', 'k', 'n']);
const SEVERITIES = new Set(['info', 'warn', 'critical']);
const ANCHOR_ROUTES = new Set(['id', 'headers', 'missing']);
const SIGNIFICANCE = new Set(['none', 'minor', 'major']);
const PAGE_STATUSES = new Set(['ok', 'changed', 'degraded', 'broken', 'session_dead', 'error', 'skipped']);

/** Digit-free id/class token (the canary replaces digit runs with "#"; "~" = rejected token). */
const TOKEN_RE = /^[A-Za-z_$:#.\-~]{1,96}$/;
const TAG_RE = /^(#root|[a-z][a-z-]{0,30}|h[1-6])$/;
const NAME_RE = /^[a-z_]{1,60}$/;
const CODE_RE = /^[a-z0-9_:.\-]{1,100}$/;
const TABLE_KEY_RE = /^(?:(?:#[A-Za-z_$:#.\-~]{1,96}|body)>table\[\d{1,3}\]|[A-Za-z_$:#.\-~]{1,96})$/;
const VERSION_RE = /^\d{1,3}\.\d{1,4}$/;
const MAX_DEPTH = 120;

function fail(rule: string, loc: string, detail = ''): never {
  throw new LeakError(rule, loc, detail);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkKeys(obj: Record<string, unknown>, allowed: Set<string> | string[], loc: string) {
  const set = allowed instanceof Set ? allowed : new Set(allowed);
  for (const k of Object.keys(obj)) if (!set.has(k)) fail('unknown_key', loc, `key length ${k.length}`);
}

function checkToken(v: unknown, loc: string) {
  if (typeof v !== 'string' || !TOKEN_RE.test(v)) fail('token_shape', loc, `length ${String(v).length}`);
}

function checkHeader(v: unknown, loc: string) {
  if (typeof v !== 'string' || !(HEADER_VOCABULARY.has(v) || HEADER_SHAPES.has(v))) {
    fail('header_not_vocabulary', loc, `length ${String(v).length}`);
  }
}

function checkInt(v: unknown, loc: string, max = 100_000) {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) fail('not_small_int', loc);
}

function checkTokenArray(v: unknown, loc: string, check: (x: unknown, l: string) => void = checkToken) {
  if (!Array.isArray(v) || v.length > 500) fail('not_array', loc);
  v.forEach((x, i) => check(x, `${loc}[${i}]`));
}

// ── Skeleton (closed world) ────────────────────────────────────────────────

function checkNode(node: unknown, loc: string, depth: number) {
  if (depth > MAX_DEPTH) fail('too_deep', loc);
  if (!isPlainObject(node)) fail('node_not_object', loc);
  checkKeys(node, NODE_KEYS, loc);
  if (typeof node.t !== 'string' || !TAG_RE.test(node.t)) fail('tag_shape', `${loc}.t`);
  if (node.i !== undefined) checkToken(node.i, `${loc}.i`);
  if (node.c !== undefined) checkTokenArray(node.c, `${loc}.c`);
  if (node.a !== undefined) {
    if (!isPlainObject(node.a)) fail('attrs_not_object', `${loc}.a`);
    for (const [name, value] of Object.entries(node.a)) {
      if (!KEPT_ATTR_NAMES.has(name)) fail('attr_not_allowed', `${loc}.a`);
      // Presence-only attributes are recorded as "1" by the canary.
      if (name === 'data-lectiocontextcard') {
        if (value !== '1') fail('presence_attr_value', `${loc}.a.${name}`);
        continue;
      }
      checkToken(value, `${loc}.a.${name}`);
    }
  }
  if (node.h !== undefined) checkHeader(node.h, `${loc}.h`);
  if (node.n !== undefined && (typeof node.n !== 'string' || !COUNT_BUCKETS.has(node.n))) fail('bucket_shape', `${loc}.n`);
  if (node.k !== undefined) {
    if (!Array.isArray(node.k)) fail('children_not_array', `${loc}.k`);
    node.k.forEach((child, i) => checkNode(child, `${loc}.k[${i}]`, depth + 1));
  }
}

/** Closed-world validation of a canary PageSkeleton (lectio_canary_skeletons.skeleton). */
export function checkSkeleton(skeleton: unknown, loc = 'skeleton'): void {
  if (!isPlainObject(skeleton)) fail('skeleton_not_object', loc);
  checkKeys(skeleton, ['v', 'root', 'tables', 'truncated'], loc);
  if (skeleton.v !== 1) fail('skeleton_version', `${loc}.v`);
  if (typeof skeleton.truncated !== 'boolean') fail('truncated_flag', `${loc}.truncated`);
  checkNode(skeleton.root, `${loc}.root`, 0);
  if (!Array.isArray(skeleton.tables) || skeleton.tables.length > 200) fail('tables_shape', `${loc}.tables`);
  skeleton.tables.forEach((t, i) => {
    const l = `${loc}.tables[${i}]`;
    if (!isPlainObject(t)) fail('table_not_object', l);
    checkKeys(t, ['key', 'headers', 'cols'], l);
    if (typeof t.key !== 'string' || !TABLE_KEY_RE.test(t.key)) fail('table_key_shape', `${l}.key`);
    checkTokenArray(t.headers, `${l}.headers`, checkHeader);
    checkInt(t.cols, `${l}.cols`, 500);
  });
}

// ── Diff (closed world) ────────────────────────────────────────────────────

/** A diff path is ">"-joined segments of `#token` or `tag(.class)*`, possibly "…"-prefixed. */
function checkPath(v: unknown, loc: string) {
  if (typeof v !== 'string' || v.length > 320) fail('path_shape', loc);
  const body = v.startsWith('…') ? v.slice(1) : v;
  // Digits may only appear in h1..h6 tag names and in nothing else.
  const withoutHeadings = body.replace(/(^|>)h[1-6](?=$|[.>])/g, '$1h');
  if (/\d/.test(withoutHeadings)) fail('path_digits', loc);
  if (!/^[A-Za-z_$:#.\-~>]*$/.test(withoutHeadings)) fail('path_chars', loc);
}

/** Closed-world validation of a canary SkeletonDiff (lectio_canary_pages.diff). */
export function checkDiff(diff: unknown, loc = 'diff'): void {
  if (!isPlainObject(diff)) fail('diff_not_object', loc);
  checkKeys(diff, ['significance', 'ids', 'classes', 'tables', 'paths'], loc);
  if (typeof diff.significance !== 'string' || !SIGNIFICANCE.has(diff.significance)) fail('significance', `${loc}.significance`);
  for (const key of ['ids', 'classes'] as const) {
    const part = diff[key];
    if (!isPlainObject(part)) fail('diff_part', `${loc}.${key}`);
    checkKeys(part, ['added', 'removed'], `${loc}.${key}`);
    checkTokenArray(part.added, `${loc}.${key}.added`);
    checkTokenArray(part.removed, `${loc}.${key}.removed`);
  }
  const tables = diff.tables;
  if (!isPlainObject(tables)) fail('diff_part', `${loc}.tables`);
  checkKeys(tables, ['added', 'removed', 'changed'], `${loc}.tables`);
  const tableKey = (v: unknown, l: string) => {
    if (typeof v !== 'string' || !TABLE_KEY_RE.test(v)) fail('table_key_shape', l);
  };
  checkTokenArray(tables.added, `${loc}.tables.added`, tableKey);
  checkTokenArray(tables.removed, `${loc}.tables.removed`, tableKey);
  if (!Array.isArray(tables.changed)) fail('not_array', `${loc}.tables.changed`);
  tables.changed.forEach((c, i) => {
    const l = `${loc}.tables.changed[${i}]`;
    if (!isPlainObject(c)) fail('diff_part', l);
    checkKeys(c, ['key', 'headers_added', 'headers_removed', 'cols_before', 'cols_after'], l);
    tableKey(c.key, `${l}.key`);
    checkTokenArray(c.headers_added, `${l}.headers_added`, checkHeader);
    checkTokenArray(c.headers_removed, `${l}.headers_removed`, checkHeader);
    checkInt(c.cols_before, `${l}.cols_before`, 500);
    checkInt(c.cols_after, `${l}.cols_after`, 500);
  });
  const paths = diff.paths;
  if (!isPlainObject(paths)) fail('diff_part', `${loc}.paths`);
  checkKeys(paths, ['added_count', 'removed_count', 'added', 'removed'], `${loc}.paths`);
  checkInt(paths.added_count, `${loc}.paths.added_count`);
  checkInt(paths.removed_count, `${loc}.paths.removed_count`);
  checkTokenArray(paths.added, `${loc}.paths.added`, checkPath);
  checkTokenArray(paths.removed, `${loc}.paths.removed`, checkPath);
}

// ── Canary page findings (closed world) ────────────────────────────────────

export interface CanaryFindings {
  status: string;
  lectio_version: string | null;
  baseline_lectio_version: string | null;
  counts: Record<string, string> | null;
  anchors: Record<string, string> | null;
  failures: Array<{ code: string; severity: string }> | null;
  truncated: boolean;
}

export function checkFindings(f: CanaryFindings, loc = 'findings'): void {
  if (!PAGE_STATUSES.has(f.status)) fail('status', `${loc}.status`);
  for (const key of ['lectio_version', 'baseline_lectio_version'] as const) {
    const v = f[key];
    if (v !== null && (typeof v !== 'string' || !VERSION_RE.test(v))) fail('version_shape', `${loc}.${key}`);
  }
  if (typeof f.truncated !== 'boolean') fail('truncated_flag', `${loc}.truncated`);
  if (f.counts !== null) {
    if (!isPlainObject(f.counts)) fail('counts_shape', `${loc}.counts`);
    for (const [k, v] of Object.entries(f.counts)) {
      if (!NAME_RE.test(k)) fail('name_shape', `${loc}.counts`);
      if (typeof v !== 'string' || !COUNT_BUCKETS.has(v)) fail('bucket_shape', `${loc}.counts.${k}`);
    }
  }
  if (f.anchors !== null) {
    if (!isPlainObject(f.anchors)) fail('anchors_shape', `${loc}.anchors`);
    for (const [k, v] of Object.entries(f.anchors)) {
      if (!NAME_RE.test(k)) fail('name_shape', `${loc}.anchors`);
      if (typeof v !== 'string' || !ANCHOR_ROUTES.has(v)) fail('anchor_route', `${loc}.anchors.${k}`);
    }
  }
  if (f.failures !== null) {
    if (!Array.isArray(f.failures) || f.failures.length > 200) fail('failures_shape', `${loc}.failures`);
    f.failures.forEach((x, i) => {
      const l = `${loc}.failures[${i}]`;
      if (!isPlainObject(x)) fail('failure_shape', l);
      checkKeys(x, ['code', 'severity'], l);
      if (typeof x.code !== 'string' || !CODE_RE.test(x.code) || /\d{3,}/.test(x.code)) fail('code_shape', `${l}.code`);
      if (typeof x.severity !== 'string' || !SEVERITIES.has(x.severity)) fail('severity', `${l}.severity`);
    });
  }
}

// ── Pattern scans (fixtures, goldens, test output, whole request) ──────────

interface PatternRule {
  rule: string;
  re: RegExp;
}

/** Personal-data shapes that must never appear anywhere in a request. */
const PII_RULES: PatternRule[] = [
  { rule: 'cpr_number', re: /(?<![\d-])\d{6}-\d{4}(?!\d)/ },
  { rule: 'phone_dk', re: /(?:\+45[\s-]?\d{2}[\s-]?\d{2}[\s-]?\d{2}[\s-]?\d{2})|(?<![\d/.:-])\d{2} \d{2} \d{2} \d{2}(?![\d/.:-])/ },
];

/** Raw-capture artifacts that an anonymized page can never contain. */
const RAW_CAPTURE_RULES: PatternRule[] = [
  { rule: 'aspnet_state', re: /__(?:VIEWSTATE|EVENTVALIDATION|VIEWSTATEGENERATOR)[^>]{0,200}?value="[^"]{8,}/i },
  { rule: 'data_uri', re: /data:[a-z]+\/[a-z0-9.+-]+;base64,/i },
  { rule: 'inline_script', re: /<script\b[^>]*>\s*[^<\s]/i },
  { rule: 'cookie_header', re: /\b(?:autologinkeyV2|ASP\.NET_SessionId|lectiogsc)\s*=/i },
];

/** Credentials that must never be echoed to the model (or anywhere). */
const SECRET_RULES: PatternRule[] = [
  { rule: 'anthropic_key', re: /sk-ant-[A-Za-z0-9_-]{10,}/ },
  { rule: 'github_token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { rule: 'jwt', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { rule: 'supabase_secret_key', re: /\bsb_secret_[A-Za-z0-9_-]{10,}/ },
  { rule: 'private_key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

function scan(text: string, rules: PatternRule[], loc: string) {
  for (const { rule, re } of rules) if (re.test(text)) fail(rule, loc);
}

/** RFC 2606 reserved domains (the corpus anonymizer uses x@example.invalid). */
const RESERVED_EMAIL_DOMAIN = /^(?:example\.(?:com|org|net)|(?:[a-z0-9-]+\.)*(?:invalid|example|test|localhost))$/i;
/** Project addresses that may appear in our own source and PR bodies. */
const PROJECT_EMAIL_DOMAIN = /^(?:betterlectio\.dk|users\.noreply\.github\.com)$/i;

function scanEmails(text: string, loc: string, allowProject: boolean) {
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g)) {
    if (RESERVED_EMAIL_DOMAIN.test(m[1])) continue;
    if (allowProject && PROJECT_EMAIL_DOMAIN.test(m[1])) continue;
    fail('email', loc);
  }
}

/**
 * Names and identifiers that must never leave the box (donor name, school
 * name, ...). Read from RADAR_LEAK_DENYLIST (newline/comma separated). Never
 * hardcoded: this repository is public.
 */
export function parseDenylist(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(
    raw.split(/[\n,;]/).map((s) => s.normalize('NFC').trim().toLowerCase()).filter((s) => s.length >= 3),
  )];
}

function scanDenylist(text: string, denylist: string[], loc: string) {
  if (!denylist.length) return;
  const hay = text.normalize('NFC').toLowerCase();
  for (const term of denylist) if (hay.includes(term)) fail('denylist', loc, `term length ${term.length}`);
}

/** Exact secret values from the environment (in case a pattern misses one). */
export function secretValuesFromEnv(env: Record<string, string | undefined>): string[] {
  const names = ['ANTHROPIC_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'RADAR_GH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
  return names.map((n) => env[n]).filter((v): v is string => typeof v === 'string' && v.length >= 8);
}

function scanSecretValues(text: string, secrets: string[], loc: string) {
  for (const s of secrets) if (text.includes(s)) fail('secret_value', loc);
}

/** Corpus fixture school ids are always faked to 999 by the anonymizer. */
function scanSchoolIds(text: string, loc: string) {
  for (const m of text.matchAll(/\/lectio\/(\d+)\//g)) if (m[1] !== '999') fail('real_school_id', loc);
}

export interface LeakContext {
  denylist: string[];
  secrets: string[];
}

/** Anonymized corpus HTML fixture (defense in depth on top of build-corpus). */
export function checkFixtureHtml(html: string, ctx: LeakContext, loc: string): void {
  scan(html, PII_RULES, loc);
  scanEmails(html, loc, false);
  scan(html, RAW_CAPTURE_RULES, loc);
  scan(html, SECRET_RULES, loc);
  scanSchoolIds(html, loc);
  scanDenylist(html, ctx.denylist, loc);
  scanSecretValues(html, ctx.secrets, loc);
}

/** Corpus golden JSON (anonymized parser output). */
export function checkGolden(json: string, ctx: LeakContext, loc: string): void {
  scan(json, PII_RULES, loc);
  scanEmails(json, loc, false);
  scan(json, SECRET_RULES, loc);
  scanSchoolIds(json, loc);
  scanDenylist(json, ctx.denylist, loc);
  scanSecretValues(json, ctx.secrets, loc);
}

/** Our own parser source (public repo). Must not carry personal data either. */
export function checkSource(source: string, ctx: LeakContext, loc: string): void {
  scan(source, PII_RULES, loc);
  // Source may mention project addresses; any other real-looking e-mail is suspicious.
  scanEmails(source, loc, true);
  scan(source, SECRET_RULES, loc);
  scanDenylist(source, ctx.denylist, loc);
  scanSecretValues(source, ctx.secrets, loc);
}

/**
 * Test-runner output. Fails soft: returns null (withhold) instead of throwing,
 * because a noisy test log must not kill the second attempt, but it must
 * never be forwarded if it looks like it carries anything personal.
 */
export function sanitizeTestOutput(output: string, ctx: LeakContext): string | null {
  try {
    scan(output, PII_RULES, 'test_output');
    scanEmails(output, 'test_output', false);
    scan(output, RAW_CAPTURE_RULES, 'test_output');
    scan(output, SECRET_RULES, 'test_output');
    scanSchoolIds(output, 'test_output');
    scanDenylist(output, ctx.denylist, 'test_output');
    scanSecretValues(output, ctx.secrets, 'test_output');
    return output;
  } catch {
    return null;
  }
}

/**
 * Final sweep over the exact request body (system + messages) right before
 * the API call. Every attempt goes through this; a hit aborts the run.
 */
export function assertRequestSafe(requestText: string, ctx: LeakContext): void {
  scan(requestText, PII_RULES, 'request');
  scanEmails(requestText, 'request', true);
  scan(requestText, RAW_CAPTURE_RULES.filter((r) => r.rule !== 'inline_script'), 'request');
  scan(requestText, SECRET_RULES, 'request');
  scanDenylist(requestText, ctx.denylist, 'request');
  scanSecretValues(requestText, ctx.secrets, 'request');
}
