import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  PageHealthError,
  assertPageHealth,
  checkBeskeder,
  checkBeskederThread,
  checkForside,
  checkFravaer,
  checkKarakterer,
  checkLektier,
  checkMembers,
  checkOpgaver,
  checkProfil,
  contextCardTableRows,
  coverage,
  dataRowCount,
  findTablesByHeaders,
  isPageHealthError,
} from './page-health';

function doc(html: string): Document {
  return new DOMParser().parseFromString(
    `<html><body>${html}</body></html>`,
    'text/html',
  ) as unknown as Document;
}

const opgaverTable = (id: string, rows: number) => `
  <table id="${id}">
    <tr><th>Uge</th><th>Hold</th><th>Opgavetitel</th><th>Frist</th></tr>
    ${Array.from({ length: rows }, (_, i) => `<tr><td>${i}</td><td>1x MA</td><td>Opgave ${i}</td><td>1/1-2027</td></tr>`).join('')}
  </table>`;

const entry = (title = 'Opgave') => ({ title, deadline: new Date(2027, 0, 1) });

describe('coverage', () => {
  test('empty native page is healthy', () => {
    assert.deepEqual(coverage('x', 0, 0), { ok: true });
  });
  test('native content but nothing parsed fails', () => {
    assert.deepEqual(coverage('x', 0, 3), { ok: false, reason: 'x_empty' });
  });
  test('less than half of a list fails', () => {
    assert.deepEqual(coverage('x', 3, 10), { ok: false, reason: 'x_partial' });
    assert.deepEqual(coverage('x', 6, 10), { ok: true });
  });
  test('small lists do not trip the partial rule', () => {
    assert.deepEqual(coverage('x', 1, 3), { ok: true });
  });
});

describe('dataRowCount', () => {
  test('ignores header rows, empty rows and nested tables', () => {
    const d = doc(`
      <table id="t">
        <tr><th>A</th><th>B</th></tr>
        <tr><td>1</td><td>2</td></tr>
        <tr><td></td><td></td></tr>
        <tr><th>Row header</th><td>value</td></tr>
        <tr><td><table><tr><td>x</td><td>y</td></tr></table></td><td>z</td></tr>
      </table>`);
    assert.equal(dataRowCount(d.getElementById('t')), 3);
  });
});

describe('opgaver contract', () => {
  test('healthy when parsed matches the native table', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGV', 5));
    assert.deepEqual(checkOpgaver(d, Array.from({ length: 5 }, () => entry())), { ok: true });
  });
  test('catches a renamed table id via its header text', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGrid', 5));
    assert.deepEqual(checkOpgaver(d, []), { ok: false, reason: 'opgaver_empty' });
  });
  test('student without assignments is healthy', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGV', 0));
    assert.deepEqual(checkOpgaver(d, []), { ok: true });
  });
  test('flags entries with missing required fields', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGV', 2));
    const bad = [{ title: '', deadline: new Date('nope') }, { title: '', deadline: new Date('nope') }];
    assert.deepEqual(checkOpgaver(d, bad), { ok: false, reason: 'opgaver_fields_missing' });
  });
});

describe('lektier contract', () => {
  const page = (rows: number) => `
    <table id="s_m_Content_Content_MaterialLektieOverblikGV">
      <tr><th>Dato</th><th>Aktivitet</th><th>Note &amp; Lektier</th></tr>
      ${Array.from({ length: rows }, () => '<tr><td>Ma 1/1</td><td><a class="s2skemabrik" href="#">MA</a></td><td>Læs s. 1</td></tr>').join('')}
    </table>`;
  test('fails when bricks exist but nothing parsed', () => {
    assert.deepEqual(checkLektier(doc(page(3)), []), { ok: false, reason: 'lektier_empty' });
  });
  test('empty homework list is healthy', () => {
    assert.deepEqual(checkLektier(doc(page(0)), []), { ok: true });
  });
  test('invalid dates fail', () => {
    const entries = [{ date: new Date('x'), activityUrl: '/a' }];
    assert.deepEqual(checkLektier(doc(page(1)), entries), { ok: false, reason: 'lektier_invalid_date' });
  });
});

describe('karakterer contract', () => {
  const page = `
    <table id="s_m_Content_Content_karakterView_KarakterGV">
      <tr><th>Hold</th><th>Fag</th><th>Årskarakter</th></tr>
      <tr><td>1x MA</td><td>Matematik</td><td>7</td></tr>
    </table>`;
  test('table with rows but no columns parsed fails', () => {
    assert.deepEqual(checkKarakterer(doc(page), { columns: [], grades: [] }), {
      ok: false,
      reason: 'karakterer_no_columns',
    });
  });
  test('no grade table is healthy (new students)', () => {
    assert.deepEqual(checkKarakterer(doc('<p>Ingen karakterer</p>'), { columns: [], grades: [] }), { ok: true });
  });
});

describe('beskeder contracts', () => {
  test('folder tree present but no folders parsed fails', () => {
    const d = doc('<div><div lec-role="treeviewnodecontainer">Nyeste</div></div>');
    assert.deepEqual(checkBeskeder(d, { threads: [], folders: [] }), {
      ok: false,
      reason: 'beskeder_folders_empty',
    });
  });
  test('thread with native messages but none parsed fails', () => {
    const d = doc('<div id="GridRowMessage"><div class="message-thread-message-sender">A, 1-1-2027 10:00</div></div>');
    assert.deepEqual(checkBeskederThread(d, { messages: [] }), { ok: false, reason: 'thread_messages_empty' });
  });
  test('reply form row is not counted as a message', () => {
    const d = doc('<div id="GridRowMessage" class="noprint"></div>');
    assert.deepEqual(checkBeskederThread(d, { messages: [] }), { ok: true });
  });
});

describe('members contract', () => {
  test('context-card rows but nothing parsed fails', () => {
    const d = doc(`<table><tr><td data-lectiocontextcard="S123">x</td><td>Ada</td></tr></table>`);
    assert.deepEqual(checkMembers(d, []), { ok: false, reason: 'members_empty' });
  });
});

describe('profil contract', () => {
  const empty = { firstName: '', lastName: '', fullName: '', email: '', phone: '', address: '' };
  test('all fields empty fails', () => {
    assert.deepEqual(checkProfil(empty), { ok: false, reason: 'profil_all_fields_empty' });
  });
  test('name present passes', () => {
    assert.deepEqual(checkProfil({ ...empty, firstName: 'Ada' }), { ok: true });
  });
});

describe('forside contract', () => {
  test('lektier island rows with links but nothing parsed fails', () => {
    const d = doc(`<div id="s_m_Content_Content_LektierIsland_pa"><table><tr><td><a href="/x">MA</a></td></tr></table></div>`);
    assert.deepEqual(checkForside(d, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] }), {
      ok: false,
      reason: 'forside_lektier_empty',
    });
  });
  test('empty-state rows without links are healthy', () => {
    const d = doc(`<div id="s_m_Content_Content_LektierIsland_pa"><table><tr><td>Ingen lektier</td></tr></table></div>`);
    assert.deepEqual(checkForside(d, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] }), { ok: true });
  });
});

describe('assertPageHealth', () => {
  test('throws a recognisable PageHealthError', () => {
    assert.throws(() => assertPageHealth('opgaver', { ok: false, reason: 'opgaver_empty' }), (err) => {
      assert.ok(isPageHealthError(err));
      assert.equal((err as PageHealthError).reason, 'opgaver_empty');
      return true;
    });
    assert.doesNotThrow(() => assertPageHealth('opgaver', { ok: true }));
  });
});

describe('findTablesByHeaders (exact)', () => {
  test('"Karakter" does not match a "Karaktertype"-only table', () => {
    const d = doc(`
      <table id="types"><tr><th>Hold</th><th>Karaktertype</th></tr><tr><td>a</td><td>b</td></tr></table>
      <table id="grades"><tr><th>Hold</th><th>Karaktertype</th><th>Karakter</th></tr><tr><td>a</td><td>b</td><td>7</td></tr></table>`);
    assert.deepEqual(findTablesByHeaders(d, ['hold', 'karakter']).map((t) => t.id), ['grades']);
  });
  test('alternatives cover renamed headers', () => {
    const d = doc(`<table id="l"><tr><th>Dato</th><th>Aktivitet</th><th>Note &amp; Lektier</th></tr></table>`);
    assert.equal(findTablesByHeaders(d, ['dato', 'aktivitet', 'lektier']).length, 0);
    assert.equal(findTablesByHeaders(d, ['dato', 'aktivitet', ['note & lektier', 'lektier']]).length, 1);
  });
});

// Fraværsårsager coverage is tested against the real row shape in
// page-health-fravaer.test.ts; these cover the oversigt hold signal.
describe('checkFravaer oversigt', () => {
  const empty = { holds: [], records: [], missingReasons: [] };
  const items = (n: number) => Array.from({ length: n }, () => ({}));
  const holdRow = (i: number) =>
    `<tr><td><a href="/lectio/1/fravaer_elevhold.aspx?holdelementid=${i}" data-lectioContextCard="HE${i}">Hold ${i}</a></td><td>0/8</td><td>1,0%</td></tr>`;
  const brickRow = (i: number) =>
    `<tr><td>50</td><td><a class="s2skemabrik s2brik" href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=${i}"><span data-lectioContextCard="HE${i % 2}">2v HI</span></a></td><td>Fravær 100%</td></tr>`;

  test('renamed table id AND headers still fail loudly via hold context cards', () => {
    const d = doc(`<table id="s_m_Content_Content_Renamed"><tr><th>Holdnavn</th><th>Fremmøde</th><th>Procent</th></tr>${[1, 2, 3, 4, 5].map(holdRow).join('')}</table>`);
    assert.equal(contextCardTableRows(d, 'HE'), 5);
    assert.deepEqual(checkFravaer(d, empty, true), { ok: false, reason: 'fravaer_holds_empty' });
    assert.deepEqual(checkFravaer(d, { ...empty, holds: items(2) }, true), { ok: false, reason: 'fravaer_holds_partial' });
  });
  test('a complete parse passes and a page without holds passes', () => {
    const d = doc(`<table><tr><th>Hold</th><th>Almindeligt fravær</th></tr>${[1, 2, 3].map(holdRow).join('')}<tr><td>Samlet</td><td>0/24</td><td>1,0%</td></tr></table>`);
    assert.equal(contextCardTableRows(d, 'HE'), 3);
    assert.deepEqual(checkFravaer(d, { ...empty, holds: items(3) }, true), { ok: true });
    assert.deepEqual(checkFravaer(doc('<p>Ingen hold</p>'), empty, true), { ok: true });
  });
  test('hold names inside schedule bricks (one per registration) are not hold rows', () => {
    // A registration list names the hold of every module; 9 registrations
    // over 2 holds must not make a 3-hold parse look partial.
    const d = doc(`
      <table id="s_m_Content_Content_ElevUpdatePanel_FravaerOversigt_SFTabStudentAbsenceDataTable">
        <tr><th>Hold</th><th>Almindeligt fravær</th></tr>${[1, 2, 3].map(holdRow).join('')}
      </table>
      <table id="s_m_Content_Content_SomeNewRegistrationsList">${Array.from({ length: 9 }, (_, i) => brickRow(i)).join('')}</table>`);
    assert.equal(contextCardTableRows(d, 'HE'), 3);
    assert.deepEqual(checkFravaer(d, { ...empty, holds: items(3) }, true), { ok: true });
  });
  test('only the first cell counts, and other card kinds are ignored', () => {
    const d = doc(`<table>
      <tr><td>21-10-2026</td><td><span data-lectioContextCard="HE1">2v HI</span></td></tr>
      <tr><td><span data-lectioContextCard="T1">EF</span></td><td>Andet</td></tr>
    </table>`);
    assert.equal(contextCardTableRows(d, 'HE'), 0);
    assert.equal(contextCardTableRows(d, 'T'), 1);
  });
  test('nested tables count their own rows only', () => {
    const d = doc(`<table><tr><td><table>${[1, 2].map(holdRow).join('')}</table></td></tr></table>`);
    assert.equal(contextCardTableRows(d, 'HE'), 2);
  });
});
