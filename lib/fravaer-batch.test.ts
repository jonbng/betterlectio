import { describe, expect, test } from 'bun:test';
import {
  BatchAlreadyRunningError,
  batchItemLabel,
  createCauseWriter,
  isBatchRunning,
  runSequentialBatch,
  sortByDate,
  type BatchItemOutcome,
} from './fravaer-batch';
import type { FravaerEditFormData, FravaerRecord } from './fravaer-parse';
import type { WriteOutcome } from './write-verify';

// Everything here runs against mocks: no request ever leaves the test.

function record(id: string, dateISO: string, module: string): FravaerRecord {
  return {
    uge: '', date: '', dateISO, hold: '2x Ma', teacher: '', room: '', module,
    activityUrl: '', activityBrikHtml: '', absid: id, fravaerPct: 100, fravaerType: 'fravaer',
    registreret: '', bemaerkning: '', aarsag: '', note: '',
    editUrl: `/lectio/1/fravaer_aarsag.aspx?elevid=1&id=${id}`,
  };
}

function form(overrides: Partial<FravaerEditFormData> = {}): FravaerEditFormData {
  return {
    absid: '1', editUrl: 'x', submitUrl: 'x', currentAarsag: '', currentNote: '',
    availableAarsager: [
      { value: '', label: '' },
      { value: 'Andet', label: 'Andet' },
      { value: 'Sygdom', label: 'Sygdom' },
    ],
    reasonFieldName: 'r', noteFieldName: 'n', saveTarget: 's', formFields: {},
    ...overrides,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('runSequentialBatch', () => {
  test('runs strictly one at a time, in order', async () => {
    const log: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await runSequentialBatch(['a', 'b', 'c'], async (item) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      log.push(`start ${item}`);
      await tick();
      log.push(`end ${item}`);
      inFlight--;
      return 'landed';
    });
    expect(maxInFlight).toBe(1);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(result.landed).toEqual(['a', 'b', 'c']);
    expect(result.failed).toEqual([]);
    expect(result.unknown).toBeNull();
    expect(result.notTried).toEqual([]);
  });

  test('reports progress before each item', async () => {
    const progress: string[] = [];
    await runSequentialBatch(['a', 'b'], async () => 'landed', {
      onProgress: (p) => progress.push(`${p.index + 1}/${p.total} ${p.item}`),
    });
    expect(progress).toEqual(['1/2 a', '2/2 b']);
  });

  test('stops at the first unknown outcome and never tries the rest', async () => {
    const tried: string[] = [];
    const outcomes: Record<string, BatchItemOutcome> = { a: 'landed', b: 'unknown', c: 'landed' };
    const result = await runSequentialBatch(['a', 'b', 'c'], async (item) => {
      tried.push(item);
      return outcomes[item];
    });
    expect(tried).toEqual(['a', 'b']);
    expect(result.landed).toEqual(['a']);
    expect(result.unknown).toBe('b');
    expect(result.notTried).toEqual(['c']);
  });

  test('a thrown write counts as unknown and stops', async () => {
    const tried: string[] = [];
    const result = await runSequentialBatch(['a', 'b'], async (item) => {
      tried.push(item);
      throw new Error('network');
    });
    expect(tried).toEqual(['a']);
    expect(result.unknown).toBe('a');
    expect(result.notTried).toEqual(['b']);
  });

  test('partial failure: definite failures are listed, the rest still run, no retries', async () => {
    const calls: string[] = [];
    const result = await runSequentialBatch(['a', 'b', 'c', 'd'], async (item) => {
      calls.push(item);
      if (item === 'b') return 'not_landed';
      if (item === 'c') return { outcome: 'not_sent', reason: 'cause_unavailable' };
      return 'landed';
    });
    expect(calls).toEqual(['a', 'b', 'c', 'd']); // each exactly once
    expect(result.landed).toEqual(['a', 'd']);
    expect(result.failed).toEqual([
      { item: 'b', outcome: 'not_landed' },
      { item: 'c', outcome: 'not_sent', reason: 'cause_unavailable' },
    ]);
    expect(result.unknown).toBeNull();
  });

  test('stop request takes effect before the next item, never mid-save', async () => {
    let stop = false;
    const tried: string[] = [];
    const result = await runSequentialBatch(['a', 'b', 'c'], async (item) => {
      tried.push(item);
      stop = true; // the student presses Stop while "a" is saving
      await tick();
      return 'landed';
    }, { shouldStop: () => stop });
    expect(tried).toEqual(['a']);
    expect(result.landed).toEqual(['a']);
    expect(result.notTried).toEqual(['b', 'c']);
    expect(result.stoppedByUser).toBe(true);
  });

  test('refuses a second batch while one is running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const first = runSequentialBatch(['a'], async () => { await gate; return 'landed' as const; });
    expect(isBatchRunning()).toBe(true);
    await expect(runSequentialBatch(['b'], async () => 'landed')).rejects.toBeInstanceOf(BatchAlreadyRunningError);
    release();
    await first;
    expect(isBatchRunning()).toBe(false);
  });

  test('empty batch does nothing', async () => {
    const result = await runSequentialBatch([], async () => 'landed');
    expect(result.results).toEqual([]);
  });
});

describe('createCauseWriter', () => {
  const choice = { value: 'Sygdom', label: 'Sygdom', note: 'Feber' };

  test('reads each registration\'s own form and saves through the single-save path', async () => {
    const fetched: string[] = [];
    const submitted: Array<[string, string]> = [];
    const write = createCauseWriter(choice, {
      fetchForm: async (url) => { fetched.push(url); return form({ editUrl: url }); },
      submit: async (f, aarsag, note) => { submitted.push([aarsag, note]); return 'landed' as WriteOutcome; },
    });
    const result = await runSequentialBatch([record('1', '2026-12-08', '2. modul'), record('2', '2026-12-08', '3. modul')], write);
    expect(fetched).toEqual([
      '/lectio/1/fravaer_aarsag.aspx?elevid=1&id=1',
      '/lectio/1/fravaer_aarsag.aspx?elevid=1&id=2',
    ]);
    expect(submitted).toEqual([['Sygdom', 'Feber'], ['Sygdom', 'Feber']]);
    expect(result.landed.length).toBe(2);
  });

  test('passes the single-save outcome through (unknown stops the batch)', async () => {
    const outcomes: WriteOutcome[] = ['landed', 'unknown', 'landed'];
    let i = 0;
    const write = createCauseWriter(choice, {
      fetchForm: async () => form(),
      submit: async () => outcomes[i++],
    });
    const items = [record('1', '2026-12-01', '1. modul'), record('2', '2026-12-02', '1. modul'), record('3', '2026-12-03', '1. modul')];
    const result = await runSequentialBatch(items, write);
    expect(i).toBe(2);
    expect(result.unknown?.absid).toBe('2');
    expect(result.notTried.map((r) => r.absid)).toEqual(['3']);
  });

  test('sends nothing when the form cannot be read', async () => {
    let submits = 0;
    const write = createCauseWriter(choice, { fetchForm: async () => null, submit: async () => { submits++; return 'landed'; } });
    expect(await write(record('1', '2026-12-01', '1. modul'), 0)).toEqual({ outcome: 'not_sent', reason: 'form_unavailable' });
    expect(submits).toBe(0);
  });

  test('sends nothing when the cause is not offered for that registration', async () => {
    let submits = 0;
    const write = createCauseWriter(choice, {
      fetchForm: async () => form({ availableAarsager: [{ value: '', label: '' }, { value: 'Andet', label: 'Andet' }] }),
      submit: async () => { submits++; return 'landed'; },
    });
    expect(await write(record('1', '2026-12-01', '1. modul'), 0)).toEqual({ outcome: 'not_sent', reason: 'cause_unavailable' });
    expect(submits).toBe(0);
  });

  test('matches the cause by its text when another form uses another value', async () => {
    let sent = '';
    const write = createCauseWriter(choice, {
      fetchForm: async () => form({ availableAarsager: [{ value: '7', label: 'Sygdom' }] }),
      submit: async (_f, aarsag) => { sent = aarsag; return 'landed'; },
    });
    expect(await write(record('1', '2026-12-01', '1. modul'), 0)).toEqual({ outcome: 'landed' });
    expect(sent).toBe('7');
  });

  test('never overwrites a cause that was set elsewhere meanwhile', async () => {
    let submits = 0;
    const write = createCauseWriter(choice, {
      fetchForm: async () => form({ currentAarsag: 'Andet' }),
      submit: async () => { submits++; return 'landed'; },
    });
    expect(await write(record('1', '2026-12-01', '1. modul'), 0)).toEqual({ outcome: 'not_sent', reason: 'has_other_cause' });
    expect(submits).toBe(0);
  });

  test('already saved exactly like this: landed without sending again', async () => {
    let submits = 0;
    const write = createCauseWriter(choice, {
      fetchForm: async () => form({ currentAarsag: 'Sygdom', currentNote: 'Feber\r\n' }),
      submit: async () => { submits++; return 'landed'; },
    });
    expect(await write(record('1', '2026-12-01', '1. modul'), 0)).toEqual({ outcome: 'landed' });
    expect(submits).toBe(0);
  });
});

describe('labels', () => {
  test('batchItemLabel', () => {
    expect(batchItemLabel({ dateISO: '2026-12-12', date: 'lø 12/12', uge: '', module: '2. modul' })).toBe('12/12 (2. modul)');
    expect(batchItemLabel({ dateISO: '', date: 'ti 8/12', uge: '', module: '3. modul' })).toBe('8/12 (3. modul)');
    expect(batchItemLabel({ dateISO: '', date: '', uge: 'Uge 50', module: '' })).toBe('Uge 50');
  });

  test('sortByDate puts the oldest first, then by module', () => {
    const sorted = sortByDate([
      record('a', '2026-12-08', '3. modul'),
      record('b', '2026-12-01', '1. modul'),
      record('c', '2026-12-08', '2. modul'),
    ]);
    expect(sorted.map((r) => r.absid)).toEqual(['b', 'c', 'a']);
  });
});
