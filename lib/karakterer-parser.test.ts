import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { canonicalColumnKey, parseKaraktererFromDOM } from './karakterer-parser';

// Synthetic markup mirroring Lectio's "Linjer på bevis" shape: each line has
// seven OnlyDesktop cells plus one OnlyMobile cell with nested mobile tables.
function mobileCell(fag: string, grade: string): string {
  const block = (title: string) => `
    <table class="ls-grades-mobile-table"><tbody class="noWrap">
      <tr><th colspan="2">${title}</th></tr>
      <tr><td>Karakter:</td><td>${grade}</td></tr>
      <tr><td>Vægt:</td><td>1</td></tr>
      <tr><td>ECTS:</td><td>C</td></tr>
    </tbody></table>`;
  return `<td class="OnlyMobile" colspan="7"><div>${fag}</div>
    <table class="ls-grades-mobile-table ls-grades-mobile-table-fixed"><tr>
      <td>${block('Årskarakter')}</td><td>${block('Eksamenskarakter')}</td>
    </tr></table></td>`;
}

function line(fag: string, aars: string, eks: string): string {
  return `<tr>
    <td class="noWrap OnlyDesktop">${fag}</td>
    <td class="OnlyDesktop noWrap">1</td><td class="OnlyDesktop noWrap">${aars}</td><td class="OnlyDesktop noWrap">C</td>
    <td class="OnlyDesktop noWrap">1</td><td class="OnlyDesktop noWrap">${eks}</td><td class="OnlyDesktop noWrap">C</td>
    ${mobileCell(fag, aars)}
  </tr>`;
}

const html = `<html><body>
  <div id="s_m_Content_Content_DiplomaTypeRepeater_ctl00_printareaDiplomaLines">
    <table class="ls-table-layout2">
      <tr class="OnlyDesktop"><th rowspan="2">Fag</th><th colspan="3">Årskarakter</th><th colspan="3">Eksamenskarakter</th></tr>
      <tr class="OnlyDesktop"><th>Vægt</th><th>Karakter</th><th>ECTS</th><th>Vægt</th><th>Karakter</th><th>ECTS</th></tr>
      ${line('Testfag A', '7', '')}
      ${line('Testfag B', '10', '12')}
      ${line('Testfag C', '4', '')}
    </table>
  </div>
  <span id="s_m_Content_Content_DiplomaTypeRepeater_ctl00_DiplomaTypeText">Bevistype: Testbevis</span>
</body></html>`;

describe('Linjer på bevis', () => {
  test('each line is parsed once; mobile-only rows are ignored', () => {
    const data = parseKaraktererFromDOM(parseHTML(html).document as unknown as Document);
    expect(data.diplomaTypes).toHaveLength(1);
    const lines = data.diplomaTypes[0].lines;
    expect(lines.map((l) => l.fag)).toEqual(['Testfag A', 'Testfag B', 'Testfag C']);
    expect(lines[1]).toEqual({
      fag: 'Testfag B',
      aarsVaegt: '1',
      aarsKarakter: '10',
      aarsECTS: 'C',
      eksVaegt: '1',
      eksKarakter: '12',
      eksECTS: 'C',
    });
    expect(lines.some((l) => /Karakter:|Årskarakter/.test(l.fag))).toBe(false);
    expect(data.diplomaTypes[0].name).toBe('Testbevis');
  });
});

describe('canonicalColumnKey (exact labels)', () => {
  test('maps the known Lectio labels', () => {
    expect(canonicalColumnKey('1.standpunkt')).toBe('1.standpunkt');
    expect(canonicalColumnKey('2. standpunkt')).toBe('2.standpunkt');
    expect(canonicalColumnKey('Årskarakter')).toBe('årskarakter');
    expect(canonicalColumnKey('Eksamens-/ årsprøvekarakter')).toBe('eksamenskarakter');
    expect(canonicalColumnKey('Afsluttende års-/standpunktskarakter')).toBe('afsluttende');
    expect(canonicalColumnKey('Intern prøve')).toBe('intern prøve');
  });
  test('prefix-sharing labels are not read as grade columns', () => {
    expect(canonicalColumnKey('Årskaraktertype')).toBe('årskaraktertype');
    expect(canonicalColumnKey('Eksamensform')).toBe('eksamensform');
    expect(canonicalColumnKey('1.standpunkt note')).toBe('1-standpunkt-note');
  });
});
