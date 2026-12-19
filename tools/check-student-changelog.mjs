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
// Usage:
//   node tools/check-student-changelog.mjs <version> [path/to/changelog.ts]
//
// lib/changelog.ts is TypeScript; it is transpiled in memory with the
// project's own `typescript` package (a devDependency, so run after
// `bun install`) and imported as a module. Nothing is written to disk.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CHANGELOG = join(ROOT, 'lib/changelog.ts');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
