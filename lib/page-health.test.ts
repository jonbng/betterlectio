import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  FORSIDE_CARDS,
  HEALTH_KINDS,
  LEGACY_REASONS,
  PageHealthError,
  assertPageHealth,
  checkFravaerSibling,
  checkSchedule,
  forsideNativeRows,
  healthFailure,
  isValidCheckName,
  parserAnchorFound,
  splitReason,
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
  unhealthy,
  type PageHealth,
} from './page-health';

/** Reason of a failed check, or null when healthy. */
const failed = (result: PageHealth) => (result.ok ? null : result.reason);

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
    assert.equal(failed(coverage('x', 0, 3)), 'x_empty');
  });
  test('less than half of a list fails', () => {
    assert.equal(failed(coverage('x', 3, 10)), 'x_partial');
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
    assert.equal(failed(checkOpgaver(d, [])), 'opgaver_empty');
  });
  test('student without assignments is healthy', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGV', 0));
    assert.deepEqual(checkOpgaver(d, []), { ok: true });
  });
  test('flags entries with missing required fields', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGV', 2));
    const bad = [{ title: '', deadline: new Date('nope') }, { title: '', deadline: new Date('nope') }];
    assert.equal(failed(checkOpgaver(d, bad)), 'opgaver_fields_missing');
  });
});

describe('lektier contract', () => {
  const page = (rows: number) => `
    <table id="s_m_Content_Content_MaterialLektieOverblikGV">
      <tr><th>Dato</th><th>Aktivitet</th><th>Note &amp; Lektier</th></tr>
      ${Array.from({ length: rows }, () => '<tr><td>Ma 1/1</td><td><a class="s2skemabrik" href="#">MA</a></td><td>Læs s. 1</td></tr>').join('')}
    </table>`;
  test('fails when bricks exist but nothing parsed', () => {
    assert.equal(failed(checkLektier(doc(page(3)), [])), 'lektier_empty');
  });
  test('empty homework list is healthy', () => {
    assert.deepEqual(checkLektier(doc(page(0)), []), { ok: true });
  });
  test('invalid dates fail', () => {
    const entries = [{ date: new Date('x'), activityUrl: '/a' }];
    assert.equal(failed(checkLektier(doc(page(1)), entries)), 'lektier_invalid_date');
  });
});

describe('karakterer contract', () => {
  const page = `
    <table id="s_m_Content_Content_karakterView_KarakterGV">
      <tr><th>Hold</th><th>Fag</th><th>Årskarakter</th></tr>
      <tr><td>1x MA</td><td>Matematik</td><td>7</td></tr>
    </table>`;
  test('table with rows but no columns parsed fails', () => {
    assert.equal(failed(checkKarakterer(doc(page), { columns: [], grades: [] })), 'karakterer_no_columns');
  });
  test('no grade table is healthy (new students)', () => {
    assert.deepEqual(checkKarakterer(doc('<p>Ingen karakterer</p>'), { columns: [], grades: [] }), { ok: true });
  });
});

describe('beskeder contracts', () => {
  test('folder tree present but no folders parsed fails', () => {
    const d = doc('<div><div lec-role="treeviewnodecontainer">Nyeste</div></div>');
    assert.equal(failed(checkBeskeder(d, { threads: [], folders: [] })), 'beskeder_folders_empty');
  });
  test('thread with native messages but none parsed fails', () => {
    const d = doc('<div id="GridRowMessage"><div class="message-thread-message-sender">A, 1-1-2027 10:00</div></div>');
    assert.equal(failed(checkBeskederThread(d, { messages: [] })), 'thread_messages_empty');
  });
  test('reply form row is not counted as a message', () => {
    const d = doc('<div id="GridRowMessage" class="noprint"></div>');
    assert.deepEqual(checkBeskederThread(d, { messages: [] }), { ok: true });
  });
});

describe('members contract', () => {
  test('context-card rows but nothing parsed fails', () => {
    const d = doc(`<table><tr><td data-lectiocontextcard="S123">x</td><td>Ada</td></tr></table>`);
    assert.equal(failed(checkMembers(d, [])), 'members_empty');
  });
});

describe('profil contract', () => {
  const empty = { firstName: '', lastName: '', fullName: '', email: '', phone: '', address: '' };
  test('all fields empty fails', () => {
    assert.equal(failed(checkProfil(empty)), 'profil_all_fields_empty');
  });
  test('name present passes', () => {
    assert.deepEqual(checkProfil({ ...empty, firstName: 'Ada' }), { ok: true });
  });
});

describe('forside contract', () => {
  test('lektier island rows with links but nothing parsed fails', () => {
    const d = doc(`<div id="s_m_Content_Content_LektierIsland_pa"><table><tr><td><a href="/x">MA</a></td></tr></table></div>`);
    assert.equal(failed(checkForside(d, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] })), 'forside_lektier_empty');
  });
  test('empty-state rows without links are healthy', () => {
    const d = doc(`<div id="s_m_Content_Content_LektierIsland_pa"><table><tr><td>Ingen lektier</td></tr></table></div>`);
    assert.deepEqual(checkForside(d, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] }), { ok: true });
  });
});

describe('assertPageHealth', () => {
  test('throws a recognisable PageHealthError', () => {
    assert.throws(() => assertPageHealth('opgaver', unhealthy('opgaver_empty')), (err) => {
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
    assert.equal(failed(checkFravaer(d, empty, true)), 'fravaer_holds_empty');
    assert.equal(failed(checkFravaer(d, { ...empty, holds: items(2) }, true)), 'fravaer_holds_partial');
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

describe('structured failures', () => {
  test('coverage failures carry check, kind and the native count; reason stays check_kind', () => {
    assert.deepEqual(coverage('fravaer_records', 0, 7), {
      ok: false, reason: 'fravaer_records_empty', check: 'fravaer_records', kind: 'empty', nativeRows: 7,
    });
    assert.deepEqual(coverage('opgaver', 1, 10), {
      ok: false, reason: 'opgaver_partial', check: 'opgaver', kind: 'partial', nativeRows: 10,
    });
  });

  test('every legacy reason string is byte-identical to before', () => {
    // The reasons 0.0.50 sent, as remote-config keys and dashboards know them.
    const legacy = [
      'lektier_empty', 'lektier_partial', 'lektier_invalid_date', 'opgaver_empty', 'opgaver_fields_missing',
      'karakterer_no_columns', 'karakterer_empty', 'beskeder_threads_empty', 'beskeder_folders_empty',
      'thread_messages_empty', 'thread_sender_missing', 'members_empty', 'dokumenter_files_empty',
      'dokumenter_folders_empty', 'profil_all_fields_empty', 'profil_name_missing', 'fravaer_holds_empty',
      'fravaer_records_partial', 'fravaer_missing_reasons_empty', 'forside_aktuel_empty', 'fravaer_oversigt_was_nonempty',
    ];
    for (const reason of legacy) {
      const failure = unhealthy(reason);
      assert.equal(failure.reason, reason);
      assert.ok(isValidCheckName(failure.check), reason);
      assert.ok(HEALTH_KINDS.includes(failure.kind), reason);
      if (!LEGACY_REASONS[reason]) assert.equal(`${failure.check}_${failure.kind}`, reason);
    }
  });

  test('splitReason picks the longest kind suffix and maps the two legacy codes', () => {
    assert.deepEqual(splitReason('fravaer_oversigt_was_nonempty'), { check: 'fravaer_oversigt', kind: 'was_nonempty' });
    assert.deepEqual(splitReason('fravaer_sibling_missing'), { check: 'fravaer', kind: 'sibling_missing' });
    assert.deepEqual(splitReason('karakterer_no_columns'), { check: 'karakterer_columns', kind: 'missing' });
    assert.deepEqual(splitReason('lektier_invalid_date'), { check: 'lektier_date', kind: 'missing' });
  });

  test('the checks return the real native counts', () => {
    const d = doc(opgaverTable('s_m_Content_Content_ExerciseGrid', 5));
    const result = checkOpgaver(d, []);
    assert.equal(result.ok, false);
    if (!result.ok) assert.deepEqual([result.check, result.kind, result.nativeRows], ['opgaver', 'empty', 5]);
    const karakterer = checkKarakterer(doc(`
      <table id="s_m_Content_Content_karakterView_KarakterGV">
        <tr><th>Hold</th><th>Fag</th><th>Årskarakter</th></tr><tr><td>1x MA</td><td>Matematik</td><td>7</td></tr>
      </table>`), { columns: [], grades: [] });
    assert.ok(!karakterer.ok && karakterer.reason === 'karakterer_no_columns' && karakterer.nativeRows === 1);
  });

  test('PageHealthError carries check, kind and nativeRows from the result', () => {
    assert.throws(() => assertPageHealth('fravaer', coverage('fravaer_records', 1, 12)), (err) => {
      assert.ok(isPageHealthError(err));
      const e = err as PageHealthError;
      assert.deepEqual([e.page, e.reason, e.check, e.kind, e.nativeRows], ['fravaer', 'fravaer_records_partial', 'fravaer_records', 'partial', 12]);
      return true;
    });
  });

  test('a PageHealthError built from a reason alone still gets check and kind', () => {
    const err = new PageHealthError('opgaver', 'opgaver_was_nonempty');
    assert.deepEqual([err.check, err.kind, err.nativeRows], ['opgaver', 'was_nonempty', null]);
  });

  test('healthFailure builds the reason and rejects nonsense counts', () => {
    assert.deepEqual(healthFailure('skema_day', 'empty', -3), {
      ok: false, reason: 'skema_day_empty', check: 'skema_day', kind: 'empty', nativeRows: null,
    });
  });
});

describe('checkSchedule', () => {
  const week = (days: Array<{ date: string; bricks: number; allDay?: number }>) => doc(`
    <table class="s2skema"><tbody>
      <tr><td></td>${days.map((d) => `<td class="s2infoHeader">${'<a class="s2skemabrik" data-tooltip="Tur&#10;Hele dagen"></a>'.repeat(d.allDay ?? 0)}<a class="s2skemabrik s2dagsbemaerkning">Note</a></td>`).join('')}</tr>
      <tr><td></td>${days.map((d) => `<td data-date="${d.date}">${'<a class="s2skemabrik s2brik"></a>'.repeat(d.bricks)}</td>`).join('')}</tr>
    </tbody></table>`);
  const lessons = (perDay: Record<string, number>) =>
    Object.entries(perDay).flatMap(([date, n]) => Array.from({ length: n }, () => ({ lesson_date: date })));
  const page = week([
    { date: '2026-12-14', bricks: 5, allDay: 1 },
    { date: '2026-12-15', bricks: 4 },
    { date: '2026-12-16', bricks: 0 },
  ]);

  test('a full parse is healthy (all-day chips count, day notes do not)', () => {
    assert.deepEqual(checkSchedule(page, lessons({ '2026-12-14': 6, '2026-12-15': 4 })), { ok: true });
  });
  test('an empty week page with an empty parse is healthy', () => {
    assert.deepEqual(checkSchedule(week([{ date: '2026-12-14', bricks: 0 }]), []), { ok: true });
  });
  test('nothing parsed: skema_bricks_empty with the total brick count', () => {
    const r = checkSchedule(page, []);
    assert.ok(!r.ok && r.reason === 'skema_bricks_empty' && r.nativeRows === 10);
  });
  test('one day lost entirely: skema_day_empty', () => {
    assert.equal(failed(checkSchedule(page, lessons({ '2026-12-14': 6 }))), 'skema_day_empty');
  });
  test('a day under 90%: skema_bricks_partial', () => {
    assert.equal(failed(checkSchedule(page, lessons({ '2026-12-14': 5, '2026-12-15': 4 }))), 'skema_bricks_partial');
  });
  test('accepts rows shaped like the canonical model (date)', () => {
    assert.deepEqual(checkSchedule(page, [
      ...Array.from({ length: 6 }, () => ({ date: '2026-12-14' })),
      ...Array.from({ length: 4 }, () => ({ date: '2026-12-15' })),
    ]), { ok: true });
  });
});

describe('forside native routes', () => {
  const opgaverRow = '<tr><td class="infoCol prepend-fonticon-bullit-prio3"><a href="/lectio/94/ElevAflevering.aspx?elevid=1&amp;exerciseid=2">Opgave</a></td><td class="timeCol">i morgen</td></tr>';
  test('island, block and anchor-free routes', () => {
    const island = doc(`<div id="${FORSIDE_CARDS.opgaver.island}"><table>${opgaverRow.repeat(3)}</table></div>`);
    const block = doc(`<div><table id="${FORSIDE_CARDS.opgaver.block}">${opgaverRow.repeat(3)}</table></div>`);
    const none = doc(`<div id="masterContent"><div><table>${opgaverRow.repeat(3)}</table></div></div>`);
    assert.equal(forsideNativeRows(island, 'opgaver'), 3);
    assert.equal(forsideNativeRows(block, 'opgaver'), 3);
    assert.equal(forsideNativeRows(none, 'opgaver'), 3);
    assert.equal(failed(checkForside(none, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] })), 'forside_opgaver_empty');
  });
  test('the anchor-free route never second-guesses a page whose anchors exist', () => {
    // The island is there (empty state); stray rows elsewhere don't count.
    const d = doc(`<div id="${FORSIDE_CARDS.opgaver.island}"><table><tr><td class="norecord">Ingen</td></tr></table></div>
      <div id="masterContent"><table>${opgaverRow.repeat(4)}</table></div>`);
    assert.equal(forsideNativeRows(d, 'opgaver'), 0);
  });
  test('the anchor-free route skips rows in other forside islands', () => {
    // Aktuel card left out: Registreringer's fravær bullet is not an Aktuel item.
    const registreringer = '<tr><td class="infoCol prepend-fonticon-bullit-prio3"><a href="/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx">Lektioner mangler fraværsårsag</a></td></tr>';
    const d = doc(`<div id="masterContent">
      <div id="s_m_Content_Content_RegistreringerIsland_pa"><table id="s_m_Content_Content_RegistreringerDashBoardBlock">${registreringer}</table></div>
      <div id="s_m_Content_Content_SomethingNewIsland_pa"><table><tr><td class="infoCol prepend-fonticon-bullit-prio1">Ny</td></tr></table></div>
      <div id="${FORSIDE_CARDS.opgaver.island}"><table id="${FORSIDE_CARDS.opgaver.block}">${opgaverRow}</table></div>
    </div>`);
    assert.equal(forsideNativeRows(d, 'aktuel'), 0);
    assert.deepEqual(checkForside(d, { aktuelInfo: [], lektier: [], opgaver: [1], beskeder: [] }), { ok: true });
    // A fravær link outside any island is still not an Aktuel item.
    const loose = doc(`<div id="masterContent"><table>${registreringer}</table></div>`);
    assert.equal(forsideNativeRows(loose, 'aktuel'), 0);
  });
  test('a renamed island of the card itself still counts', () => {
    const aktuelRow = '<tr><td class="infoCol prepend-fonticon-bullit-prio3">Skolen er lukket</td></tr>';
    const d = doc(`<div id="masterContent"><div id="${FORSIDE_CARDS.aktuel.island}_v2"><table>${aktuelRow.repeat(2)}</table></div></div>`);
    assert.equal(forsideNativeRows(d, 'aktuel'), 2);
  });
  test('BetterLectio\'s own UI is never counted', () => {
    const d = doc(`<div id="masterContent"><div id="il-forside-dashboard"><table>${opgaverRow.repeat(4)}</table></div></div>`);
    assert.equal(forsideNativeRows(d, 'opgaver'), 0);
  });
});

describe('parserAnchorFound', () => {
  test('exact ids, id suffixes and unknown layouts', () => {
    assert.equal(parserAnchorFound('opgaver', doc('<table id="s_m_Content_Content_ExerciseGV"></table>')), true);
    assert.equal(parserAnchorFound('opgaver', doc('<table id="s_m_Content_Content_ExerciseGrid"></table>')), false);
    assert.equal(parserAnchorFound('fravaer:oversigt', doc('<table id="x_ElevUpdatePanel_FravaerOversigt_SFTabStudentAbsenceDataTable"></table>')), true);
    assert.equal(parserAnchorFound('nope', doc('')), null);
  });
});

describe('fravær: renamed missing-reasons table', () => {
  const row = (cells: number) => `<tr>${Array.from({ length: cells }, (_, i) => `<td>v${i}</td>`).join('')}</tr>`;
  test('found by header shape when its id is gone; the full table is never mistaken for it', () => {
    const d = doc(`
      <table id="s_m_Content_Content_FatabMissingGrid"><tr><th>Uge</th><th>Aktivitet</th><th>Fravær</th><th>Bemærkning</th></tr>${row(4).repeat(2)}</table>
      <table id="s_m_Content_Content_FatabAbsenceFravaerGV"><tr><th>Uge</th><th>Aktivitet</th><th>Fravær</th><th>Registreret</th><th>Bemærkning</th></tr>${row(5).repeat(6)}</table>`);
    assert.equal(failed(checkFravaer(d, { holds: [], records: new Array(4).fill({}), missingReasons: [] }, false)), 'fravaer_missing_reasons_empty');
    assert.deepEqual(checkFravaer(d, { holds: [], records: new Array(4).fill({}), missingReasons: [{}, {}] }, false), { ok: true });
  });
});

describe('checkFravaerSibling', () => {
  test('no sibling document: missing, as an explicit structured failure', () => {
    const s = checkFravaerSibling(null, { holds: [], records: [], missingReasons: [] }, true);
    assert.equal(s.status, 'missing');
    assert.equal(s.reason, 'fravaer_sibling_missing');
    assert.deepEqual([s.failure?.check, s.failure?.kind], ['fravaer', 'sibling_missing']);
  });
  test('a sibling that fails its own contract: unhealthy with a sibling_ reason', () => {
    const oversigt = doc(`<table id="s_m_Content_Content_ElevUpdatePanel_FravaerOversigt_SFTabStudentAbsenceDataTable">
      <tr><th>Hold</th><th>Almindeligt fravær</th></tr>${'<tr><td>1x MA</td><td>3%</td></tr>'.repeat(3)}</table>`);
    const s = checkFravaerSibling(oversigt, { holds: [], records: [], missingReasons: [] }, true);
    assert.equal(s.status, 'unhealthy');
    assert.equal(s.reason, 'sibling_fravaer_holds_empty');
    assert.deepEqual([s.failure?.check, s.failure?.kind, s.failure?.nativeRows], ['sibling_fravaer_holds', 'empty', 3]);
    assert.ok(isValidCheckName(s.failure!.check));
  });
  test('a healthy sibling: ok', () => {
    assert.deepEqual(checkFravaerSibling(doc('<p>Ingen</p>'), { holds: [], records: [], missingReasons: [] }, false), {
      status: 'ok', reason: null, failure: null,
    });
  });
});
