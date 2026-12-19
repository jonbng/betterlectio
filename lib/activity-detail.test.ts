import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  extractWebvisningUrl,
  isQuestionnaireUrl,
  markAdaptiveActivityText,
  parseActivityQuestionnaires,
  parseHomeworkEntryId,
  sanitizeActivityHtml,
} from './activity-detail';

const BASE_URL = 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1';

function fragment(html: string): HTMLElement {
  const doc = new DOMParser().parseFromString(`<main id="root">${html}</main>`, 'text/html');
  return doc.querySelector('#root') as unknown as HTMLElement;
}

describe('Webvisning links', () => {
  test('extracts only URLs from recognized viewer commands', () => {
    assert.equal(
      extractWebvisningUrl("window.open('/lectio/94/viewer.aspx?id=7', '_blank')", BASE_URL),
      'https://www.lectio.dk/lectio/94/viewer.aspx?id=7',
    );
    assert.equal(
      extractWebvisningUrl("Lectio.OpenWindow('https://files.example.test/view/7')", BASE_URL),
      'https://files.example.test/view/7',
    );
    assert.equal(extractWebvisningUrl("doSomething('/lectio/94/not-allowed')", BASE_URL), null);
    assert.equal(extractWebvisningUrl("window.open('javascript:alert(1)')", BASE_URL), null);
  });

  test('turns a placeholder Webvisning anchor into a safe normal link', () => {
    const root = fragment(`
      <a href="#" onclick="window.open('/lectio/94/viewer.aspx?id=7'); return false;">Webvisning</a>
    `);

    sanitizeActivityHtml(root, BASE_URL);
    const anchor = root.querySelector('a')!;
    assert.equal(anchor.getAttribute('href'), 'https://www.lectio.dk/lectio/94/viewer.aspx?id=7');
    assert.equal(anchor.getAttribute('onclick'), null);
    assert.equal(anchor.getAttribute('target'), '_blank');
    assert.equal(anchor.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(anchor.getAttribute('data-bl-webvisning'), 'true');
  });

  test('does not preserve an unsafe or unrecognized Webvisning action', () => {
    const root = fragment('<a href="#" onclick="runArbitraryCode()">Webvisning</a>');
    sanitizeActivityHtml(root, BASE_URL);
    const anchor = root.querySelector('a')!;
    assert.equal(anchor.getAttribute('href'), null);
    assert.equal(anchor.getAttribute('onclick'), null);
  });
});

describe('adaptive activity rich text', () => {
  test('marks explicit black foregrounds without changing other authored styling', () => {
    const root = fragment(`
      <span id="hex" style="font-weight: bold; color: #000000">Black</span>
      <span id="rgb" style="color: rgb(0, 0, 0)">Black RGB</span>
      <font id="legacy" color="black">Legacy black</font>
      <span id="background" style="background-color: #000000">Black background</span>
      <span id="red" style="color: #c00000">Red</span>
    `);

    sanitizeActivityHtml(root, BASE_URL);

    assert.equal(root.querySelector('#hex')?.hasAttribute('data-bl-adaptive-text'), true);
    assert.equal(root.querySelector('#rgb')?.hasAttribute('data-bl-adaptive-text'), true);
    assert.equal(root.querySelector('#legacy')?.hasAttribute('data-bl-adaptive-text'), true);
    assert.equal(root.querySelector('#background')?.hasAttribute('data-bl-adaptive-text'), false);
    assert.equal(root.querySelector('#red')?.hasAttribute('data-bl-adaptive-text'), false);
    assert.equal(root.querySelector<HTMLElement>('#hex')?.style.color, '#000000');
    assert.equal(root.querySelector<HTMLElement>('#red')?.style.color, '#c00000');
  });

  test('can mark Lectio rich text already present on a direct activity page', () => {
    const root = fragment('<article><p style="color: black">Native activity text</p></article>');

    assert.equal(markAdaptiveActivityText(root), 1);
    assert.equal(root.querySelector('p')?.hasAttribute('data-bl-adaptive-text'), true);
  });
});

// Synthetic lesson-page fragments modeled on Lectio's aktivitetforside2 markup
// (TOC side list + inline homework articles). No private capture contains a
// lesson with a spørgeskema, so the link shapes follow Lectio's own
// /spoergeskema/ URLs seen on the overview and report pages.
function lessonPage(toc: string, content: string, extra = ''): Document {
  return new DOMParser().parseFromString(
    `<html><body>
      <nav class="ls-master-header"><a href="/lectio/94/spoergeskema/spoergeskema_rapport.aspx">Spørgeskema</a></nav>
      <div id="s_m_Content_Content_tocAndToolbar_actHeader">
        <a class="s2skemabrik s2normal" data-brikid="ABS81455470894" data-tooltip="14/12-2026 12:25 til 14:05"></a>
      </div>
      <div id="s_m_Content_Content_tocAndToolbar_tocContainer"><ul class="ls-toc-side-list">${toc}</ul></div>
      <div id="s_m_Content_Content_tocAndToolbar_outerContentContainer">
        <div id="s_m_Content_Content_tocAndToolbar_inlineHomeworkDiv">${content}</div>
      </div>
      ${extra}
    </body></html>`,
    'text/html',
  ) as unknown as Document;
}

describe('spørgeskemaer on the lesson page', () => {
  test('parses a spørgeskema from the lesson side list with its title', () => {
    const doc = lessonPage(
      `<li data-toc-reference-id="SP1"><div><img src="/lectio/img/questionnaire.auto" alt="" /></div>
        <div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=83965810919&amp;prevurl=aktivitet%2faktivitetforside2.aspx">Evaluering af forløbet</a></div></li>`,
      '',
    );
    const list = parseActivityQuestionnaires(doc, BASE_URL);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      id: '83965810919',
      title: 'Evaluering af forløbet',
      url: 'https://www.lectio.dk/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=83965810919&prevurl=aktivitet%2faktivitetforside2.aspx',
      action: 'answer',
      resultsUrl: null,
      state: null,
    });
  });

  test('uses the article heading when the link only says "Besvar", and dedupes by id', () => {
    const doc = lessonPage(
      `<li><div class="ls-homework-toc"><a href="#SP2">Trivselsmåling</a></div></li>`,
      `<h1 class="ls-paper-section-heading">Øvrigt indhold</h1>
       <article><h2>Trivselsmåling 2g</h2>
         <p><a href="spoergeskema/spoergeskema_besvar.aspx?id=555">Besvar</a></p>
         <p><a href="/lectio/94/spoergeskema/spoergeskemarapportering.aspx?id=555">Se resultat</a></p>
       </article>`,
    );
    const list = parseActivityQuestionnaires(doc, 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1');
    assert.equal(list.length, 1);
    assert.equal(list[0].title, 'Trivselsmåling 2g');
    assert.equal(list[0].action, 'answer');
    assert.equal(list[0].url, 'https://www.lectio.dk/lectio/94/aktivitet/spoergeskema/spoergeskema_besvar.aspx?id=555');
    assert.equal(list[0].resultsUrl, 'https://www.lectio.dk/lectio/94/spoergeskema/spoergeskemarapportering.aspx?id=555');
  });

  test('a display-mode link means "view", a report-only link means "results", and Lectio\'s text sets the state', () => {
    const doc = lessonPage(
      `<li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?mode=display&amp;id=7">Feedback på projektet</a> (besvaret)</div></li>
       <li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskemarapportering.aspx?id=8">Afstemning</a> – lukket</div></li>
       <li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=9">Ny måling</a> (ikke besvaret)</div></li>`,
      '',
    );
    const list = parseActivityQuestionnaires(doc, BASE_URL);
    assert.deepEqual(
      list.map((q) => [q.id, q.action, q.state]),
      [['7', 'view', 'answered'], ['8', 'results', 'closed'], ['9', 'answer', null]],
    );
  });

  test('teacher prose around the link never sets a state', () => {
    const doc = lessonPage(
      `<li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=11">Evaluering</a> – skal være besvaret inden fredag</div></li>
       <li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=12">Spørgeskema om det afsluttede forløb</a></div></li>`,
      `<h1 class="ls-paper-section-heading">Lektier</h1>
       <article><h2>Evaluering af forløbet</h2>
         <p>Nu hvor forløbet er afsluttet, vil jeg gerne høre jeres mening.</p>
         <p><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=5">Besvar</a></p>
         <p>Det skal være besvaret inden fredag.</p>
       </article>
       <article><h2>Afstemning</h2>
         <p>Afstemningen er lukket for jer, der har været på ekskursion.</p>
         <ul><li><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=6">Afstemning</a> (besvaret)</li></ul>
       </article>`,
    );
    const list = parseActivityQuestionnaires(doc, BASE_URL);
    assert.deepEqual(
      list.map((q) => [q.id, q.action, q.state]),
      [['11', 'answer', null], ['12', 'answer', null], ['5', 'answer', null], ['6', 'answer', null]],
    );
  });

  test('ignores the menu link, links without a numeric id, other hosts and links outside the lesson content', () => {
    const doc = lessonPage(
      `<li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_rapport.aspx">Spørgeskema</a></div></li>
       <li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=abc">Forkert</a></div></li>
       <li><div class="ls-homework-toc"><a href="https://evil.example/spoergeskema/spoergeskema_besvar.aspx?id=1">Phish</a></div></li>
       <li><div class="ls-homework-toc"><a href="javascript:alert(1)//spoergeskema/spoergeskema_besvar.aspx?id=1">JS</a></div></li>`,
      '',
      `<footer><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=42">Udenfor</a></footer>`,
    );
    assert.deepEqual(parseActivityQuestionnaires(doc, BASE_URL), []);
  });

  test('a generic label with no context gives an empty title (the UI supplies its own)', () => {
    const doc = lessonPage(
      `<li><div class="ls-homework-toc"><a href="/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=3">Spørgeskema</a></div></li>`,
      '',
    );
    assert.equal(parseActivityQuestionnaires(doc, BASE_URL)[0].title, '');
  });

  test('isQuestionnaireUrl matches only answer/report links with an id', () => {
    assert.equal(isQuestionnaireUrl('/lectio/94/spoergeskema/spoergeskema_besvar.aspx?id=1', BASE_URL), true);
    assert.equal(isQuestionnaireUrl('/lectio/94/spoergeskema/spoergeskema_rapport.aspx', BASE_URL), false);
    assert.equal(isQuestionnaireUrl('/lectio/94/lc/1/res/2/x.pdf', BASE_URL), false);
  });
});

describe('homework entry id', () => {
  test('reads the header brick absid, not the ?id= of a tab link', () => {
    const doc = lessonPage('', '');
    assert.equal(
      parseHomeworkEntryId(doc, 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?id=81455470895&lectab=elevindhold'),
      '81455470894',
    );
  });

  test('falls back to ?absid= and never to ?id=', () => {
    const empty = new DOMParser().parseFromString('<html><body></body></html>', 'text/html') as unknown as Document;
    assert.equal(parseHomeworkEntryId(empty, 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=123'), '123');
    assert.equal(parseHomeworkEntryId(empty, 'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?id=456'), null);
  });
});
