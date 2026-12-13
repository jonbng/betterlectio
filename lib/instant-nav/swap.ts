/**
 * Instant navigation — fetched-page validation and in-place DOM swap.
 *
 * ASP.NET WebForms notes (why the form is *morphed*, not replaced):
 * - Every Lectio page is one `<form id="aspnetForm">` whose hidden fields
 *   (`__VIEWSTATE`, `__EVENTVALIDATION`, ...) belong to that page. A form on a
 *   swapped page must therefore carry the *fresh* fields from the fetched
 *   response, and its `action` must point at the new URL.
 * - Lectio's inline MAIN-world script captures `theForm = document.forms
 *   ['aspnetForm']` once at load. If we replaced the element, a native
 *   `__doPostBack` would submit the detached old form. Keeping the element and
 *   swapping its attributes + children keeps `theForm` valid and makes
 *   `theForm.__EVENTTARGET` resolve to the new hidden inputs.
 * - Scripts in the fetched document never run (DOMParser documents are
 *   inert) and are stripped, so page-specific Lectio JS (UpdatePanel/PRM
 *   init, widgets) is NOT re-initialised. That is why only pages that
 *   BetterLectio fully re-renders (native DOM hidden) are swap targets.
 */

export type FetchedPageProblem =
  | 'http_error'
  | 'not_html'
  | 'redirected'
  | 'login'
  | 'no_master_header'
  | 'no_form'
  | 'identity_changed';

export interface FetchedPageMeta {
  ok: boolean;
  status: number;
  contentType: string | null;
  /** Final response URL after redirects. */
  finalUrl: string;
  redirected: boolean;
}

/**
 * Logged-in student id as Lectio exposes it on every authenticated page
 * (same sources as profile-cache#getLoggedInUserId, but document-scoped).
 */
export function extractLoggedInStudentId(doc: Document): string | null {
  const meta = doc.querySelector('meta[name="msapplication-starturl"]');
  const metaMatch = (meta?.getAttribute('content') || '').match(/elevid=(\d+)/i);
  if (metaMatch) return metaMatch[1];
  const link = doc.querySelector<HTMLAnchorElement>(
    '#mobilMereSheetMenuList a[href*="elevid="]',
  );
  const linkMatch = (link?.getAttribute('href') || '').match(/elevid=(\d+)/i);
  return linkMatch ? linkMatch[1] : null;
}

/**
 * Decide whether a fetched response may be swapped in. Anything unexpected
 * (login redirect, maintenance page, other user's session, ...) returns a
 * problem so the caller falls back to a real navigation, which lets Lectio
 * and the normal content-script boot handle it exactly as today.
 *
 * `sameRoute` tells whether the final URL (after redirects) still classifies
 * as the requested instant page.
 */
export function assessFetchedPage(
  meta: FetchedPageMeta,
  doc: Document | null,
  opts: { sameRoute: boolean; expectedStudentId: string | null },
): FetchedPageProblem | null {
  if (!meta.ok || meta.status !== 200) return 'http_error';
  if (!meta.contentType || !/text\/html/i.test(meta.contentType)) return 'not_html';
  if (/\/login(_list)?\.aspx/i.test(meta.finalUrl)) return 'login';
  if (meta.redirected && !opts.sameRoute) return 'redirected';
  if (!doc) return 'not_html';
  if (doc.querySelector('input[type="password"]')) return 'login';
  if (!doc.querySelector('.ls-master-header')) return 'no_master_header';
  if (!doc.querySelector('form#aspnetForm')) return 'no_form';
  const fetchedId = extractLoggedInStudentId(doc);
  if (opts.expectedStudentId && fetchedId && fetchedId !== opts.expectedStudentId) {
    return 'identity_changed';
  }
  return null;
}

/** Elements that must never be moved from a fetched page into the live one. */
const STRIP_SELECTOR = 'script, noscript, template[shadowrootmode]';

function stripInert(root: Element | DocumentFragment): void {
  root.querySelectorAll(STRIP_SELECTOR).forEach((el) => el.remove());
}

function copyAttributes(from: Element, to: Element): void {
  for (const attr of Array.from(to.attributes)) {
    if (!from.hasAttribute(attr.name)) to.removeAttribute(attr.name);
  }
  for (const attr of Array.from(from.attributes)) {
    if (to.getAttribute(attr.name) !== attr.value) to.setAttribute(attr.name, attr.value);
  }
}

export interface SwapResult {
  /** True when the live aspnetForm element was kept and refilled. */
  formMorphed: boolean;
  title: string;
}

/**
 * Replace the native content (`#il-original-content`) with the fetched
 * page's body, keeping the live `#aspnetForm` element identity.
 *
 * Throws if the live document has no aspnetForm to morph: the caller must
 * then fall back to a full navigation (never leave a form-less page that a
 * native postback could hit).
 */
export function swapOriginalContent(
  wrapper: Element,
  fetched: Document,
  liveDoc: Document = wrapper.ownerDocument,
): SwapResult {
  const liveForm = wrapper.querySelector<HTMLFormElement>('form#aspnetForm');
  const newForm = fetched.querySelector<HTMLFormElement>('form#aspnetForm');
  if (!liveForm || !newForm) throw new Error('instant-nav: aspnetForm missing');
  const body = fetched.body;
  if (!body) throw new Error('instant-nav: fetched body missing');

  stripInert(body);

  // 1. Morph the form in place: fresh action/attributes + fresh children
  //    (including __VIEWSTATE / __EVENTVALIDATION hidden inputs).
  copyAttributes(newForm, liveForm);
  const formChildren = Array.from(newForm.childNodes).map((n) => liveDoc.importNode(n, true));
  liveForm.replaceChildren(...formChildren);

  // 2. Rebuild the wrapper from the fetched body, putting the live form
  //    element where the fetched form was.
  const nodes: Node[] = [];
  for (const child of Array.from(body.childNodes)) {
    if (child === newForm) {
      nodes.push(liveForm);
    } else if (child.nodeType === 1 && (child as Element).contains(newForm)) {
      // aspnetForm nested in a wrapper element: import the wrapper and put
      // the live form in place of the fetched one.
      const imported = liveDoc.importNode(child, true) as Element;
      const placeholder = imported.querySelector('form#aspnetForm');
      placeholder?.replaceWith(liveForm);
      nodes.push(imported);
    } else {
      nodes.push(liveDoc.importNode(child, true));
    }
  }
  wrapper.replaceChildren(...nodes);

  return { formMorphed: true, title: (fetched.title || '').trim() };
}

/**
 * Preact's `render(vnode, container)` marks the container with `__k`
 * (mangled `_children`, stable in the published preact 10 build). Finding
 * those lets us unmount every root inside a region before removing it, so
 * effects/listeners/intervals of the old page are cleaned up.
 */
export function findPreactRoots(region: Element): Element[] {
  const roots: Element[] = [];
  const walker = region.ownerDocument.createTreeWalker(region, 1 /* SHOW_ELEMENT */);
  let node = walker.currentNode as Element | null;
  while (node) {
    if (Object.prototype.hasOwnProperty.call(node, '__k')) roots.push(node);
    node = walker.nextNode() as Element | null;
  }
  // Unmount innermost first so parents don't touch already-detached DOM.
  return roots.reverse();
}

/** Body classes that belong to the shell and must survive a swap. */
const SHELL_BODY_CLASSES = new Set([
  'il-dashboard-active',
  'il-horizontal-navigation',
  'il-sidebar-navigation',
]);

/** Remove page-scoped classes added by injectors on the previous page. */
export function clearPageClasses(doc: Document): void {
  for (const cls of Array.from(doc.body.classList)) {
    if ((cls.startsWith('il-') || cls.startsWith('bl-')) && !SHELL_BODY_CLASSES.has(cls)) {
      doc.body.classList.remove(cls);
    }
  }
  doc.documentElement.classList.remove('il-studieplan-page', 'il-proevehold-page', 'il-spoergeskema-page');
}
