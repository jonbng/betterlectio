// Release gate for student-facing notes (tools/check-student-changelog.mjs).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
// @ts-expect-error plain .mjs tool without type declarations
import { checkStudentChangelog, loadChangelog } from './check-student-changelog.mjs';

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
      const run = (...args: string[]) => Bun.spawnSync(['node', SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe' });
      const ok = run('1.2.3', file);
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout.toString()).toContain('1 items in da and en');
      const missing = run('1.2.4', file);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toContain('::error file=lib/changelog.ts::');
      expect(run().exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
