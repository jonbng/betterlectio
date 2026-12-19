import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseHTML } from 'linkedom';
import {
  assessFravaerSibling,
  parseFravaerOverview,
  parseFravaersaarsager,
  parseFravaerViewOptions,
  parseFravaerWeeks,
  postbackTargetOf,
  periodFieldNames,
  prepareViewToggleFields,
  siblingFravaerUrl,
  visPeriodeTargetOf,
} from './fravaer-parse';

function parse(html: string) {
  return parseFravaerOverview(parseHTML(html).document);
}

describe('absence overview parsing', () => {
  test('parses expanded Periode, Opgjort, and For året metrics semantically', () => {
    const tooltip = [
      'Samlet',
      'Opgjort: 11,5%  16,5/144',
      'Periode: 14,0%  7/50',
      'For året: 3,2%  16,5/521',
    ].join('\n');
    const writtenTooltip = [
      'Samlet',
      'Opgjort: 0,0%  0/51',
      'Periode: 0,0%  0/29',
      'For året: 0,0%  0/223,5',
    ].join('\n');
    const html = `
      <div id="x_FravaerSamlet_Samletfravaer_pa">
        <span class="title-large">11,5%</span><span class="title-large">0,0%</span>
      </div>
      <table id="x_SFTabStudentAbsenceDataTable">
        <tr><th rowspan="3">Hold</th><th colspan="4">Almindeligt fravær</th><th colspan="4">Skriftligt fravær</th></tr>
        <tr><th colspan="2">Periode</th><th colspan="2">Opgjort</th><th colspan="2">Periode</th><th colspan="2">Opgjort</th></tr>
        <tr><th>Moduler</th><th>Procent</th><th>Moduler</th><th>Procent</th><th>Elevtid</th><th>Procent</th><th>Elevtid</th><th>Procent</th></tr>
        <tr><td><b>Samlet</b></td><td><span title="${tooltip}">7/50</span></td><td>14,0%</td><td>16,5/144</td><td>11,5%</td><td><span title="${writtenTooltip}">0/29</span></td><td>0,0%</td><td>0/51</td><td>0,0%</td></tr>
      </table>`;

    expect(parse(html).totals).toEqual({
      almPeriodePct: '14,0%',
      almPeriodeModuler: '7/50',
      almOpgjortPct: '11,5%',
      almOpgjortModuler: '16,5/144',
      almAarPct: '3,2%',
      almAarModuler: '16,5/521',
      skrPeriodePct: '0,0%',
      skrPeriodeTid: '0/29',
      skrOpgjortPct: '0,0%',
      skrOpgjortTid: '0/51',
      skrAarPct: '0,0%',
      skrAarTid: '0/223,5',
    });
  });

  test('keeps compact modern layout support', () => {
    const html = `
      <table id="x_SFTabStudentAbsenceDataTable">
        <tr><th rowspan="3">Hold</th><th colspan="2">Almindeligt fravær</th><th colspan="2">Skriftligt fravær</th></tr>
        <tr><th>Periode</th><th>Opgjort</th><th>Periode</th><th>Opgjort</th></tr>
        <tr><th>Moduler</th><th>Procent</th><th>Elevtid</th><th>Procent</th></tr>
        <tr><td><b>Samlet</b></td><td>6/69</td><td>8,0%</td><td>0/19</td><td>0,0%</td></tr>
      </table>`;

    const totals = parse(html).totals;
    expect(totals?.almOpgjortPct).toBe('8,0%');
    expect(totals?.almPeriodeModuler).toBe('6/69');
    expect(totals?.skrOpgjortPct).toBe('0,0%');
  });
});

describe('absence overview parsing (Lectio 24.092 single written column)', () => {
  // Lectio 24.092: "Skriftligt fravær" has a single "Opgjort" column, so rows have 4 cells.
  const header = `
    <tr><th rowspan="3">Hold</th><th colspan="2">Almindeligt fravær</th><th colspan="1">Skriftligt fravær</th></tr>
    <tr><th>Periode</th><th>Opgjort</th><th>Opgjort</th></tr>
    <tr><th>Moduler</th><th>Procent</th><th>Elevtid</th></tr>`;

  test('parses hold rows and totals from 4-cell rows without tooltips', () => {
    const html = `
      <div id="x_FravaerSamlet_Samletfravaer_pa">
        <span class="title-large">5,0%</span><span class="title-large">2,0%</span>
      </div>
      <table id="x_SFTabStudentAbsenceDataTable">
        ${header}
        <tr><td><a href="SkemaNy.aspx?holdelementid=111">1a XX</a></td><td>2/40</td><td>5,0%</td><td>1/50</td></tr>
        <tr><td><a href="SkemaNy.aspx?holdelementid=222">1a YY</a></td><td>0/30</td><td>0,0%</td><td>0/20</td></tr>
        <tr><td>Ej hold</td><td>0/0</td><td>0,0%</td><td>0/0</td></tr>
        <tr><td><b>Samlet</b></td><td>2/70</td><td>5,0%</td><td>1/70</td></tr>
      </table>`;

    const parsed = parse(html);
    expect(parsed.holds).toHaveLength(2);
    expect(parsed.holds?.[0]).toMatchObject({
      hold: '1a XX',
      holdelementId: '111',
      almPeriodeModuler: '2/40',
      almOpgjortPct: '5,0%',
      skrOpgjortTid: '1/50',
      skrPeriodeTid: '',
    });
    expect(parsed.totals).toMatchObject({
      almPeriodeModuler: '2/70',
      almOpgjortPct: '5,0%',
      skrOpgjortTid: '1/70',
      skrOpgjortPct: '2,0%',
    });
  });

  test('prefers cell tooltips when present', () => {
    const tip = ['Samlet', 'Opgjort: 2,0%  1/50', 'Periode: 4,0%  1/25', 'For året: 1,0%  1/100'].join('\n');
    const html = `
      <table id="x_SFTabStudentAbsenceDataTable">
        ${header}
        <tr><td><b>Samlet</b></td><td>2/70</td><td>5,0%</td><td><span title="${tip}">1/50</span></td></tr>
      </table>`;

    expect(parse(html).totals).toMatchObject({
      skrOpgjortPct: '2,0%',
      skrOpgjortTid: '1/50',
      skrPeriodePct: '4,0%',
      skrPeriodeTid: '1/25',
      skrAarPct: '1,0%',
      skrAarTid: '1/100',
    });
  });
});

describe('absence registration parsing', () => {
  test('keeps a missing-reason registration only once', () => {
    const activity = `<a class="s2skemabrik" data-brikid="ABS9" href="?absid=9">modul</a>`;
    const edit = `<a href="fravaer_aarsag.aspx?id=81975970642">ret</a>`;
    const html = `
      <table id="s_m_Content_Content_FatabMissingAarsagerGV">
        <tr><td>36</td><td>${activity}</td><td>Fravær 100%</td><td></td><td>${edit}</td></tr>
      </table>
      <table id="s_m_Content_Content_FatabAbsenceFravaerGV">
        <tr><td>36</td><td>${activity}</td><td>Fravær 100%</td><td>4/9-2026 HD</td><td></td><td></td><td>${edit}</td></tr>
      </table>`;

    const parsed = parseFravaersaarsager(parseHTML(html).document);
    expect(parsed.missingReasons).toHaveLength(1);
    expect(parsed.records).toHaveLength(0);
  });
});

// ── Sibling page (F6) ──────────────────────────────────────────────────

describe('sibling fravær page', () => {
  const origin = 'https://www.lectio.dk';

  test('the sibling URL keeps the query string (elevid, period) in both directions', () => {
    expect(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/fravaerelev.aspx', search: '?elevid=456&prevurl=forside.aspx' }))
      .toBe('https://www.lectio.dk/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx?elevid=456&prevurl=forside.aspx');
    expect(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx', search: '?elevid=456' }))
      .toBe('https://www.lectio.dk/lectio/94/subnav/fravaerelev.aspx?elevid=456');
    // Case-insensitive paths, as Lectio links vary.
    expect(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/FravaerElev_Fravaersaarsager.aspx', search: '?elevid=1' }))
      .toBe('https://www.lectio.dk/lectio/94/subnav/fravaerelev.aspx?elevid=1');
  });

  test('no query string: none is invented', () => {
    expect(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/fravaerelev.aspx', search: '' }))
      .toBe('https://www.lectio.dk/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx');
    expect(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/fravaerelev.aspx' }))
      .toBe('https://www.lectio.dk/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx');
  });

  test('the sibling URL stays on the page origin', () => {
    const url = new URL(siblingFravaerUrl({ origin, pathname: '/lectio/94/subnav/fravaerelev.aspx', search: '?elevid=2' }));
    expect(url.origin).toBe(origin);
  });

  const corpus = join(import.meta.dir, '../test-corpus');
  const fixture = (path: string) => parseHTML(readFileSync(join(corpus, path), 'utf8')).document as unknown as Document;

  test('a sibling that failed to load is an explicit partial marker', () => {
    expect(assessFravaerSibling(null, true)).toEqual({ status: 'missing', reason: 'fravaer_sibling_missing', partial: true });
    expect(assessFravaerSibling(null, false)).toEqual({ status: 'missing', reason: 'fravaer_sibling_missing', partial: true });
  });

  test('real sibling pages pass their own contract', () => {
    expect(assessFravaerSibling(fixture('fixtures/fravaer-overview/24.092-real.html'), true))
      .toEqual({ status: 'ok', reason: null, partial: false });
    expect(assessFravaerSibling(fixture('fixtures/fravaer-aarsager/24.092-real.html'), false))
      .toEqual({ status: 'ok', reason: null, partial: false });
  });

  test('a sibling whose markup changed is unhealthy with a sibling_ reason', () => {
    const oversigt = fixture('fixtures/fravaer-overview/24.092-real.html');
    // Lectio drops the hold columns the parser reads; the hold names stay.
    for (const row of Array.from(oversigt.querySelectorAll('[id$="SFTabStudentAbsenceDataTable"] tr'))) {
      Array.from(row.children).filter((c) => c.tagName === 'TD').slice(2).forEach((c) => c.remove());
    }
    const health = assessFravaerSibling(oversigt, true);
    expect(health.status).toBe('unhealthy');
    expect(health.partial).toBe(true);
    expect(health.reason).toMatch(/^sibling_fravaer_holds_(empty|partial)$/);
  });
});

describe('Oversigt view options', () => {
  const corpus = join(import.meta.dir, '../test-corpus');
  const fixture = (path: string) => parseHTML(readFileSync(join(corpus, path), 'utf8')).document as unknown as Document;
  const P = 's$m$Content$Content$ElevUpdatePanel$FravaerOversigt$';

  test('reads Lectio\'s three view options and their postback targets from the real page', () => {
    expect(parseFravaerOverview(fixture('fixtures/fravaer-overview/24.092-real.html')).viewOptions).toEqual({
      udvid: { checked: false, target: `${P}UdvidCB` },
      kunAktuelle: { checked: true, target: `${P}VisKunAktuelleCB` },
      alleUger: { checked: false, target: `${P}PrikOversigt$VisAlleBtn` },
    });
  });

  test('an older page without the newer options only offers what it has', () => {
    const options = parseFravaerOverview(fixture('fixtures/fravaer-overview/24.031-real.html')).viewOptions;
    expect(options?.udvid?.target).toBe(`${P}UdvidCB`);
    expect(options?.kunAktuelle).toBeNull();
    expect(options?.alleUger).toBeNull();
  });

  test('"Vis alle uger" is on when its icon is a ticked box', () => {
    const doc = parseHTML(`<a href="#" onclick="__doPostBack('x$PrikOversigt$VisAlleBtn',''); return false;" id="s_PrikOversigt_VisAlleBtn"><span class="ls-fonticon">check_box</span>Vis alle uger</a>
      <input id="s_UdvidCB" type="checkbox" name="x$UdvidCB" checked="checked" />`).document as unknown as Document;
    expect(parseFravaerViewOptions(doc)).toEqual({
      udvid: { checked: true, target: 'x$UdvidCB' },
      kunAktuelle: null,
      alleUger: { checked: true, target: 'x$PrikOversigt$VisAlleBtn' },
    });
  });

  test('no options on the page → undefined', () => {
    expect(parseFravaerViewOptions(parseHTML('<div></div>').document as unknown as Document)).toBeUndefined();
  });

  test('postbackTargetOf reads __doPostBack and WebForm_PostBackOptions', () => {
    const doc = parseHTML(`<a id="a" onclick="__doPostBack('a$b','')"></a><a id="b" onclick="WebForm_DoPostBackWithOptions(new WebForm_PostBackOptions(&quot;c$d&quot;, &quot;&quot;, true))"></a>`).document;
    expect(postbackTargetOf(doc.getElementById('a'))).toBe('a$b');
    expect(postbackTargetOf(doc.getElementById('b'))).toBe('c$d');
    expect(postbackTargetOf(null)).toBeNull();
  });

  test('a checkbox toggle posts the box like Lectio does and keeps the period on screen', () => {
    const base = (): Record<string, string> => ({
      [`${P}PeriodeVaegler$PeriodePicker$start$_date$tb`]: '12/11-2026',
      [`${P}PeriodeVaegler$PeriodePicker$end$_date$tb`]: '12/12-2026',
      [`${P}VisKunAktuelleCB`]: 'on',
      __VIEWSTATEX: 'abc',
    });
    const period = { start: '01/08-2026', end: '12/12-2026' };

    const on = base();
    expect(prepareViewToggleFields(on, 'udvid', { checked: false, target: `${P}UdvidCB` }, true, period)).toBe(true);
    expect(on[`${P}UdvidCB`]).toBe('on');
    expect(on.__EVENTTARGET).toBe(`${P}UdvidCB`);
    expect(on.__EVENTARGUMENT).toBe('');
    expect(on[`${P}PeriodeVaegler$PeriodePicker$start$_date$tb`]).toBe('01/08-2026');
    expect(on.__VIEWSTATEX).toBe('abc');

    const off = base();
    expect(prepareViewToggleFields(off, 'kunAktuelle', { checked: true, target: `${P}VisKunAktuelleCB` }, false, period)).toBe(true);
    expect(`${P}VisKunAktuelleCB` in off).toBe(false);
    expect(off.__EVENTTARGET).toBe(`${P}VisKunAktuelleCB`);
  });

  test('the "Vis alle uger" link only names its target', () => {
    const fields: Record<string, string> = { a: '1' };
    expect(prepareViewToggleFields(fields, 'alleUger', { checked: false, target: `${P}PrikOversigt$VisAlleBtn` }, true, { start: '', end: '' })).toBe(true);
    expect(fields).toEqual({ a: '1', __EVENTTARGET: `${P}PrikOversigt$VisAlleBtn`, __EVENTARGUMENT: '' });
  });

  test('the period "Vis" target is read from the page, outside the PeriodeVaegler wrapper', () => {
    const doc = fixture('fixtures/fravaer-overview/24.092-real.html');
    expect(visPeriodeTargetOf(doc)).toBe(`${P}VisPeriodeBtn`);
    const dateFields = [
      `${P}PeriodeVaegler$PeriodePicker$start$_date$tb`,
      `${P}PeriodeVaegler$PeriodePicker$end$_date$tb`,
    ];
    expect(periodFieldNames(dateFields, visPeriodeTargetOf(doc))).toEqual({
      startName: dateFields[0],
      endName: dateFields[1],
      visBtnName: `${P}VisPeriodeBtn`,
    });
    // Without the page at hand, the fallback derives the same name.
    expect(periodFieldNames(dateFields).visBtnName).toBe(`${P}VisPeriodeBtn`);
    // Older layout without the wrapper.
    expect(periodFieldNames(['s$m$Content$Content$PeriodePicker$start$_date$tb']).visBtnName)
      .toBe('s$m$Content$Content$VisPeriodeBtn');
  });

  test('nothing is sent when the option already has the wanted state', () => {
    const fields: Record<string, string> = {};
    expect(prepareViewToggleFields(fields, 'udvid', { checked: true, target: 'x' }, true, { start: '', end: '' })).toBe(false);
    expect(fields).toEqual({});
  });
});

describe('week dot overview', () => {
  test('parses weeks, days, dots and lessons', () => {
    const doc = parseHTML(`
      <div class="ls-fravaerPrikOversigt-elev-week">
        <div class="ls-fravaerPrikOversigt-elev-weeklabel"> Uge 43 </div>
        <div class="ls-fravaerPrikOversigt-elev-grid">
          <span class="ls-fravaerPrikOversigt-elev-daycolumn tooltip" data-tooltip="22/10-2026

08:10 - 2x Ma - 100%  Andet - Tandlæge

10:05 - 2x Ke - 0%  

12:25 - 2x Da - 25%  Andet - Køretime"><span class="ls-fravaerPrikOversigt-elev-dot ls-fravaerPrikOversigt-elev-dot-f100"></span><span class="ls-fravaerPrikOversigt-elev-dot ls-fravaerPrikOversigt-elev-dot-f0"></span><span class="ls-fravaerPrikOversigt-elev-dot ls-fravaerPrikOversigt-elev-dot-fother"></span><span class="ls-fravaerPrikOversigt-elev-dot ls-fravaerPrikOversigt-elev-dot-empty"></span></span>
          <span class="ls-fravaerPrikOversigt-elev-daycolumn"><span class="ls-fravaerPrikOversigt-elev-dot ls-fravaerPrikOversigt-elev-dot-empty"></span></span>
        </div>
      </div>`).document as unknown as Document;
    expect(parseFravaerWeeks(doc)).toEqual([{
      label: 'Uge 43',
      days: [
        {
          date: '22/10-2026',
          dateISO: '2026-10-22',
          dots: ['absent', 'present', 'partial', 'none'],
          lessons: [
            { time: '08:10', hold: '2x Ma', pct: 100, note: 'Andet - Tandlæge' },
            { time: '10:05', hold: '2x Ke', pct: 0, note: '' },
            { time: '12:25', hold: '2x Da', pct: 25, note: 'Andet - Køretime' },
          ],
        },
        { date: '', dateISO: '', dots: ['none'], lessons: [] },
      ],
    }]);
  });

  test('the real page has eight weeks of five days', () => {
    const corpus = join(import.meta.dir, '../test-corpus');
    const doc = parseHTML(readFileSync(join(corpus, 'fixtures/fravaer-overview/24.092-real.html'), 'utf8')).document as unknown as Document;
    const weeks = parseFravaerWeeks(doc);
    expect(weeks.length).toBe(8);
    for (const week of weeks) {
      expect(week.label).toMatch(/^Uge \d+$/);
      expect(week.days.length).toBe(5);
    }
    // Every lesson in a tooltip has a dot, and absent lessons are not 0 %.
    const days = weeks.flatMap((w) => w.days).filter((d) => d.lessons.length > 0);
    expect(days.length).toBeGreaterThan(0);
    for (const day of days) {
      expect(day.dots.filter((d) => d !== 'none').length).toBe(day.lessons.length);
    }
  });
});
