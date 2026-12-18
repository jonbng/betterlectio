// Regression tests for the fravær health contract. In 0.0.50 the contract
// compared the de-duplicated `records` list with every native registration
// row, so students with many missing absence reasons were sent back to
// native Lectio (`fravaer_records_partial` / `fravaer_records_empty`).
// The row markup below follows the anonymized corpus fixture
// test-corpus/fixtures/fravaer-aarsager/24.092-real.html.
import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { parseFravaersaarsager } from './fravaer-parse';
import { checkFravaer } from './page-health';

const brick = (id: number) => `<a href="/lectio/999/aktivitet/aktivitetforside2.aspx?absid=${id}" class="s2skemabrik s2brik" data-brikid="ABS${id}" data-tooltip="8/12-2026 12:25 til 14:05&#10;Hold: 2v HI">
  <div><div class="s2skemabrikcontent OnlyDesktop">ti 8/12 3. modul - <span data-lectioContextCard="HE1">2v HI</span> • <span data-lectioContextCard="T1">OS</span> • 25</div></div></a>`;
const edit = (id: number) => `<div class="buttonicon"><a href="/lectio/999/fravaer_aarsag.aspx?elevid=1&id=${id}">edit</a></div>`;

const mainRow = (id: number, missing: boolean) => `<tr>
  <td class="OnlyDesktop">50</td><td>${brick(id)}</td>
  <td class="OnlyDesktop">Fravær 100%</td>
  <td class="OnlyDesktop"><span class="noWrap">8/12-2026</span> OS</td>
  <td class="OnlyDesktop"></td>
  <td class="OnlyDesktop">${missing ? '(Mangler årsag)' : 'Sygdom'}<br></td>
  <td class="OnlyMobile">100% ${edit(id)}</td>
  <td class="OnlyDesktop">${edit(id)}</td>
</tr>`;
const missingRow = (id: number) => `<tr>
  <td class="OnlyDesktop">50</td><td>${brick(id)}</td>
  <td class="OnlyDesktop">Fravær 100%</td>
  <td class="OnlyDesktop"></td>
  <td class="OnlyMobile">100% ${edit(id)}</td>
  <td class="OnlyDesktop">${edit(id)}</td>
</tr>`;

/** Fraværsårsager page where Lectio repeats each missing-reason row in the full table. */
function aarsagerPage(answered: number, missing: number, opts: { breakMainTable?: boolean } = {}): Document {
  const answeredIds = Array.from({ length: answered }, (_, i) => 1000 + i);
  const missingIds = Array.from({ length: missing }, (_, i) => 5000 + i);
  const missingTable = missing
    ? missingIds.map(missingRow).join('')
    : '<tr><td colspan="5" class="noRecord">Ingen registreringer</td></tr>';
  let mainRows = [...missingIds.map((id) => mainRow(id, true)), ...answeredIds.map((id) => mainRow(id, false))].join('');
  // Simulate a Lectio markup change the parser can't read (no edit link).
  if (opts.breakMainTable) mainRows = mainRows.replace(/fravaer_aarsag\.aspx/g, 'fravaer_redigering.aspx');
  const html = `<html><body>
    <table id="s_m_Content_Content_FatabMissingAarsagerGV">
      <tr><th class="OnlyDesktop">Uge</th><th>Aktivitet</th><th class="OnlyDesktop">Fravær</th><th class="OnlyDesktop">Bemærkning</th><th class="OnlyMobile">Fravær</th><th class="OnlyDesktop">&#160;</th></tr>
      ${missingTable}
    </table>
    <table id="s_m_Content_Content_FatabAbsenceFravaerGV">
      <tr><th class="OnlyDesktop">Uge</th><th>Aktivitet</th><th class="OnlyDesktop">Fravær</th><th class="OnlyDesktop">Registreret</th><th class="OnlyDesktop">Bemærkning</th><th class="OnlyDesktop">Fraværsårsag<br>Kommentar</th><th class="OnlyMobile">Fravær</th><th class="OnlyDesktop">&#160;</th></tr>
      ${mainRows}
    </table>
  </body></html>`;
  return parseHTML(html).document as unknown as Document;
}

function check(doc: Document) {
  const parsed = parseFravaersaarsager(doc);
  return { parsed, health: checkFravaer(doc, { holds: [], ...parsed }, false) };
}

describe('fravær contract counts every native row once', () => {
  test('the fixture shape parses into deduplicated records', () => {
    const { parsed } = check(aarsagerPage(3, 10));
    expect(parsed.records.length).toBe(3);
    expect(parsed.missingReasons.length).toBe(10);
  });

  test('many missing reasons, few answered rows: healthy (was fravaer_records_partial)', () => {
    expect(check(aarsagerPage(3, 10)).health).toEqual({ ok: true });
    expect(check(aarsagerPage(1, 40)).health).toEqual({ ok: true });
  });

  test('only missing reasons: healthy (was fravaer_records_empty)', () => {
    expect(check(aarsagerPage(0, 6)).health).toEqual({ ok: true });
  });

  test('no missing reasons and no registrations: healthy', () => {
    expect(check(aarsagerPage(12, 0)).health).toEqual({ ok: true });
    expect(check(aarsagerPage(0, 0)).health).toEqual({ ok: true });
  });

  test('main table the parser cannot read still fails', () => {
    // Every row loses its edit link: both tables parse to nothing.
    expect(check(aarsagerPage(8, 0, { breakMainTable: true })).health).toEqual({
      ok: false,
      reason: 'fravaer_records_empty',
    });
  });

  test('missing-reasons table the parser cannot read still fails', () => {
    const doc = aarsagerPage(5, 6);
    const parsed = parseFravaersaarsager(doc);
    expect(checkFravaer(doc, { holds: [], records: parsed.records, missingReasons: [] }, false)).toEqual({
      ok: false,
      reason: 'fravaer_missing_reasons_empty',
    });
  });

  test('answered rows lost while missing rows parse still fails', () => {
    const doc = aarsagerPage(10, 4);
    const parsed = parseFravaersaarsager(doc);
    expect(checkFravaer(doc, { holds: [], records: parsed.records.slice(0, 2), missingReasons: parsed.missingReasons }, false)).toEqual({
      ok: false,
      reason: 'fravaer_records_partial',
    });
  });
});
