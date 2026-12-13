import { beforeEach, describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { schoolYearLabel } from './school-year';
import {
  canSwitchSchoolYear,
  resetSchoolYearSwitchForTests,
  switchSchoolYear,
  type SchoolYearSwitchDeps,
} from './school-year-switch';

// Synthetic markup mirroring Lectio's header select inside #aspnetForm
// (structure only, see lib/school-year.ts).
function page(selected: number, options: number[], opts: { disabled?: boolean; inForm?: boolean } = {}): Document {
  const attrs = opts.disabled ? ' disabled="disabled" class="aspNetDisabled yearselect"' : ' class="yearselect"';
  const select = `<select name="s$m$ChooseTerm$term" onchange="x()" id="s_m_ChooseTerm_term"${attrs}>${options
    .map((y) => `<option${y === selected ? ' selected="selected"' : ''} value="${y}">${schoolYearLabel(y)}</option>`)
    .join('')}</select>`;
  const header = `<header><div class="ls-master-header">${select}</div></header>`;
  const body = opts.inForm === false
    ? `${header}<form id="aspnetForm"></form>`
    : `<form id="aspnetForm" method="post">${header}</form>`;
  return parseHTML(`<html><body>${body}</body></html>`).document as unknown as Document;
}

const selectedYear = (doc: Document) =>
  doc.querySelector('#s_m_ChooseTerm_term option[selected]')?.getAttribute('value') ?? null;

function fakeDeps(doc: Document, submitOk = true) {
  const log: string[] = [];
  const deps: SchoolYearSwitchDeps = {
    doc,
    exclusive: async (task) => { log.push('slot'); return task(); },
    pauseBackground: (reason) => log.push(`pause:${reason}`),
    submit: (target) => {
      const value = selectedYear(doc);
      log.push(`submit:${target}:${value}`);
      return submitOk;
    },
    waitForUnload: async () => { log.push('wait'); },
  };
  return { deps, log };
}

beforeEach(() => resetSchoolYearSwitchForTests());

describe('canSwitchSchoolYear', () => {
  test('needs Lectio\'s enabled menu inside the ASP.NET form', () => {
    expect(canSwitchSchoolYear(page(2026, [2026, 2025]))).toBe(true);
    expect(canSwitchSchoolYear(page(2026, [2026], { disabled: true }))).toBe(false);
    expect(canSwitchSchoolYear(page(2026, [2026, 2025], { inForm: false }))).toBe(false);
    expect(canSwitchSchoolYear(parseHTML('<html><body></body></html>').document as unknown as Document)).toBe(false);
  });
});

describe('switchSchoolYear', () => {
  test('selects the year and posts Lectio\'s own control in one queue slot, background paused first', async () => {
    const doc = page(2026, [2026, 2025]);
    const { deps, log } = fakeDeps(doc);
    expect(await switchSchoolYear(2025, deps)).toBe('submitted');
    expect(log).toEqual(['slot', 'pause:school-year-switch', 'submit:s$m$ChooseTerm$term:2025', 'wait']);
  });

  test('never posts for an unchanged, unknown or unavailable year', async () => {
    const same = fakeDeps(page(2026, [2026, 2025]));
    expect(await switchSchoolYear(2026, same.deps)).toBe('unchanged');
    expect(same.log).toEqual([]);

    const unknown = fakeDeps(page(2026, [2026, 2025]));
    expect(await switchSchoolYear(2019, unknown.deps)).toBe('invalid-year');
    expect(unknown.log).toEqual([]);

    const disabled = fakeDeps(page(2026, [2026], { disabled: true }));
    expect(await switchSchoolYear(2025, disabled.deps)).toBe('unavailable');
    expect(disabled.log).toEqual([]);
  });

  test('restores the previous selection when the postback cannot be submitted', async () => {
    const doc = page(2026, [2026, 2025]);
    const { deps } = fakeDeps(doc, false);
    expect(await switchSchoolYear(2025, deps)).toBe('failed');
    expect(selectedYear(doc)).toBe('2026');
  });

  test('a second click while one switch is pending is ignored', async () => {
    const doc = page(2025, [2026, 2025]);
    let release: () => void = () => {};
    const { deps, log } = fakeDeps(doc);
    deps.waitForUnload = () => new Promise<void>((resolve) => { release = resolve; });
    const first = switchSchoolYear(2026, deps);
    expect(await switchSchoolYear(2026, deps)).toBe('busy');
    release();
    expect(await first).toBe('submitted');
    expect(log.filter((l) => l.startsWith('submit')).length).toBe(1);
  });
});
