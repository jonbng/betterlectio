import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { afvigelseInfo, parseModulregnskabDocument, parsePercentText } from './modulregnskab-fetch';

// Anonymized excerpt of subnav/modulregnskab.aspx (Lectio 24.092): same
// table shape, ids and classes as a real page; hold and teacher names are
// made up.
const HEADER = `
  <tr>
    <th id="s_m_Content_Content_holdtime_normerettd" valign="middle" rowspan="2">
      Holdelement</th><th colspan="2">Undervisning</th><th colspan="2">Anden aktivitet</th><th valign="top" rowspan="2">Total</th><th valign="top" rowspan="2">Holdnorm /<br /> Lærernorm</th><th valign="top" rowspan="2">Afvigelse</th>
  </tr><tr>
    <th>Afholdt</th><th>Planlagt</th><th>Afholdt</th><th class="borderRight">Planlagt</th>
  </tr>`;

const td = (v: string) => `<td align="center" valign="middle">${v}</td>`;
const row = (label: string, values: string[]) => `<tr><td valign="middle">${label}</td>${values.map(td).join('')}</tr>`;
const teacher = (name: string, values: string[]) => row(`<DIV class='IndentedBlock'>${name}</DIV>`, values);
const uncredited = (values: string[]) => row(`<DIV class='IndentedBlock'><i>Uden lærerkreditering</i></DIV>`, values);

function page(body: string, header = HEADER): Document {
  const html = `<!doctype html><html><body>
    <div id="s_m_HeaderContent_MainTitle">Holdet 2x En - Modulregnskab</div>
    <table id="s_m_Content_Content_afholdtelektionertbl" class="ls-table-layout2">${header}${body}</table>
  </body></html>`;
  return parseHTML(html).document as unknown as Document;
}

const REAL_SHAPE = [
  row('2x En', ['23', '36', '0', '0', '59', '56', '5,4%']),
  uncredited(['0', '0', '0', '0', '0', '', '']),
  teacher('Anna Aagaard (AA)', ['1', '0', '0', '0', '1', '0', '']),
  teacher('Bo Bertelsen (BB)', ['23', '36', '0', '0', '59', '56', '']),
  teacher('Carl Christoffersen (CC)', ['1', '0', '0', '0', '1', '0', '']),
].join('');

describe('parseModulregnskab', () => {
  test('reads the hold total row by header text, with teacher rows and the uncredited row next to it', () => {
    const data = parseModulregnskabDocument(page(REAL_SHAPE), '123');
    expect(data.holdName).toBe('2x En');
    expect(data.holdRow).toEqual({
      kind: 'hold',
      label: '2x En',
      undervisningAfholdt: 23,
      undervisningPlanlagt: 36,
      andenAfholdt: 0,
      andenPlanlagt: 0,
      total: 59,
      norm: 56,
      afvigelse: '5,4%',
    });
    expect(data.breakdown.map((r) => r.kind)).toEqual(['uden-kreditering', 'teacher', 'teacher', 'teacher']);
    expect(data.breakdown[2].label).toBe('Bo Bertelsen (BB)');
    expect(afvigelseInfo(data.holdRow)).toEqual({ value: 5.4, status: 'ok' });
  });

  test('a teacher row with a 0 lærernorm never becomes the hold row', () => {
    const data = parseModulregnskabDocument(page(REAL_SHAPE), '123');
    for (const r of data.breakdown) expect(r.kind).not.toBe('hold');
    expect(data.holdRow?.norm).toBe(56);
  });

  test('shows no percentage when the holdnorm is 0 (Lectio says 100 %)', () => {
    const data = parseModulregnskabDocument(page(row('2x Ma', ['20', '40', '0', '0', '60', '0', '100%'])), '1');
    expect(data.holdRow?.afvigelse).toBe('100%');
    expect(afvigelseInfo(data.holdRow)).toEqual({ value: null, status: 'no-norm' });
  });

  test('shows no percentage when the norm cell is empty', () => {
    const data = parseModulregnskabDocument(page(row('2x Ma', ['20', '40', '0', '0', '60', '', '100%'])), '1');
    expect(afvigelseInfo(data.holdRow).status).toBe('no-norm');
  });

  test('a hold with no modules yet is not "−100 %"', () => {
    const data = parseModulregnskabDocument(page(row('2x Ma', ['0', '0', '0', '0', '0', '56', '-100%'])), '1');
    expect(afvigelseInfo(data.holdRow)).toEqual({ value: null, status: 'no-modules' });
  });

  test('picks columns by header text when a school has an extra column', () => {
    const header = `
      <tr><th rowspan="2">Holdelement</th><th colspan="3">Undervisning</th><th colspan="2">Anden aktivitet</th><th rowspan="2">Total</th><th rowspan="2">Holdnorm</th><th rowspan="2">Afvigelse</th></tr>
      <tr><th>Afholdt</th><th>Aflyst</th><th>Planlagt</th><th>Afholdt</th><th>Planlagt</th></tr>`;
    const data = parseModulregnskabDocument(page(row('2x Fy', ['30', '2', '40', '1', '0', '71', '75', '-5,3%']), header), '1');
    expect(data.holdRow).toMatchObject({
      undervisningAfholdt: 30,
      undervisningPlanlagt: 40,
      andenAfholdt: 1,
      andenPlanlagt: 0,
      total: 71,
      norm: 75,
      afvigelse: '-5,3%',
    });
    expect(afvigelseInfo(data.holdRow)).toEqual({ value: -5.3, status: 'ok' });
  });

  test('picks columns by header text when a school has no "Anden aktivitet" group', () => {
    const header = `
      <tr><th rowspan="2">Holdelement</th><th colspan="2">Undervisning</th><th rowspan="2">Total</th><th rowspan="2">Holdnorm</th><th rowspan="2">Afvigelse</th></tr>
      <tr><th>Afholdt</th><th>Planlagt</th></tr>`;
    const data = parseModulregnskabDocument(page(row('2x Bi', ['10', '20', '30', '40', '-25%']), header), '1');
    expect(data.holdRow).toMatchObject({ undervisningAfholdt: 10, undervisningPlanlagt: 20, andenAfholdt: null, total: 30, norm: 40 });
    expect(afvigelseInfo(data.holdRow).value).toBe(-25);
  });

  test('computes the deviation from total and norm when Lectio leaves the cell empty', () => {
    const data = parseModulregnskabDocument(page(row('2x Ke', ['10', '10', '0', '0', '20', '25', ''])), '1');
    expect(afvigelseInfo(data.holdRow).value).toBeCloseTo(-20, 5);
  });

  test('the first non-indented row is the hold total', () => {
    const body = row('2x Da', ['5', '5', '0', '0', '10', '10', '0%']) + row('Ekstra', ['1', '1', '0', '0', '2', '0', '']);
    const data = parseModulregnskabDocument(page(body), '1');
    expect(data.holdRow?.label).toBe('2x Da');
    expect(data.breakdown[0].kind).toBe('unknown');
  });

  test('no table → no hold row', () => {
    const doc = parseHTML('<html><body><p>Fejl</p></body></html>').document as unknown as Document;
    expect(parseModulregnskabDocument(doc, '7')).toEqual({ holdelementId: '7', holdName: '7', holdRow: null, breakdown: [] });
    expect(afvigelseInfo(null).status).toBe('no-data');
  });
});

describe('parsePercentText', () => {
  test('Danish and signed percentages', () => {
    expect(parsePercentText('5,4%')).toBe(5.4);
    expect(parsePercentText('-12,5 %')).toBe(-12.5);
    expect(parsePercentText('−3%')).toBe(-3);
    expect(parsePercentText('')).toBeNull();
    expect(parsePercentText('n/a')).toBeNull();
  });
});
