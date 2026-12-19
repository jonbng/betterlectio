import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  filterSubjectOptions,
  getCalendarTone,
  hasAssignmentFravaer,
  parseOpgaverFromDOM,
  searchShortcutLabel,
} from './OpgaverPage';

describe('parseOpgaverFromDOM teacher returns', () => {
  test('maps columns by header and treats Elevnote as permanent return evidence', () => {
    const doc = new DOMParser().parseFromString(`
      <html><body>
        <table id="s_m_Content_Content_ExerciseGV">
          <tr>
            <th class="OnlyDesktop">Hold</th><th class="OnlyDesktop">Uge</th>
            <th class="OnlyDesktop">Opgavetitel</th><th class="OnlyDesktop">Frist</th>
            <th class="OnlyDesktop">Elev­tid</th><th class="OnlyDesktop">Status</th>
            <th class="OnlyDesktop">Fravær</th><th class="OnlyDesktop">Afventer</th>
            <th class="OnlyDesktop">Elevnote</th><th class="OnlyDesktop">Opgavenote</th>
            <th class="OnlyDesktop">Karakter</th>
          </tr>
          <tr>
            <td class="OnlyDesktop">2v Ma</td><td class="OnlyDesktop">43</td>
            <td class="OnlyDesktop"><a href="/lectio/94/ElevAflevering.aspx?elevid=42&amp;exerciseid=7">Øvelse 4</a></td>
            <td class="OnlyDesktop">23/10-2026 20:00</td><td class="OnlyDesktop">4,00</td>
            <td class="OnlyDesktop">Afleveret</td><td class="OnlyDesktop">0 %</td>
            <td class="OnlyDesktop"></td><td class="OnlyDesktop">Flot argumentation</td>
            <td class="OnlyDesktop">Opgavens instruktion</td><td class="OnlyDesktop">12<br /></td>
          </tr>
        </table>
      </body></html>
    `, 'text/html') as unknown as Document;

    const [entry] = parseOpgaverFromDOM(doc);
    assert.equal(entry.hold, '2v Ma');
    assert.equal(entry.note, 'Opgavens instruktion');
    assert.equal(entry.studentNote, 'Flot argumentation');
    assert.equal(entry.grade, '12');
    assert.deepEqual(entry.teacherReturn.kinds, ['grade', 'comment']);
    assert.equal(entry.teacherReturn.state, 'returned');
  });

  test('keeps a blank completed list row unknown until detail enrichment', () => {
    const doc = new DOMParser().parseFromString(`
      <html><body>
        <table id="s_m_Content_Content_ExerciseGV">
          <tr>
            <th class="OnlyDesktop">Uge</th><th class="OnlyDesktop">Hold</th>
            <th class="OnlyDesktop">Opgavetitel</th><th class="OnlyDesktop">Frist</th>
            <th class="OnlyDesktop">Elevtid</th><th class="OnlyDesktop">Status</th>
            <th class="OnlyDesktop">Fravær</th><th class="OnlyDesktop">Afventer</th>
            <th class="OnlyDesktop">Opgavenote</th><th class="OnlyDesktop">Karakter</th>
            <th class="OnlyDesktop">Elevnote</th>
          </tr>
          <tr>
            <td class="OnlyDesktop">43</td><td class="OnlyDesktop">2v Ma</td>
            <td class="OnlyDesktop"><a href="/lectio/94/ElevAflevering.aspx?elevid=42&amp;exerciseid=7">Øvelse 4</a></td>
            <td class="OnlyDesktop">23/10-2026 20:00</td><td class="OnlyDesktop">4,00</td>
            <td class="OnlyDesktop">Afleveret</td><td class="OnlyDesktop">0 %</td>
            <td class="OnlyDesktop"></td><td class="OnlyDesktop"></td>
            <td class="OnlyDesktop"><br /></td><td class="OnlyDesktop"></td>
          </tr>
        </table>
      </body></html>
    `, 'text/html') as unknown as Document;

    const [entry] = parseOpgaverFromDOM(doc);
    assert.equal(entry.teacherReturn.state, 'unknown');
  });
});

function listPage(rows: string): Document {
  return new DOMParser().parseFromString(`
    <html><body>
      <table id="s_m_Content_Content_ExerciseGV">
        <tr>
          <th class="OnlyDesktop">Hold</th><th class="OnlyDesktop">Uge</th>
          <th class="OnlyDesktop">Opgavetitel</th><th class="OnlyDesktop">Frist</th>
          <th class="OnlyDesktop">Elevtid</th><th class="OnlyDesktop">Status</th>
          <th class="OnlyDesktop">Fravær</th><th class="OnlyDesktop">Afventer</th>
          <th class="OnlyDesktop">Opgavenote</th><th class="OnlyDesktop">Karakter</th>
          <th class="OnlyDesktop">Elevnote</th>
        </tr>
        ${rows}
      </table>
    </body></html>
  `, 'text/html') as unknown as Document;
}

function row(status: string, absence: string, statusClass = ''): string {
  return `
    <tr>
      <td class="OnlyDesktop">2v Ma</td><td class="OnlyDesktop">43</td>
      <td class="OnlyDesktop"><a href="ElevAflevering.aspx?elevid=42&amp;exerciseid=7">Øvelse 4</a></td>
      <td class="OnlyDesktop">23/10-2026 20:00</td><td class="OnlyDesktop">4,00</td>
      <td class="OnlyDesktop">${statusClass ? `<span class="${statusClass}">${status}</span>` : status}</td>
      <td class="OnlyDesktop">${absence}</td>
      <td class="OnlyDesktop"></td><td class="OnlyDesktop"></td><td class="OnlyDesktop"></td><td class="OnlyDesktop"></td>
    </tr>`;
}

describe('opgavefravær badge', () => {
  test('shows on a handed-in assignment when Lectio reports fravær (late hand-in)', () => {
    const [entry] = parseOpgaverFromDOM(listPage(row('Afleveret', '50 %')));
    assert.equal(entry.status, 'afleveret');
    assert.equal(hasAssignmentFravaer(entry), true);
  });

  test('shows on missing and waiting assignments with fravær too', () => {
    const [missing, waiting] = parseOpgaverFromDOM(listPage(
      row('Mangler', '100 %', 'exercisemissing') + row('Venter', '25,5 %', 'exercisewait'),
    ));
    assert.equal(missing.status, 'mangler');
    assert.equal(hasAssignmentFravaer(missing), true);
    assert.equal(waiting.status, 'venter');
    assert.equal(hasAssignmentFravaer(waiting), true);
  });

  test('no badge for 0 % or an empty fravær cell, whatever the status', () => {
    const entries = parseOpgaverFromDOM(listPage(
      row('Afleveret', '0 %') + row('Mangler', '0 %', 'exercisemissing') + row('Afleveret', '') + row('Venter', '&nbsp;', 'exercisewait'),
    ));
    assert.equal(entries.length, 4);
    for (const entry of entries) assert.equal(hasAssignmentFravaer(entry), false, `${entry.status} ${entry.absence}`);
  });

  test('a fravær status text without a percentage still counts', () => {
    assert.equal(hasAssignmentFravaer({ status: 'mangler', absence: '', statusText: 'Fravær' }), true);
    assert.equal(hasAssignmentFravaer({ status: 'afleveret', absence: '', statusText: 'Afleveret' }), false);
  });
});

describe('calendar tone', () => {
  const none = { state: 'none' as const, kinds: [] } as any;
  test('mangler = danger, kommende = accent, venter på svar = neutral, afleveret = muted', () => {
    assert.equal(getCalendarTone({ status: 'mangler', awaiting: '', grade: '', teacherReturn: none }), 'danger');
    assert.equal(getCalendarTone({ status: 'venter', awaiting: '', grade: '', teacherReturn: none }), 'accent');
    assert.equal(getCalendarTone({ status: 'afleveret', awaiting: 'Lærer', grade: '', teacherReturn: none }), 'neutral');
    assert.equal(getCalendarTone({ status: 'afleveret', awaiting: 'Lærer', grade: '7', teacherReturn: none }), 'muted');
    assert.equal(getCalendarTone({ status: 'afleveret', awaiting: '', grade: '', teacherReturn: none }), 'muted');
  });

  test('an ignored missing assignment is muted', () => {
    assert.equal(getCalendarTone({ status: 'mangler', awaiting: '', grade: '', teacherReturn: none }, true), 'muted');
  });
});

describe('search shortcut hint', () => {
  test('⌘K on Mac, Ctrl K on Windows and Linux', () => {
    assert.equal(searchShortcutLabel({ platform: 'MacIntel' }), '⌘K');
    assert.equal(searchShortcutLabel({ userAgentData: { platform: 'macOS' }, platform: '' }), '⌘K');
    assert.equal(searchShortcutLabel({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'Ctrl K');
    assert.equal(searchShortcutLabel({ userAgentData: { platform: 'Windows' }, platform: 'Win32' }), 'Ctrl K');
    assert.equal(searchShortcutLabel({ platform: 'Linux x86_64' }), 'Ctrl K');
    assert.equal(searchShortcutLabel({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' }), '⌘K');
    assert.equal(searchShortcutLabel(undefined), 'Ctrl K');
  });
});

describe('hold picker search', () => {
  const options = [
    { label: 'Matematik', holds: ['2v Ma', '1x MA'] },
    { label: 'Dansk', holds: ['2v DA'] },
    { label: 'Fysik', holds: ['2v fy'] },
    { label: 'Erhvervsøkonomi', holds: ['2v ER'] },
  ];
  test('matches the subject name or a raw hold code, Danish-folded', () => {
    assert.deepEqual(filterSubjectOptions(options, 'mat').map(o => o.label), ['Matematik']);
    assert.deepEqual(filterSubjectOptions(options, '2v da').map(o => o.label), ['Dansk']);
    assert.deepEqual(filterSubjectOptions(options, 'okonomi').map(o => o.label), ['Erhvervsøkonomi']);
    assert.deepEqual(filterSubjectOptions(options, 'økonomi').map(o => o.label), ['Erhvervsøkonomi']);
    assert.equal(filterSubjectOptions(options, '  ').length, 4);
    assert.equal(filterSubjectOptions(options, 'kemi').length, 0);
  });
});
