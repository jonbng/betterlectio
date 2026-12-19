/**
 * Allowlist HTML sanitizer for Lectio-sourced rich text (lesson notes,
 * homework, assignment notes, elevfeedback and message bodies).
 *
 * Defense in depth: the HTML comes from Lectio, but teachers and students
 * author it, and a compromised or buggy Lectio must not be able to run
 * script in the extension's page. A blocklist always misses something (SVG
 * `<a xlink:href>`, `<area href>`, `java\tscript:`, SMIL `<animate>`,
 * `formaction`, `srcdoc`, `data:` documents), so everything not listed here
 * is dropped:
 *
 * - Elements outside ALLOWED_TAGS are unwrapped (their text stays), except
 *   DROPPED_TAGS, which go with their whole subtree (script, style, embedded
 *   documents, form controls with no readable text, and the SVG and MathML
 *   namespaces, where HTML tag names mean something else).
 * - Attributes outside the per-tag allowlist are dropped. `style` keeps only a
 *   few text properties with plain values. URLs are checked after stripping
 *   control characters and whitespace (what the browser's URL parser ignores).
 * - Comments are dropped.
 *
 * The output is rebuilt node by node into a fresh tree (no in-place edits),
 * so nothing from the input survives unless it was explicitly copied.
 */

const HTML_NS = 'http://www.w3.org/1999/xhtml';

const ALLOWED_TAGS = new Set([
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sub', 'sup',
  'span', 'div', 'font', 'a',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  // Inert structure that Lectio's editors emit and our rich-text styles
  // target (e.g. `[&_section]:grid` on activity presentations). Unwrapping
  // them would change how normal content looks.
  'section', 'article', 'small', 'mark', 'del', 'ins', 'dl', 'dt', 'dd', 'figure', 'figcaption',
]);

/** Removed together with everything inside them. */
const DROPPED_TAGS = new Set([
  'script', 'style', 'template', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext',
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'param', 'portal', 'fencedframe',
  'svg', 'math',
  'head', 'title', 'meta', 'link', 'base',
  'input', 'select', 'textarea', 'button', 'datalist', 'output', 'progress', 'meter',
  'audio', 'video', 'source', 'track', 'canvas', 'map', 'area', 'picture', 'slot',
]);

const GLOBAL_ATTRS = new Set(['title', 'class', 'style', 'dir', 'lang']);

const TAG_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(['href', 'target']),
  img: new Set(['src', 'alt', 'width', 'height']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign']),
  th: new Set(['colspan', 'rowspan', 'align', 'valign']),
  tr: new Set(['align', 'valign']),
  col: new Set(['span']),
  colgroup: new Set(['span']),
  font: new Set(['color']),
  ol: new Set(['start', 'type']),
  li: new Set(['value']),
  p: new Set(['align']),
  div: new Set(['align']),
  h1: new Set(['align']),
  h2: new Set(['align']),
  h3: new Set(['align']),
  h4: new Set(['align']),
  h5: new Set(['align']),
  h6: new Set(['align']),
};

/**
 * Value-free markers that lib/activity-detail.ts adds before sanitizing and
 * our CSS reads (dark-mode text colour, Webvisning links). Their values are
 * replaced with fixed ones, so they carry nothing from the input.
 */
const MARKER_ATTRS: ReadonlyMap<string, string> = new Map([
  ['data-bl-adaptive-text', ''],
  ['data-bl-webvisning', 'true'],
]);

const LINK_TARGETS = new Set(['_blank', '_self', '_parent', '_top']);

// ── URLs ────────────────────────────────────────────────────────────────

/**
 * Characters the URL parser skips or that hide a scheme: C0/C1 controls,
 * space, and Unicode spaces / zero-width characters / BOM.
 */
// eslint-disable-next-line no-control-regex
const URL_IGNORED_CHARS = /[\x00-\x20\x7f-\xa0\u1680\u180e\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/g;
/** What the browser itself removes: tab/LF/CR anywhere, C0+space at the ends. */
// eslint-disable-next-line no-control-regex
const URL_BROWSER_STRIPPED = /[\t\n\r]/g;
// eslint-disable-next-line no-control-regex
const URL_EDGE_TRIM = /^[\x00-\x20]+|[\x00-\x20]+$/g;

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const LINK_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const IMAGE_SCHEMES = new Set(['http', 'https']);
const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp)[;,]/i;

/**
 * The URL to keep, or null when it must be dropped. `kind` decides which
 * schemes are allowed: links take http(s), mailto and tel; images take
 * http(s) and raster `data:image/*`. Relative URLs are always allowed.
 */
export function sanitizeUrl(value: string, kind: 'link' | 'image'): string | null {
  const probe = value.replace(URL_IGNORED_CHARS, '');
  if (!probe) return null;
  const scheme = SCHEME_RE.exec(probe)?.[1]?.toLowerCase();
  if (scheme) {
    if (kind === 'image' && scheme === 'data') {
      if (!DATA_IMAGE_RE.test(probe)) return null;
    } else if (!(kind === 'link' ? LINK_SCHEMES : IMAGE_SCHEMES).has(scheme)) {
      return null;
    }
  } else if (/^[^/?#]*:/.test(probe)) {
    // A colon before any path/query/fragment that is not a valid scheme
    // (e.g. "1javascript:"): browsers treat it as relative, but nothing
    // legitimate looks like this, so drop it rather than reason about it.
    return null;
  }
  return value.replace(URL_BROWSER_STRIPPED, '').replace(URL_EDGE_TRIM, '');
}

// ── Attribute values ────────────────────────────────────────────────────

const COLOR_RE = /^(?:#[0-9a-f]{3,8}|[a-z]{3,30}|(?:rgb|rgba|hsl|hsla)\(\s*[\d.\s,%/+-]{1,60}\))$/i;
const LENGTH_RE = /^\d{1,5}(?:\.\d{1,3})?(?:px|%)?$/i;
const SMALL_INT_RE = /^\d{1,4}$/;
const ALIGN_RE = /^(?:left|right|center|justify|top|middle|bottom|baseline)$/i;
const OL_TYPE_RE = /^[1aAiI]$/;
/** Class tokens: plain identifiers only, and never ones that take an element out of the flow. */
const CLASS_TOKEN_RE = /^[A-Za-z_][\w-]{0,63}$/;
const LAYOUT_ESCAPE_CLASS_RE = /^(?:fixed|absolute|sticky|inset(?:-.*)?|(?:top|right|bottom|left|start|end)-.*|-?z-.*)$/;

// Maps, not object literals: names come from the input, and a lookup like
// STYLE_PROPS['constructor'] must not find Object.prototype members.
const STYLE_PROPS: ReadonlyMap<string, RegExp> = new Map([
  ['color', COLOR_RE],
  ['background-color', COLOR_RE],
  ['font-weight', /^(?:normal|bold|bolder|lighter|[1-9]00)$/i],
  ['font-style', /^(?:normal|italic|oblique)$/i],
  ['text-decoration', /^(?:(?:none|underline|overline|line-through|solid|double|dotted|dashed|wavy)\s*){1,4}$/i],
  ['text-align', /^(?:left|right|center|justify|start|end)$/i],
]);

function sanitizeStyle(value: string): string | null {
  const kept: string[] = [];
  for (const declaration of value.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const prop = declaration.slice(0, colon).trim().toLowerCase();
    const raw = declaration.slice(colon + 1).trim().replace(/\s*!\s*important$/i, '');
    const allowed = STYLE_PROPS.get(prop);
    if (allowed && allowed.test(raw)) kept.push(`${prop}: ${raw}`);
  }
  return kept.length ? kept.join('; ') : null;
}

function sanitizeClass(value: string): string | null {
  const tokens = value
    .split(/\s+/)
    .filter((token) => CLASS_TOKEN_RE.test(token) && !LAYOUT_ESCAPE_CLASS_RE.test(token));
  return tokens.length ? tokens.join(' ') : null;
}

function sanitizeAttr(tag: string, name: string, value: string): string | null {
  switch (name) {
    case 'href':
      return sanitizeUrl(value, 'link');
    case 'src':
      return sanitizeUrl(value, 'image');
    case 'style':
      return sanitizeStyle(value);
    case 'class':
      return sanitizeClass(value);
    case 'title':
    case 'alt':
      return value;
    case 'dir':
      return /^(?:ltr|rtl|auto)$/i.test(value) ? value : null;
    case 'lang':
      return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value) ? value : null;
    case 'target':
      return LINK_TARGETS.has(value.trim().toLowerCase()) ? value.trim().toLowerCase() : null;
    case 'color':
      return COLOR_RE.test(value.trim()) ? value.trim() : null;
    case 'width':
    case 'height':
      return LENGTH_RE.test(value.trim()) ? value.trim() : null;
    case 'colspan':
    case 'rowspan':
    case 'span':
    case 'start':
    case 'value':
      return SMALL_INT_RE.test(value.trim()) ? value.trim() : null;
    case 'type':
      return tag === 'ol' && OL_TYPE_RE.test(value.trim()) ? value.trim() : null;
    case 'align':
    case 'valign':
      return ALIGN_RE.test(value.trim()) ? value.trim().toLowerCase() : null;
    default:
      return null;
  }
}

// ── Tree copy ───────────────────────────────────────────────────────────

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

function tagOf(el: Element): string {
  return (el.localName || el.tagName || '').toLowerCase();
}

function isForeign(el: Element): boolean {
  const ns = el.namespaceURI;
  return !!ns && ns !== HTML_NS;
}

function copyElement(source: Element, tag: string, doc: Document): Element | null {
  const out = doc.createElement(tag);
  // `tag` is always in ALLOWED_TAGS here, so this never reaches the prototype.
  const allowed = Object.hasOwn(TAG_ATTRS, tag) ? TAG_ATTRS[tag] : undefined;
  for (const attr of Array.from(source.attributes)) {
    const name = attr.name.toLowerCase();
    const marker = MARKER_ATTRS.get(name);
    if (marker !== undefined) {
      out.setAttribute(name, marker);
      continue;
    }
    if (!GLOBAL_ATTRS.has(name) && !allowed?.has(name)) continue;
    const clean = sanitizeAttr(tag, name, attr.value);
    if (clean !== null) out.setAttribute(name, clean);
  }
  // An image without a usable source shows nothing but a broken-image box.
  if (tag === 'img' && !out.hasAttribute('src')) return null;
  if (tag === 'a') {
    if (out.getAttribute('target') === '_blank') out.setAttribute('rel', 'noopener noreferrer');
  }
  return out;
}

/** Copy the allowed part of `source`'s children into `target`, iteratively (no recursion limit). */
function copyChildren(source: Node, target: Node, doc: Document): void {
  const stack: Array<[Node, Node]> = [];
  const pushChildren = (from: Node, into: Node) => {
    const children = from.childNodes;
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push([children[i], into]);
  };
  pushChildren(source, target);
  while (stack.length) {
    const [node, into] = stack.pop()!;
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE) {
      into.appendChild(doc.createTextNode(node.nodeValue ?? ''));
      continue;
    }
    if (node.nodeType !== ELEMENT_NODE) continue; // comments, processing instructions
    const el = node as Element;
    const tag = tagOf(el);
    if (isForeign(el) || DROPPED_TAGS.has(tag)) continue;
    if (ALLOWED_TAGS.has(tag)) {
      const copy = copyElement(el, tag, doc);
      if (!copy) continue;
      into.appendChild(copy);
      pushChildren(el, copy);
    } else {
      // Unknown element: keep its content in place of it.
      pushChildren(el, into);
    }
  }
}

/**
 * Sanitize an HTML fragment for `dangerouslySetInnerHTML`. Normal Lectio rich
 * text (paragraphs, lists, links, images, tables, colours, bold/italic)
 * comes out unchanged.
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(
    `<!DOCTYPE html><html><head></head><body>${html}</body></html>`,
    'text/html',
  );
  const out = doc.createElement('div');
  if (doc.body) copyChildren(doc.body, out, doc);
  return out.innerHTML;
}
