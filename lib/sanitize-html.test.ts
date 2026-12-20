// Allowlist sanitizer for Lectio rich text. Two halves:
// 1. every known bypass of the old blocklist (and the usual XSS vectors) is
//    neutralised, checked both on the output string and on a re-parse of it;
// 2. normal Lectio content is unchanged: hand-written CKEditor/BBCode shapes
//    keep their structure, and real (anonymized) corpus fragments keep every
//    character of their text.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DOMParser as LinkedomDOMParser, parseHTML } from 'linkedom';

// The sanitizer uses the page's DOMParser; linkedom stands in for it here.
Object.defineProperty(globalThis, 'DOMParser', {
  configurable: true,
  writable: true,
  value: LinkedomDOMParser,
});
const { sanitizeHtml, sanitizeUrl } = await import('./sanitize-html');

function parseFragment(html: string): HTMLElement {
  const { document } = parseHTML(`<!DOCTYPE html><html><body><div id="root">${html}</div></body></html>`);
  return document.getElementById('root') as unknown as HTMLElement;
}

const ALLOWED_OUTPUT_TAGS = new Set([
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sub', 'sup', 'span', 'div', 'font', 'a',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'section', 'article', 'small', 'mark', 'del', 'ins', 'dl', 'dt', 'dd', 'figure', 'figcaption',
]);
const ALLOWED_OUTPUT_ATTRS = new Set([
  'title', 'class', 'style', 'dir', 'lang', 'href', 'target', 'rel', 'src', 'alt', 'width', 'height',
  'colspan', 'rowspan', 'align', 'valign', 'span', 'color', 'start', 'type', 'value',
  'data-bl-adaptive-text', 'data-bl-webvisning',
]);

/** Structural invariants every sanitized output must satisfy after a re-parse. */
function assertSafe(output: string): void {
  const root = parseFragment(output);
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.localName.toLowerCase();
    assert.equal(ALLOWED_OUTPUT_TAGS.has(tag), true);
    for (const attr of Array.from(el.attributes)) {
      assert.equal(ALLOWED_OUTPUT_ATTRS.has(attr.name.toLowerCase()), true);
      assert.equal(attr.name.toLowerCase().startsWith('on'), false);
      if (attr.name === 'href') assert.notEqual(sanitizeUrl(attr.value, 'link'), null);
      if (attr.name === 'src') assert.notEqual(sanitizeUrl(attr.value, 'image'), null);
      if (attr.name === 'style') assert.doesNotMatch(attr.value, /url\(|expression|javascript|\\|@import|behavior/i);
    }
  }
  assert.doesNotMatch(output, /<\s*(script|iframe|object|embed|svg|math|style|base|meta|link|form|template|noscript)\b/i);
  assert.doesNotMatch(output, /javascript\s*:|vbscript\s*:|data:text/i);
  // Idempotent: a second pass changes nothing (linkedom reorders attributes,
  // so compare structure, not the string).
  assert.deepEqual(shape(sanitizeHtml(output)), shape(output));
}

// ── 1. Bypass vectors ────────────────────────────────────────────────────

const VECTORS: Record<string, string> = {
  'script tag': '<p>a<script>alert(1)</script>b</p>',
  'uppercase script': '<SCRIPT>alert(1)</SCRIPT>',
  'img onerror': '<img src="x.png" onerror="alert(1)">',
  'body onload in fragment': '<body onload="alert(1)"><p>x</p></body>',
  'svg a xlink:href': '<svg><a xlink:href="javascript:alert(1)"><text x="0" y="20">klik</text></a></svg>',
  'svg a href': '<svg><a href="javascript:alert(1)"><circle r="40"></circle></a></svg>',
  'svg onload': '<svg onload="alert(1)"></svg>',
  'SMIL animate to javascript': '<svg><a><animate attributeName="href" to="javascript:alert(1)"/><text>x</text></a></svg>',
  'SMIL set': '<svg><set attributeName="onmouseover" to="alert(1)"/></svg>',
  'animate outside svg': '<animate attributeName="href" to="javascript:alert(1)">t</animate>',
  'math href': '<math><mi href="javascript:alert(1)">x</mi></math>',
  'math mXSS': '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>',
  'area href': '<map name="m"><area shape="rect" coords="0,0,10,10" href="javascript:alert(1)"></map><img src="a.png" usemap="#m">',
  'tab-split scheme': '<a href="java\tscript:alert(1)">x</a>',
  'newline-split scheme': '<a href="java\nscript:alert(1)">x</a>',
  'CR-split scheme': '<a href="java\rscript:alert(1)">x</a>',
  'entity tab-split scheme': '<a href="java&#x09;script:alert(1)">x</a>',
  'entity newline-split scheme': '<a href="java&#10;script:alert(1)">x</a>',
  'leading control char': '<a href="\u0001javascript:alert(1)">x</a>',
  'leading spaces': '<a href="   javascript:alert(1)">x</a>',
  'zero-width split': '<a href="java​script:alert(1)">x</a>',
  'mixed case scheme': '<a href="JaVaScRiPt:alert(1)">x</a>',
  'entity-encoded scheme': '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>',
  'padded entity scheme': '<a href="&#0000106avascript:alert(1)">x</a>',
  '&colon; scheme': '<a href="javascript&colon;alert(1)">x</a>',
  'vbscript': '<a href="vbscript:msgbox(1)">x</a>',
  'data: document link': '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
  'data: image link (only img may)': '<a href="data:image/png;base64,iVBORw0KGgo=">x</a>',
  'data: svg image': '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
  'data: html image': '<img src="data:text/html,<script>alert(1)</script>">',
  'javascript img src': '<img src="javascript:alert(1)">',
  'formaction button': '<form action="/x"><button formaction="javascript:alert(1)">Send</button></form>',
  'formaction input': '<input type="image" src="a.png" formaction="javascript:alert(1)">',
  'iframe srcdoc': '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  'srcdoc on allowed tag': '<div srcdoc="<script>alert(1)</script>">x</div>',
  'object data:': '<object data="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></object>',
  'embed': '<embed src="javascript:alert(1)">',
  'iframe javascript': '<iframe src="javascript:alert(1)"></iframe>',
  'base href': '<base href="javascript:alert(1)//"><a href="/x">x</a>',
  'meta refresh': '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
  'link import': '<link rel="import" href="data:text/html,<script>alert(1)</script>">',
  'style tag': '<style>body{background:url("javascript:alert(1)")}</style><p>x</p>',
  'style attr url': '<span style="background-image: url(javascript:alert(1)); color: red">x</span>',
  'style attr expression': '<span style="width: expression(alert(1)); color: blue">x</span>',
  'style attr escaped': '<span style="color: \\72 ed; background: url(x)">x</span>',
  'style attr behavior': '<span style="behavior: url(x.htc)">x</span>',
  'template': '<template><img src=x onerror=alert(1)></template>',
  'noscript mXSS': '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></p></noscript>',
  'xmp': '<xmp><img src=x onerror=alert(1)></xmp>',
  'comment': '<!-- <img src=x onerror=alert(1)> --><p>ok</p>',
  'conditional comment': '<!--[if IE]><script>alert(1)</script><![endif]-->',
  'textarea breakout': '<textarea></textarea><img src=x onerror=alert(1)></textarea>',
  'forged marker value': '<a href="javascript:alert(1)" data-bl-webvisning="javascript:alert(1)">x</a>',
  'unknown data attribute': '<span data-lectiocontextcard="S123" data-x="y">Navn</span>',
  'xlink:href on html a': '<a xlink:href="javascript:alert(1)">x</a>',
  'ping/download attrs': '<a href="https://x.example" ping="https://track.example" download>x</a>',
  'id/name clobbering': '<img src="a.png" name="getElementById"><a id="__proto__" href="/x">x</a>',
  'layout-escaping classes': '<div class="fixed inset-0 z-50 top-0 sticky">overlay</div>',
  'event on table cell': '<table><tr><td onmouseover="alert(1)" background="javascript:alert(1)">x</td></tr></table>',
  'video poster': '<video poster="javascript:alert(1)"><source src="x.mp4"></video>',
  'button with text': '<button onclick="alert(1)">Tryk</button>',
  'prototype-named attributes': '<span constructor="x" __proto__="y" hasOwnProperty="z" toString="w">x</span>',
  'prototype-named style properties': '<span style="constructor: red; __proto__: blue; toString: x; color: red">x</span>',
};

describe('bypass vectors are neutralised', () => {
  for (const [name, html] of Object.entries(VECTORS)) {
    test(name, () => {
      assertSafe(sanitizeHtml(html));
    });
  }

  test('SVG and MathML are dropped with their content, other unknown tags keep their text', () => {
    assert.equal(sanitizeHtml('a<svg><text>svg-tekst</text></svg>b'), 'ab');
    assert.equal(sanitizeHtml('a<math><mi>x</mi></math>b'), 'ab');
    assert.equal(sanitizeHtml('<center>Midt</center><custom-tag>Egen</custom-tag><label>Felt</label>'), 'MidtEgenFelt');
  });

  test('a disallowed href is removed but the link text stays', () => {
    assert.equal(sanitizeHtml('<a href="java\tscript:alert(1)">klik her</a>'), '<a>klik her</a>');
  });

  test('an image without a usable source is dropped', () => {
    assert.equal(sanitizeHtml('<p><img src="javascript:alert(1)">tekst</p>'), '<p>tekst</p>');
    assert.equal(sanitizeHtml('<img onerror="alert(1)">'), '');
  });

  test('target=_blank gets rel=noopener noreferrer; other rel values never pass', () => {
    const root = parseFragment(sanitizeHtml('<a href="https://x.example" target="_BLANK" rel="opener">x</a>'));
    const a = root.querySelector('a')!;
    assert.equal(a.getAttribute('target'), '_blank');
    assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
    const plain = parseFragment(sanitizeHtml('<a href="/x" rel="opener">x</a>')).querySelector('a')!;
    assert.equal(plain.hasAttribute('rel'), false);
    const named = parseFragment(sanitizeHtml('<a href="/x" target="lectioframe">x</a>')).querySelector('a')!;
    assert.equal(named.hasAttribute('target'), false);
  });

  test('style keeps only the allowed text properties', () => {
    const out = sanitizeHtml(
      '<span style="color:#c00; background-color: rgb(255, 255, 0); font-weight:700; font-style: italic; text-decoration: underline; text-align: center; position: fixed; font-size: 40px; color: red !important">x</span>',
    );
    const style = parseFragment(out).querySelector('span')!.getAttribute('style')!;
    assert.equal(style, 'color: #c00; background-color: rgb(255, 255, 0); font-weight: 700; font-style: italic; text-decoration: underline; text-align: center; color: red');
    assert.equal(sanitizeHtml('<span style="position: fixed; inset: 0">x</span>'), '<span>x</span>');
  });

  test('prototype-named attributes and style properties neither throw nor pass', () => {
    assert.equal(sanitizeHtml('<span constructor="x" __proto__="y">a</span>'), '<span>a</span>');
    const style = parseFragment(sanitizeHtml('<span style="constructor: red; __proto__: x; color: red">a</span>'))
      .querySelector('span')!.getAttribute('style');
    assert.equal(style, 'color: red');
  });

  test('our own markers survive with fixed values', () => {
    const root = parseFragment(sanitizeHtml(
      '<span style="color: black" data-bl-adaptive-text="evil">x</span><a href="https://v.example" data-bl-webvisning="1" target="_blank">Webvisning</a>',
    ));
    assert.equal(root.querySelector('span')!.getAttribute('data-bl-adaptive-text'), '');
    assert.equal(root.querySelector('a')!.getAttribute('data-bl-webvisning'), 'true');
  });

  test('deeply nested input does not overflow the stack', () => {
    const depth = 20_000;
    const html = '<div>'.repeat(depth) + 'bund' + '</div>'.repeat(depth);
    const out = sanitizeHtml(html);
    assert.equal(out.endsWith('</div>'), true);
    assert.equal(parseFragment(out).textContent, 'bund');
  });

  test('empty input', () => {
    assert.equal(sanitizeHtml(''), '');
  });
});

describe('sanitizeUrl', () => {
  const allowedLinks = [
    'https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1',
    'http://example.com',
    'mailto:laerer@skole.dk',
    'tel:+4512345678',
    '/lectio/94/ExerciseFileGet.aspx?type=opgavedef&entryid=1',
    'ExerciseFileGet.aspx?type=x:y',
    '../dokumenthent.aspx?documentid=1',
    '#anker',
    '?q=1',
    '//cdn.example.com/a.png',
    'Lektier til mandag.pdf',
  ];
  for (const url of allowedLinks) {
    test(`link allowed: ${url}`, () => assert.equal(sanitizeUrl(url, 'link'), url));
  }
  test('surrounding whitespace and embedded tab/newline are removed like the browser does', () => {
    assert.equal(sanitizeUrl('  https://x.example/a\nb  ', 'link'), 'https://x.example/ab');
  });
  for (const url of ['javascript:alert(1)', ' java\tscript:x', 'data:text/html,x', 'file:///etc/passwd', 'blob:https://x/1', 'ftp://x', '1javascript:x', '', '   ']) {
    test(`link refused: ${JSON.stringify(url)}`, () => assert.equal(sanitizeUrl(url, 'link'), null));
  }
  test('images take raster data: URLs only', () => {
    for (const type of ['png', 'jpeg', 'jpg', 'gif', 'webp']) {
      assert.notEqual(sanitizeUrl(`data:image/${type};base64,AAAA`, 'image'), null);
    }
    assert.equal(sanitizeUrl('data:image/svg+xml,<svg/>', 'image'), null);
    assert.equal(sanitizeUrl('data:image/png;base64,AAAA', 'link'), null);
    assert.equal(sanitizeUrl('mailto:x@y.dk', 'image'), null);
  });
});

// ── 2. Normal content looks identical ───────────────────────────────────

/** Structure-only view: tag names, sorted attributes, text. Attribute order and quoting are not rendering. */
function shape(html: string): unknown[] {
  const walk = (node: Node): unknown => {
    if (node.nodeType === 3) return node.nodeValue;
    const el = node as Element;
    const attrs = Array.from(el.attributes).map((a) => [a.name, a.value]).sort();
    return [el.localName, attrs, Array.from(el.childNodes).map(walk)];
  };
  return Array.from(parseFragment(html).childNodes).map(walk);
}

const NORMAL_CONTENT: Record<string, string> = {
  'CKEditor lesson note':
    '<p><span style="color: black" data-bl-adaptive-text="">Læs <strong>side 12-20</strong> i grundbogen.</span></p>' +
    '<ul><li>Opgave 1</li><li><em>Opgave 2</em> (svær)</li></ul>' +
    '<ol start="3" type="a"><li value="3">Tredje</li></ol>' +
    '<p style="text-align: center"><span style="background-color: yellow">Husk lommeregner!</span></p>' +
    '<h2>Afleveres</h2><p><a href="https://www.lectio.dk/lectio/94/dokumenthent.aspx?documentid=1" target="_blank" rel="noopener noreferrer">Opgaveark.pdf</a></p>' +
    '<blockquote>Citat</blockquote><pre><code>x = 1</code></pre><hr>' +
    '<p><img src="/lectio/94/GetImage.aspx?pictureid=1" alt="Figur 1" width="320" height="200"></p>',
  'legacy font and table':
    '<font color="#ff0000">Vigtigt</font><table><caption>Plan</caption><colgroup><col span="2"></colgroup>' +
    '<thead><tr><th colspan="2">Uge 51</th></tr></thead><tbody><tr><td align="center" valign="top">Man</td><td rowspan="2">Tir</td></tr></tbody></table>',
  'BBCode-rendered message':
    'Hej alle<br><br><b>Husk</b> at aflevere <i>i dag</i>.<br>' +
    '<a href="https://www.example.com/oplæg" target="_blank" rel="noopener noreferrer">https://www.example.com/oplæg</a><br>' +
    '<u>Understreget</u> <s>overstreget</s> H<sub>2</sub>O x<sup>2</sup><br><img src="https://www.example.com/billede.png">',
  'activity presentation': '<section class="lc-display-fragment"><h3>Slide 1</h3><figure><img src="/a.png" alt=""><figcaption>Graf</figcaption></figure></section>',
  'webvisning link': '<a href="https://www.lectio.dk/lectio/94/viewer.aspx?id=7" target="_blank" rel="noopener noreferrer" data-bl-webvisning="true">Webvisning</a>',
  'mail and phone': '<p>Skriv til <a href="mailto:kontor@skole.dk">kontor@skole.dk</a> eller ring <a href="tel:+4512345678">12 34 56 78</a></p>',
  'Lectio classes and titles': '<div class="ls-homework-note" title="Note">Læs til "Kapitel 3"</div><span class="ls-fonticon ls-lektier">bookmark</span>',
};

describe('normal content is unchanged', () => {
  for (const [name, html] of Object.entries(NORMAL_CONTENT)) {
    test(name, () => {
      assert.deepEqual(shape(sanitizeHtml(html)), shape(html));
    });
  }
});

// Real anonymized Lectio pages from the shared corpus (read-only). Lesson
// notes come from Lektier and the forside Lektier island, messages from the
// Beskeder list and the forside Beskeder island; the whole page body is
// checked too. Text is compared exactly (whitespace normalised only where
// dropped subtrees sat), so unwrapping must never lose a character.
const corpusPath = (rel: string) => fileURLToPath(new URL(`../test-corpus/${rel}`, import.meta.url));
const manifest = JSON.parse(readFileSync(corpusPath('manifest.json'), 'utf8')) as {
  entries: Array<{ page: string; fixture: string; expectHealth?: { result: 'ok' | 'fail' } }>;
};

/** Subtrees the sanitizer drops on purpose (code, embedded documents, form controls, SVG/MathML). */
const DROPPED_SELECTOR = [
  'script', 'style', 'template', 'noscript', 'noembed', 'noframes', 'xmp', 'iframe', 'frame', 'frameset',
  'object', 'embed', 'applet', 'param', 'svg', 'math', 'head', 'title', 'meta', 'link', 'base', 'input',
  'select', 'textarea', 'button', 'datalist', 'output', 'progress', 'meter', 'audio', 'video', 'source',
  'track', 'canvas', 'map', 'area', 'picture', 'slot',
].join(',');

function textWithoutDropped(html: string): string {
  const root = parseFragment(html);
  for (const el of Array.from(root.querySelectorAll(DROPPED_SELECTOR))) el.remove();
  return root.textContent ?? '';
}

const FRAGMENT_SELECTORS: Record<string, string[]> = {
  lektier: ['td[align="left"]', '.ls-homework-note'],
  forside: [
    '#s_m_Content_Content_kommIsland_pa',
    '#s_m_Content_Content_LektierIsland_pa',
    '#s_m_Content_Content_AktuelInformationIsland_pa',
  ],
  'beskeder-list': ['table tr'],
  'opgaver-list': ['table tr'],
};

describe('no content loss on corpus fragments', () => {
  for (const entry of manifest.entries) {
    // Adversarial fixtures (expectHealth fail) have the ids these selectors
    // look for renamed on purpose; only their whole-page check applies.
    const selectors = entry.expectHealth?.result === 'fail' ? undefined : FRAGMENT_SELECTORS[entry.page];
    const html = readFileSync(corpusPath(entry.fixture), 'utf8');
    const { document } = parseHTML(html);

    if (selectors) {
      test(`${entry.fixture}: notes/messages keep every character`, () => {
        const fragments = selectors.flatMap((s) => Array.from(document.querySelectorAll(s)));
        assert.ok(fragments.length > 0);
        for (const el of fragments) {
          const before = el.innerHTML;
          if (el.querySelector(DROPPED_SELECTOR)) {
            assert.equal(textWithoutDropped(sanitizeHtml(before)), textWithoutDropped(before));
          } else {
            assert.equal(parseFragment(sanitizeHtml(before)).textContent, parseFragment(before).textContent);
          }
        }
      });
    }

    test(`${entry.fixture}: whole page text survives`, () => {
      const body = document.body.innerHTML;
      const out = sanitizeHtml(body);
      assert.equal(textWithoutDropped(out), textWithoutDropped(body));
      assertSafe(out);
    });
  }
});
