// Release gate for student-facing notes (tools/check-student-changelog.mjs).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
// @ts-expect-error plain .mjs tool without type declarations
import {
  checkStudentChangelog,
  componentsLastChanged,
  loadChangelog,
  newestEntry,
  STALE_NOTES_DAYS,
  staleNotesWarnings,
} from './check-student-changelog.mjs';

const SCRIPT = join(import.meta.dir, 'check-student-changelog.mjs');

function notes(groups: Array<[string, string[]]>, intro?: string) {
  return { title: 'Titel', ...(intro === undefined ? {} : { intro }), groups: groups.map(([title, items]) => ({ title, items })) };
}

function entry(version: string, da = notes([['Nyt', ['Én ting']]]), en = notes([['New', ['One thing']]])) {
  return { version, date: '2026-12-19', da, en };
}

describe('checkStudentChangelog', () => {
  test('a complete entry passes', () => {
    const log = [
      entry('0.0.53', notes([['Nyt', ['a', 'b']], ['Rettet', ['c']]]), notes([['New', ['a', 'b']], ['Fixed', ['c']]])),
      entry('0.0.52'),
    ];
    expect(checkStudentChangelog(log, '0.0.53')).toEqual([]);
  });

  test('a missing entry fails and names the hotfix escape hatch', () => {
    const problems = checkStudentChangelog([entry('0.0.52')], '0.0.53');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('no entry for 0.0.53');
    expect(problems[0]).toContain('hotfix_no_notes');
  });

  test('an entry without items fails', () => {
    const empty = entry('0.0.53', notes([]), notes([]));
    expect(checkStudentChangelog([empty], '0.0.53')).toEqual(['da has no items', 'en has no items']);
    const emptyGroup = entry('0.0.53', notes([['Nyt', []]]), notes([['New', []]]));
    expect(checkStudentChangelog([emptyGroup], '0.0.53')).toEqual(['da has no items', 'en has no items']);
  });

  test('da and en must have the same lines', () => {
    const moreDa = entry('0.0.53', notes([['Nyt', ['a', 'b']]]), notes([['New', ['a']]]));
    expect(checkStudentChangelog([moreDa], '0.0.53')).toEqual(['group 1 ("Nyt"): da has 2 items, en has 1']);
    const moreGroups = entry('0.0.53', notes([['Nyt', ['a']], ['Rettet', ['b']]]), notes([['New', ['a', 'b']]]));
    expect(checkStudentChangelog([moreGroups], '0.0.53')).toEqual(['da has 2 groups, en has 1']);
    const intro = entry('0.0.53', notes([['Nyt', ['a']]], 'Hej'), notes([['New', ['a']]]));
    expect(checkStudentChangelog([intro], '0.0.53')).toEqual(['only one of da and en has an intro']);
  });

  test('empty strings, a bad date and duplicates fail', () => {
    const blank = entry('0.0.53', notes([['Nyt', ['a', '  ']]]), notes([['', ['a', 'b']]]));
    expect(checkStudentChangelog([blank], '0.0.53')).toEqual([
      'da.groups[0].items[1] is empty',
      'en.groups[0].title is empty',
    ]);
    expect(checkStudentChangelog([{ ...entry('0.0.53'), date: '19/12-2026' }], '0.0.53')).toEqual([
      'date "19/12-2026" is not yyyy-mm-dd',
    ]);
    expect(checkStudentChangelog([entry('0.0.53'), entry('0.0.53')], '0.0.53')).toEqual([
      'lib/changelog.ts has 2 entries for 0.0.53',
    ]);
  });

  test('the version must look like a version', () => {
    expect(checkStudentChangelog([entry('0.0.53')], '')[0]).toContain('is not a version');
    expect(checkStudentChangelog([entry('0.0.53')], 'v0.0.53')[0]).toContain('is not a version');
  });
});

describe('staleNotesWarnings (non-blocking)', () => {
  const dated = (version: string, date: string) => ({ ...entry(version), date });

  test('the newest entry is the highest version, wherever it sits in the list', () => {
    const log = [dated('0.0.9', '2026-12-01'), dated('0.0.10', '2026-12-10'), dated('0.0.2', '2026-11-01')];
    expect(newestEntry(log)?.version).toBe('0.0.10');
    expect(newestEntry([])).toBeNull();
  });

  test('warns when the newest entry is dated well before the last components/ change', () => {
    const log = [dated('0.0.51', '2026-12-14'), dated('0.0.50', '2026-12-14')];
    const warnings = staleNotesWarnings(log, '2026-12-19');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('0.0.51 notes are dated 2026-12-14');
    expect(warnings[0]).toContain('2026-12-19 (5 days later)');
    expect(warnings[0]).toContain('--since=2026-12-14 -- components/');
  });

  test(`stays quiet up to ${STALE_NOTES_DAYS} days, when the notes are newer, or when a date is unknown`, () => {
    const log = [dated('0.0.51', '2026-12-14')];
    expect(staleNotesWarnings(log, '2026-12-14')).toEqual([]);
    expect(staleNotesWarnings(log, '2026-12-17')).toEqual([]);
    expect(staleNotesWarnings(log, '2026-12-01')).toEqual([]);
    expect(staleNotesWarnings(log, null)).toEqual([]);
    expect(staleNotesWarnings([dated('0.0.51', 'snart')], '2027-01-01')).toEqual([]);
    expect(staleNotesWarnings(log, '2026-12-18', 7)).toEqual([]);
    expect(staleNotesWarnings(log, '2026-12-18', 2)).toHaveLength(1);
  });

  test('only the newest entry counts', () => {
    const log = [dated('0.0.52', '2026-12-20'), dated('0.0.51', '2026-11-01')];
    expect(staleNotesWarnings(log, '2026-12-21')).toEqual([]);
  });
});

describe('componentsLastChanged', () => {
  const noGit = () => {
    throw new Error('git should not run');
  };

  test('the env override wins, and a bad override is reported, not used', () => {
    expect(componentsLastChanged({ env: { BL_COMPONENTS_LAST_CHANGED: '2026-12-19' }, git: noGit })).toEqual({ date: '2026-12-19' });
    const bad = componentsLastChanged({ env: { BL_COMPONENTS_LAST_CHANGED: 'i går' }, git: noGit });
    expect(bad.date).toBeNull();
    expect(bad.reason).toContain('not yyyy-mm-dd');
  });

  test('takes the newest committer date of the recent components/ commits', () => {
    const calls: string[][] = [];
    const git = (args: string[]) => {
      calls.push(args);
      if (args[0] === 'rev-parse') return 'false\n';
      return '2026-12-18\n2026-12-19\n2026-12-17\n';
    };
    expect(componentsLastChanged({ env: {}, git })).toEqual({ date: '2026-12-19' });
    expect(calls[1]).toContain('components/');
  });

  test('skips a shallow clone, a history without components/ commits and a missing git', () => {
    const shallow = componentsLastChanged({ env: {}, git: (args: string[]) => (args[0] === 'rev-parse' ? 'true\n' : '2026-12-19\n') });
    expect(shallow).toEqual({ date: null, reason: 'shallow clone, no history to compare with' });
    const empty = componentsLastChanged({ env: {}, git: (args: string[]) => (args[0] === 'rev-parse' ? 'false\n' : '') });
    expect(empty.date).toBeNull();
    expect(componentsLastChanged({ env: {}, git: noGit })).toEqual({ date: null, reason: 'git is not available here' });
  });

  test('works against this repository', () => {
    const result = componentsLastChanged({ env: {} });
    if (result.date) expect(result.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    else expect(typeof result.reason).toBe('string');
  });
});

describe('loadChangelog + CLI', () => {
  test('the real lib/changelog.ts loads and its entries all pass', async () => {
    const log = await loadChangelog();
    expect(log.length).toBeGreaterThan(0);
    for (const e of log) expect({ version: e.version, problems: checkStudentChangelog(log, e.version) }).toEqual({ version: e.version, problems: [] });
  });

  test('exit codes: 0 for a good version, 1 for a missing one, 2 without arguments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bl-changelog-'));
    try {
      const file = join(dir, 'changelog.ts');
      writeFileSync(
        file,
        `export interface ChangelogEntry { version: string }\n` +
          `export const CHANGELOG: ChangelogEntry[] = ${JSON.stringify([entry('1.2.3')])};\n`,
      );
      const run = (args: string[], componentsChanged = '2026-12-19') =>
        Bun.spawnSync(['node', SCRIPT, ...args], {
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, BL_COMPONENTS_LAST_CHANGED: componentsChanged },
        });
      const ok = run(['1.2.3', file]);
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout.toString()).toContain('1 items in da and en');
      expect(ok.stderr.toString()).not.toContain('::warning');
      // Stale-looking notes warn but never fail the release.
      const stale = run(['1.2.3', file], '2027-01-10');
      expect(stale.exitCode).toBe(0);
      expect(stale.stderr.toString()).toContain('::warning file=lib/changelog.ts::The 1.2.3 notes are dated 2026-12-19');
      const unknown = run(['1.2.3', file], 'nope');
      expect(unknown.exitCode).toBe(0);
      expect(unknown.stdout.toString()).toContain('Skipped the notes freshness check');
      const missing = run(['1.2.4', file]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toContain('::error file=lib/changelog.ts::');
      expect(run([]).exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
