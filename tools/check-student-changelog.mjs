#!/usr/bin/env node
// Release gate: every released version needs student-facing notes.
//
// The "Hvad er nyt" dialog (components/WhatsNewDialog.tsx) shows the entry in
// lib/changelog.ts for the version a student just updated to. A version
// without an entry shows nothing, which is right for a hotfix and wrong for
// anything else, so the release workflow runs this before it pushes the
// version bump. A hotfix skips the gate with the `hotfix_no_notes` input.
//
// Fails unless lib/changelog.ts has an entry for the version that
// - has at least one item,
// - has a da and an en side with the same lines: the same number of groups,
//   the same number of items in each group, and an intro on both sides or
//   neither (the rule in lib/changelog.ts: "da and en say the same thing and
//   have the same number of lines"),
// - has no empty title, group title or item, and an ISO yyyy-mm-dd date.
//
// It also warns, without failing, when the newest entry is dated more than
// STALE_NOTES_DAYS before the newest commit that touched components/: the
// notes were probably written before the last UI work landed and may not
// describe what ships (the first 0.0.51 notes predated the rebuilt Beskeder
// and most of the release). In a shallow clone (CI's default checkout) the
// history is not there, so the warning is skipped with a notice.
// BL_COMPONENTS_LAST_CHANGED=yyyy-mm-dd overrides the git lookup (tests).
//
// Usage:
//   node tools/check-student-changelog.mjs <version> [path/to/changelog.ts]
//
// lib/changelog.ts is TypeScript; it is transpiled in memory with the
// project's own `typescript` package (a devDependency, so run after
// `bun install`) and imported as a module. Nothing is written to disk.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CHANGELOG = join(ROOT, 'lib/changelog.ts');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Days the newest entry may trail the newest components/ commit before we warn. */
export const STALE_NOTES_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Load the CHANGELOG array from a changelog.ts file. */
export async function loadChangelog(path = DEFAULT_CHANGELOG) {
  const source = readFileSync(path, 'utf8');
  const require = createRequire(pathToFileURL(join(ROOT, 'package.json')));
  const ts = require('typescript');
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
  if (!Array.isArray(mod.CHANGELOG)) throw new Error(`${path} does not export a CHANGELOG array`);
  return mod.CHANGELOG;
}

function isText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Problems with one language side, as readable strings. */
function sideProblems(notes, lang) {
  const problems = [];
  if (!notes || typeof notes !== 'object') return [`${lang} is missing`];
  if (!isText(notes.title)) problems.push(`${lang}.title is empty`);
  if (notes.intro !== undefined && !isText(notes.intro)) problems.push(`${lang}.intro is empty`);
  if (!Array.isArray(notes.groups)) return [...problems, `${lang}.groups is not a list`];
  notes.groups.forEach((group, g) => {
    if (!isText(group?.title)) problems.push(`${lang}.groups[${g}].title is empty`);
    if (!Array.isArray(group?.items)) {
      problems.push(`${lang}.groups[${g}].items is not a list`);
      return;
    }
    group.items.forEach((item, i) => {
      if (!isText(item)) problems.push(`${lang}.groups[${g}].items[${i}] is empty`);
    });
  });
  return problems;
}

function itemCount(notes) {
  return (notes?.groups ?? []).reduce((sum, group) => sum + (Array.isArray(group?.items) ? group.items.length : 0), 0);
}

/**
 * Check the changelog for `version`. Returns a list of problems; empty means
 * the version may be released.
 */
export function checkStudentChangelog(changelog, version) {
  if (!VERSION_RE.test(String(version ?? ''))) return [`"${version}" is not a version like 1.2.3`];
  const entries = changelog.filter((entry) => entry?.version === version);
  if (entries.length === 0) {
    return [
      `lib/changelog.ts has no entry for ${version}. Add student-facing notes (da + en) for this version, ` +
        'or release with hotfix_no_notes=true if it is a hotfix students should not hear about.',
    ];
  }
  if (entries.length > 1) return [`lib/changelog.ts has ${entries.length} entries for ${version}`];

  const [entry] = entries;
  const problems = [];
  if (!DATE_RE.test(String(entry.date ?? ''))) problems.push(`date "${entry.date}" is not yyyy-mm-dd`);
  problems.push(...sideProblems(entry.da, 'da'), ...sideProblems(entry.en, 'en'));

  const da = entry.da?.groups ?? [];
  const en = entry.en?.groups ?? [];
  if (itemCount(entry.da) === 0) problems.push('da has no items');
  if (itemCount(entry.en) === 0) problems.push('en has no items');
  if (Array.isArray(da) && Array.isArray(en)) {
    if (da.length !== en.length) {
      problems.push(`da has ${da.length} groups, en has ${en.length}`);
    } else {
      da.forEach((group, g) => {
        const daItems = Array.isArray(group?.items) ? group.items.length : 0;
        const enItems = Array.isArray(en[g]?.items) ? en[g].items.length : 0;
        if (daItems !== enItems) problems.push(`group ${g + 1} ("${group?.title}"): da has ${daItems} items, en has ${enItems}`);
      });
    }
  }
  if ((entry.da?.intro === undefined) !== (entry.en?.intro === undefined)) {
    problems.push('only one of da and en has an intro');
  }
  return problems;
}

/** `"0.0.9"` → `[0, 0, 9]`, or null. */
function versionParts(version) {
  return VERSION_RE.test(String(version ?? '')) ? String(version).split('.').map(Number) : null;
}

/** Numeric compare of two dotted versions; unparseable sorts first. */
function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** The entry with the highest version (the list is meant to be newest first, but do not rely on it). */
export function newestEntry(changelog) {
  let best = null;
  for (const entry of changelog) {
    if (!versionParts(entry?.version)) continue;
    if (!best || compareVersions(entry.version, best.version) > 0) best = entry;
  }
  return best;
}

/** Whole days from `from` to `to` (both yyyy-mm-dd, read as UTC); null if either is not a real date. */
function daysBetween(from, to) {
  if (!DATE_RE.test(String(from ?? '')) || !DATE_RE.test(String(to ?? ''))) return null;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / DAY_MS);
}

/**
 * Non-blocking freshness check: a warning when the newest entry is dated more
 * than `maxLagDays` before `componentsChangedOn` (the newest components/
 * commit, yyyy-mm-dd). Unknown dates give no warning.
 */
export function staleNotesWarnings(changelog, componentsChangedOn, maxLagDays = STALE_NOTES_DAYS) {
  const entry = newestEntry(changelog);
  if (!entry || !componentsChangedOn) return [];
  const lag = daysBetween(entry.date, componentsChangedOn);
  if (lag === null || lag <= maxLagDays) return [];
  return [
    `The ${entry.version} notes are dated ${entry.date}, but components/ last changed on ${componentsChangedOn} ` +
      `(${lag} days later). Check that "Hvad er nyt" still describes what ships ` +
      `(git log --oneline --since=${entry.date} -- components/), then update the entry and its date.`,
  ];
}

/**
 * Date (yyyy-mm-dd) of the newest commit touching components/, from git.
 * Returns `{ date }` or `{ date: null, reason }`; never throws.
 */
export function componentsLastChanged({ env = process.env, cwd = ROOT, git = defaultGit } = {}) {
  const override = env.BL_COMPONENTS_LAST_CHANGED;
  if (override !== undefined) {
    return DATE_RE.test(override) ? { date: override } : { date: null, reason: `BL_COMPONENTS_LAST_CHANGED="${override}" is not yyyy-mm-dd` };
  }
  try {
    if (git(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true') {
      return { date: null, reason: 'shallow clone, no history to compare with' };
    }
    // Committer dates of the last few commits; take the newest, since merges
    // and rebases do not always come out in date order.
    const dates = git(['log', '-n', '20', '--format=%cs', '--', 'components/'], cwd)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => DATE_RE.test(line))
      .sort();
    return dates.length ? { date: dates[dates.length - 1] } : { date: null, reason: 'no commits touch components/' };
  } catch {
    return { date: null, reason: 'git is not available here' };
  }
}

function defaultGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

async function main(argv) {
  const [version, path] = argv;
  if (!version) {
    console.error('usage: node tools/check-student-changelog.mjs <version> [changelog.ts]');
    return 2;
  }
  const changelog = await loadChangelog(path ? resolve(path) : DEFAULT_CHANGELOG);
  const problems = checkStudentChangelog(changelog, version);
  if (problems.length) {
    for (const problem of problems) console.error(`::error file=lib/changelog.ts::${problem}`);
    console.error(`Student changelog check failed for ${version}.`);
    return 1;
  }
  const entry = changelog.find((e) => e.version === version);
  console.log(`Student changelog for ${version}: ${itemCount(entry.da)} items in da and en.`);

  // Warnings only: a stale-looking entry never blocks a release.
  const changed = componentsLastChanged();
  if (changed.date) {
    for (const warning of staleNotesWarnings(changelog, changed.date)) console.error(`::warning file=lib/changelog.ts::${warning}`);
  } else {
    console.log(`Skipped the notes freshness check: ${changed.reason}.`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
