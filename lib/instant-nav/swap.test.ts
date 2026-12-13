import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  assessFetchedPage,
  clearPageClasses,
  extractLoggedInStudentId,
  findPreactRoots,
  swapOriginalContent,
  type FetchedPageMeta,
} from './swap';

function lectioPage(opts: {
  title?: string;
  action?: string;
  viewstate?: string;
  studentId?: string;
  content?: string;
  header?: boolean;
  wrapForm?: boolean;
} = {}): string {
  const {
    title = 'Karakterer - Lectio',
    action = './grade_report.aspx?elevid=111',
    viewstate = 'VS-FRESH',
    studentId = '111',
    content = '<table id="s_m_Content_Content_karakterView_KarakterGV"><tr><td>12</td></tr></table>',
    header = true,
    wrapForm = false,
  } = opts;
  const form = `<form method="post" action="${action}" id="aspnetForm">
      <input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="${viewstate}" />
      <input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="EV-${viewstate}" />
      <script>var theForm = document.forms['aspnetForm'];</script>
      ${header ? '<div class="ls-master-header">hdr</div>' : ''}
      <div id="content">${content}</div>
    </form>`;
  return `<!DOCTYPE html><html><head><title>${title}</title>
    <meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=${studentId}"></head>
    <body><div id="pre">pre</div>${wrapForm ? `<div id="outer">${form}</div>` : form}<script>alert(1)</script><noscript>x</noscript></body></html>`;
}

const okMeta: FetchedPageMeta = {
  ok: true,
  status: 200,
  contentType: 'text/html; charset=utf-8',
  finalUrl: 'https://www.lectio.dk/lectio/94/grade_report.aspx',
  redirected: false,
};

function doc(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

describe('assessFetchedPage', () => {
  const opts = { sameRoute: true, expectedStudentId: '111' };

  test('accepts a normal authenticated page', () => {
    expect(assessFetchedPage(okMeta, doc(lectioPage()), opts)).toBeNull();
  });

  test('rejects HTTP errors and non-HTML', () => {
    expect(assessFetchedPage({ ...okMeta, ok: false, status: 500 }, doc(lectioPage()), opts)).toBe('http_error');
    expect(assessFetchedPage({ ...okMeta, contentType: 'application/pdf' }, null, opts)).toBe('not_html');
    expect(assessFetchedPage({ ...okMeta, contentType: null }, null, opts)).toBe('not_html');
  });

  test('rejects login redirects and login forms', () => {
    expect(assessFetchedPage(
      { ...okMeta, redirected: true, finalUrl: 'https://www.lectio.dk/lectio/94/login.aspx?ReturnUrl=x' },
      doc(lectioPage()),
      { ...opts, sameRoute: false },
    )).toBe('login');
    const loginDoc = doc(lectioPage({ content: '<input type="password" name="pw">' }));
    expect(assessFetchedPage(okMeta, loginDoc, opts)).toBe('login');
  });

  test('rejects redirects to a different page, accepts same-route redirects', () => {
    const d = doc(lectioPage());
    expect(assessFetchedPage({ ...okMeta, redirected: true }, d, { ...opts, sameRoute: false })).toBe('redirected');
    expect(assessFetchedPage({ ...okMeta, redirected: true }, d, opts)).toBeNull();
  });

  test('rejects maintenance/error pages without header or form', () => {
    expect(assessFetchedPage(okMeta, doc(lectioPage({ header: false })), opts)).toBe('no_master_header');
    expect(assessFetchedPage(okMeta, doc('<html><body><div class="ls-master-header"></div></body></html>'), opts)).toBe('no_form');
  });

  test('rejects a page for a different logged-in student (shared PC)', () => {
    expect(assessFetchedPage(okMeta, doc(lectioPage({ studentId: '999' })), opts)).toBe('identity_changed');
    expect(extractLoggedInStudentId(doc(lectioPage({ studentId: '42' })))).toBe('42');
  });
});

describe('swapOriginalContent', () => {
  function liveDocument() {
    const live = doc(`<html><body><div id="il-lectio-content"><div id="il-original-content">
        <div id="old-pre">old</div>
        <form method="post" action="./OpgaverElev.aspx" id="aspnetForm" data-old="1">
          <input type="hidden" name="__VIEWSTATE" value="VS-OLD" />
          <div class="ls-master-header">old hdr</div>
        </form>
      </div></div></body></html>`);
    const wrapper = live.getElementById('il-original-content')!;
    const form = live.getElementById('aspnetForm')!;
    return { live, wrapper, form };
  }

  test('keeps the live form element but gives it fresh action + ViewState', () => {
    const { live, wrapper, form } = liveDocument();
    const fetched = doc(lectioPage({ viewstate: 'VS-NEW' }));
    const result = swapOriginalContent(wrapper, fetched, live);

    const after = live.getElementById('aspnetForm')!;
    expect(after).toBe(form); // identity preserved for MAIN-world theForm
    expect(after.getAttribute('action')).toBe('./grade_report.aspx?elevid=111');
    expect(after.hasAttribute('data-old')).toBe(false);
    const vs = after.querySelector<HTMLInputElement>('input[name="__VIEWSTATE"]')!;
    expect(vs.getAttribute('value')).toBe('VS-NEW');
    expect(after.querySelectorAll('input[name="__VIEWSTATE"]').length).toBe(1);
    expect(after.querySelector('input[name="__EVENTVALIDATION"]')!.getAttribute('value')).toBe('EV-VS-NEW');
    expect(live.getElementById('s_m_Content_Content_karakterView_KarakterGV')).not.toBeNull();
    expect(result.title).toBe('Karakterer - Lectio');
  });

  test('replaces surrounding body content and strips scripts', () => {
    const { live, wrapper } = liveDocument();
    swapOriginalContent(wrapper, doc(lectioPage()), live);
    expect(live.getElementById('old-pre')).toBeNull();
    expect(live.getElementById('pre')).not.toBeNull();
    expect(wrapper.querySelectorAll('script').length).toBe(0);
    expect(wrapper.querySelectorAll('noscript').length).toBe(0);
    expect(wrapper.querySelectorAll('form').length).toBe(1);
  });

  test('handles an aspnetForm nested inside a wrapper element', () => {
    const { live, wrapper, form } = liveDocument();
    swapOriginalContent(wrapper, doc(lectioPage({ wrapForm: true, viewstate: 'VS-N' })), live);
    const outer = live.getElementById('outer')!;
    expect(outer.querySelector('#aspnetForm')).toBe(form);
    expect(form.querySelector('input[name="__VIEWSTATE"]')!.getAttribute('value')).toBe('VS-N');
  });

  test('throws (→ full reload) when either side lacks aspnetForm', () => {
    const { live, wrapper } = liveDocument();
    expect(() => swapOriginalContent(wrapper, doc('<html><body><p>no form</p></body></html>'), live)).toThrow();
    const noForm = doc('<html><body><div id="il-original-content"></div></body></html>');
    expect(() => swapOriginalContent(noForm.getElementById('il-original-content')!, doc(lectioPage()), noForm)).toThrow();
  });
});

describe('teardown helpers', () => {
  test('findPreactRoots finds render containers innermost-first', () => {
    const d = doc('<html><body><div id="region"><div id="a"><div id="b"></div></div><div id="c"></div></div></body></html>');
    const a = d.getElementById('a')! as unknown as Record<string, unknown>;
    const b = d.getElementById('b')! as unknown as Record<string, unknown>;
    a.__k = {};
    b.__k = {};
    const roots = findPreactRoots(d.getElementById('region')!).map((el) => el.id);
    expect(roots).toEqual(['b', 'a']);
  });

  test('clearPageClasses keeps shell classes only', () => {
    const d = doc('<html class="il-ready dark il-studieplan-page"><body class="il-dashboard-active il-sidebar-navigation il-lektier-page-active il-forside bl-beskeder-compose-active lectio-native"></body></html>');
    clearPageClasses(d);
    expect(Array.from(d.body.classList).sort()).toEqual(['il-dashboard-active', 'il-sidebar-navigation', 'lectio-native']);
    expect(d.documentElement.classList.contains('il-ready')).toBe(true);
    expect(d.documentElement.classList.contains('dark')).toBe(true);
    expect(d.documentElement.classList.contains('il-studieplan-page')).toBe(false);
  });

  test('clearPageClasses drops the spørgeskema page scope', () => {
    const d = doc('<html class="il-ready il-spoergeskema-page"><body></body></html>');
    clearPageClasses(d);
    expect(d.documentElement.classList.contains('il-spoergeskema-page')).toBe(false);
    expect(d.documentElement.classList.contains('il-ready')).toBe(true);
  });
});
