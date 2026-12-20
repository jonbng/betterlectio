import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  ELEVAFLEVERING_PARSE_REASON,
  entryFromDetail,
  isElevAfleveringUrl,
  markEntrySubmitted,
  subscribeOpgaveSubmitted,
  parseAfleveringsfrist,
  parseElevAfleveringDocument,
  shouldInjectElevAflevering,
} from './ElevAfleveringPage';
import {
  POSTBACK_ANSWER_KEY,
  POSTBACK_ANSWER_MS,
  OPEN_IN_LECTIO_HASH,
  armPostbackAnswer,
  consumePostbackAnswer,
  exerciseIdFromUrl,
  hasOpenInLectioMarker,
  openInLectioHref,
  startMarkedNativeFlow,
  withoutOpenInLectioMarker,
} from '@/lib/elevaflevering-route';
import { NATIVE_FLOW_KEY, continueNativeFlow, leaveNativeFlow } from '@/lib/beskeder-route';
import { classifyHealthFailure } from '@/lib/parser-telemetry';
import { isPageHealthError, PageHealthError } from '@/lib/page-health';
import { offersShowAnyway } from '@/lib/native-fallback';
import { ParseRunTracker } from '@/lib/parse-run';

const URL_ = 'https://www.lectio.dk/lectio/94/ElevAflevering.aspx?elevid=72721772775&exerciseid=81831945779&prevurl=OpgaverElev.aspx';

function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

function doc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html') as unknown as Document;
}

// A minimal assignment page in Lectio's real ElevAflevering markup.
const PAGE = `<!doctype html><html><body>
  <form method="post" action="./ElevAflevering.aspx?elevid=72721772775&amp;exerciseid=81831945779&amp;prevurl=OpgaverElev.aspx" id="aspnetForm">
    <input type="hidden" name="__VIEWSTATEX" value="vs" />
    <input type="hidden" name="__EVENTVALIDATION" value="ev" />
    <span id="m_Content_NameLbl">Øvelse 3</span>
    <table>
      <tr><th>Hold:</th><td>2v Ma</td></tr>
      <tr><th>Afleveringsfrist:</th><td>25/9-2026 20:00</td></tr>
    </table>
    <table id="m_Content_StudentGV">
      <tr><th>Elev</th><th>Afventer</th><th>Status - fravær</th></tr>
      <tr><td></td><td><span data-lectiocontextcard="S72721772775">Elev Navn</span></td><td>Elev</td><td>Ikke aflev./ Fravær: 100%</td></tr>
    </table>
    <div id="m_Content_ElectronicHandInPanel"></div>
  </form>
</body></html>`;

describe('ElevAflevering route predicate', () => {
  test('true for ElevAflevering.aspx with an exerciseid, in any case', () => {
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAflevering.aspx?exerciseid=1'), true);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/elevaflevering.aspx?exerciseid=1'), true);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/LECTIO/94/ELEVAFLEVERING.ASPX?EXERCISEID=1'), true);
    assert.equal(isElevAfleveringUrl(URL_), true);
    assert.equal(exerciseIdFromUrl('/lectio/94/ElevAflevering.aspx?ExerciseId=42'), '42');
  });

  test('false without an exerciseid, with a bad one, or on another page', () => {
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAflevering.aspx'), false);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAflevering.aspx?elevid=1'), false);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAflevering.aspx?exerciseid='), false);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAflevering.aspx?exerciseid=abc'), false);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/OpgaverElev.aspx?exerciseid=1'), false);
    assert.equal(isElevAfleveringUrl('https://www.lectio.dk/lectio/94/ElevAfleveringX.aspx?exerciseid=1'), false);
  });

  test('false for a postback answer, true for the same URL on a GET load', () => {
    assert.equal(shouldInjectElevAflevering(URL_, { postbackAnswer: false }), true);
    assert.equal(shouldInjectElevAflevering(URL_, { postbackAnswer: true }), false);
  });

  test('a native submit marks exactly the next load at the form action as a postback answer', () => {
    const store = memoryStore();
    const now = 1_000_000;
    // GET load with nothing armed.
    assert.equal(consumePostbackAnswer(URL_, store, now), false);

    // The native form posted back; the answer loads at its action (param order/case may differ).
    armPostbackAnswer(URL_, store, now);
    const answerHref = 'https://www.lectio.dk/lectio/94/elevaflevering.aspx?exerciseid=81831945779&prevurl=OpgaverElev.aspx&elevid=72721772775';
    assert.equal(consumePostbackAnswer(answerHref, store, now + 2_000), true);
    assert.equal(shouldInjectElevAflevering(answerHref, { postbackAnswer: true }), false);
    // Single use: a reload afterwards is a GET again.
    assert.equal(store.map.has(POSTBACK_ANSWER_KEY), false);
    assert.equal(consumePostbackAnswer(answerHref, store, now + 3_000), false);
  });

  test('a stale or foreign marker does not count, and is cleared', () => {
    const store = memoryStore();
    armPostbackAnswer(URL_, store, 0);
    assert.equal(consumePostbackAnswer(URL_, store, POSTBACK_ANSWER_MS + 1), false);
    armPostbackAnswer('https://www.lectio.dk/lectio/94/ElevAflevering.aspx?exerciseid=2', store, 0);
    assert.equal(consumePostbackAnswer(URL_, store, 10), false);
    assert.equal(store.map.has(POSTBACK_ANSWER_KEY), false);
    assert.equal(consumePostbackAnswer(URL_, null, 10), false);
  });
});

describe('"Åbn i Lectio" from the sheet/modal reaches native Lectio', () => {
  // The sheet/modal link opens a noopener tab: empty sessionStorage, plain GET.
  const relative = '/lectio/94/ElevAflevering.aspx?elevid=72721772775&exerciseid=81831945779&prevurl=OpgaverElev.aspx';

  test('the link carries the marker; Lectio still gets the exact same request', () => {
    const href = openInLectioHref(relative);
    assert.equal(href, relative + OPEN_IN_LECTIO_HASH);
    assert.equal(openInLectioHref(href), href);
    const landed = new URL(href, 'https://www.lectio.dk/').href;
    assert.equal(isElevAfleveringUrl(landed), true);
    assert.equal(hasOpenInLectioMarker(landed), true);
    // The hash is never sent: path and query are untouched.
    const sent = new URL(landed);
    assert.equal(sent.pathname + sent.search, relative);
    assert.equal(withoutOpenInLectioMarker(landed), URL_);
  });

  test('a marked load in a fresh tab stays native, postbacks included', () => {
    const store = memoryStore();
    const now = 5_000_000;
    const landed = new URL(openInLectioHref(relative), 'https://www.lectio.dk/').href;
    assert.equal(startMarkedNativeFlow(landed, store, now), true);
    const href = withoutOpenInLectioMarker(landed);
    assert.equal(continueNativeFlow(href, URL_, store, now + 10), true);
    // A native upload posts back to the form action: still native.
    leaveNativeFlow(true, store, now + 20);
    assert.equal(continueNativeFlow(URL_, URL_, store, now + 30), true);
  });

  test('an unmarked load in a fresh tab is redesigned (the regression)', () => {
    const store = memoryStore();
    assert.equal(startMarkedNativeFlow(URL_, store, 0), false);
    assert.equal(store.map.has(NATIVE_FLOW_KEY), false);
    assert.equal(continueNativeFlow(URL_, URL_, store, 0), false);
    assert.equal(shouldInjectElevAflevering(URL_, { postbackAnswer: false }), true);
    assert.equal(hasOpenInLectioMarker(URL_ + '#other'), false);
    assert.equal(withoutOpenInLectioMarker(URL_ + '#other'), URL_ + '#other');
  });
});

describe('OpgaveDetailSheet "Åbn i Lectio" links', () => {
  test('every link to entry.url in the sheet/modal carries the marker', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./OpgaveDetailSheet.tsx', import.meta.url), 'utf8');
    assert.equal(/href=\{entry\.url\}/.test(src), false, 'a bare href={entry.url} opens the redesign in the new tab');
    assert.ok((src.match(/href=\{openInLectioHref\(entry\.url\)\}/g) ?? []).length >= 5);
  });
});

describe('ElevAflevering parse guard', () => {
  test('parses the served document for first paint', () => {
    const detail = parseElevAfleveringDocument(doc(PAGE), URL_);
    assert.equal(detail.title, 'Øvelse 3');
    assert.equal(detail.hold, '2v Ma');
    assert.equal(detail.hasSubmissionForm, true);
    assert.match(detail.formTokens.action, /ElevAflevering\.aspx\?elevid=72721772775&exerciseid=81831945779/);
  });

  test('falls back on an empty document with the static guard reason', () => {
    for (const html of [
      '<!doctype html><html><body></body></html>',
      // A login page answered instead of the assignment.
      '<!doctype html><html><body><form id="aspnetForm" action="login.aspx"><input type="password" /></form></body></html>',
      // Title span present but empty.
      PAGE.replace('Øvelse 3', ''),
      // No form to write through.
      PAGE.replace('id="aspnetForm"', 'id="other"'),
    ]) {
      let caught: unknown = null;
      try {
        parseElevAfleveringDocument(doc(html), URL_);
      } catch (err) {
        caught = err;
      }
      assert.ok(isPageHealthError(caught), 'throws a PageHealthError so safeInject keeps native Lectio');
      const failure = classifyHealthFailure(caught as Parameters<typeof classifyHealthFailure>[0]);
      assert.equal(failure.reason, ELEVAFLEVERING_PARSE_REASON);
      assert.equal(failure.source, 'guard');
      assert.equal((caught as { page: string }).page, 'elevaflevering');
    }
  });
});

describe('ElevAflevering fallback offers no show-anyway', () => {
  // The parse throws before anything is rendered, and the session override is
  // only honoured inside ParseRunTracker.check(): a "Vis BetterLectio
  // alligevel" button would reload into the same fallback forever.
  function tracker(reports: unknown[]) {
    return new ParseRunTracker({
      assert: () => {},
      takeRows: () => undefined,
      lenient: () => null,
      showAnyway: () => true,
      report: (run) => { reports.push(run); },
    });
  }

  test('an unreadable assignment page (deleted, Lectio error page) gets no button', () => {
    let caught: unknown = null;
    try {
      parseElevAfleveringDocument(doc('<!doctype html><html><body><h1>Der opstod en fejl</h1></body></html>'), URL_);
    } catch (err) {
      caught = err;
    }
    const reports: unknown[] = [];
    // What safeInject does with the error before fallBackToNative.
    const { source, reason } = tracker(reports).failed('elevaflevering', caught);
    assert.equal(source, 'guard');
    assert.equal(reason, ELEVAFLEVERING_PARSE_REASON);
    assert.equal(offersShowAnyway(source, reason), false);
    assert.equal(reports.length, 1, 'still one parser_run fallback for telemetry');
  });

  test('other guard and contract fallbacks keep the button; crashes and remote kills never get it', () => {
    const guard = Object.assign(new PageHealthError('opgaver', 'opgaver_empty'), { source: 'guard' as const });
    const { source, reason } = tracker([]).failed('opgaver', guard);
    assert.equal(offersShowAnyway(source, reason), true);
    assert.equal(offersShowAnyway('contract', 'skema:rows'), true);
    assert.equal(offersShowAnyway('exception', 'exception:TypeError'), false);
    assert.equal(offersShowAnyway('remote', 'remote:elevaflevering'), false);
    assert.equal(offersShowAnyway('user', 'user:open_in_lectio'), false);
  });
});

describe('entryFromDetail', () => {
  test('"Ikke aflev." is Venter before the deadline and Mangler after it', () => {
    const detail = parseElevAfleveringDocument(doc(PAGE), URL_);
    const before = entryFromDetail(detail, new Date(2026, 8, 20));
    assert.equal(before.status, 'venter');
    assert.equal(before.absence, '100%');
    assert.equal(before.statusText, 'Ikke aflev.');
    const after = entryFromDetail(detail, new Date(2026, 8, 26));
    assert.equal(after.status, 'mangler');
    assert.equal(after.deadline.getTime(), new Date(2026, 8, 25, 20, 0).getTime());
    assert.equal(after.url, URL_);
  });

  test('Afleveret stays Afleveret', () => {
    const detail = parseElevAfleveringDocument(doc(PAGE.replace('Ikke aflev./ Fravær: 100%', 'Afleveret / Fravær: 0%')), URL_);
    assert.equal(entryFromDetail(detail, new Date(2026, 8, 26)).status, 'afleveret');
  });

  test('parseAfleveringsfrist reads Lectio dates', () => {
    assert.equal(parseAfleveringsfrist('7/9-2026 16:00')?.getTime(), new Date(2026, 8, 7, 16, 0).getTime());
    assert.equal(parseAfleveringsfrist('nonsense'), null);
  });
});

describe('hand-in on the direct page', () => {
  const submitted = (exerciseId: string | null) =>
    new CustomEvent('betterlectio:opgaveSubmitted', { detail: { url: URL_, exerciseId } });

  test('a landed hand-in for this assignment turns Mangler into Afleveret', () => {
    const detail = parseElevAfleveringDocument(doc(PAGE), URL_);
    const entry = entryFromDetail(detail, new Date(2026, 8, 26));
    assert.equal(entry.status, 'mangler');

    const target = new EventTarget();
    let current = entry;
    const off = subscribeOpgaveSubmitted(target, entry.url, () => { current = markEntrySubmitted(current); });

    target.dispatchEvent(submitted('99999'));
    assert.equal(current.status, 'mangler', 'another assignment\'s hand-in is ignored');
    target.dispatchEvent(submitted(null));
    assert.equal(current.status, 'mangler');

    target.dispatchEvent(submitted('81831945779'));
    assert.equal(current.status, 'afleveret');
    assert.equal(current.statusText, 'Afleveret');
    assert.equal(current.deadline.getTime(), entry.deadline.getTime());
    off();
  });

  test('unsubscribe stops listening', () => {
    const target = new EventTarget();
    let calls = 0;
    const off = subscribeOpgaveSubmitted(target, URL_, () => { calls++; });
    off();
    target.dispatchEvent(submitted('81831945779'));
    assert.equal(calls, 0);
  });

  test('markEntrySubmitted keeps an already handed-in entry as is', () => {
    const detail = parseElevAfleveringDocument(doc(PAGE.replace('Ikke aflev./ Fravær: 100%', 'Afleveret / Fravær: 0%')), URL_);
    const entry = entryFromDetail(detail, new Date(2026, 8, 26));
    assert.equal(markEntrySubmitted(entry), entry);
  });
});
