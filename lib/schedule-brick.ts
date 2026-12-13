// Shared parse + render for redesigned schedule bricks (SkemaNy week grid and
// the forside day panel). Pure DOM, no extension APIs, so it is unit-tested
// with linkedom (`schedule-brick.test.ts`).
//
// Native brick content comes in a few shapes (live 2026-12 markup):
//   schedule, plain:   <hold> • <teacher> • <room>
//   schedule, titled:  <span word-wrap>Title</span>\n<hold> <hold> • <t> <t> • <room>
//                      (Lectio also puts the title *after* the hold line on
//                      "Ændret!" bricks)
//   exam (prøvehold):  <span word-wrap>2v En skr. prv.</span>\n<b>ROOM</b>
//   forside:           "1. modul - <hold> • <t> • <room>" or
//                      "15:00-16:30 - <span nowrap>Title</span> - <hold> • <t>"
// The room is plain text, so it is found structurally (the last "•" segment
// that holds no context card), never by line position.

const GROUP_CARD = /^(HE|GE|SC)\d/i;
const TEACHER_CARD = /^T\d/i;
const ROOM_CARD = /^RO\d/i;
const CARD_MARK = '\u0001';

export interface BrickParts {
  /** Lectio's own activity title ("Prøve", "Ekskursion", lesson topic). */
  title: string;
  titleEl: HTMLElement | null;
  /** Hold/group context-card spans, in Lectio's order. */
  holdEls: HTMLElement[];
  teacherEls: HTMLElement[];
  room: string;
}

function cardId(el: Element): string {
  return el.getAttribute('data-lectiocontextcard') ?? el.getAttribute('data-lectioContextCard') ?? '';
}

/** Context-card elements. Matched by attribute value rather than a CSS
 * attribute selector: browsers lowercase `data-lectioContextCard`, linkedom
 * (tests) keeps Lectio's casing and its selector engine is case-sensitive. */
function findCards(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('*')).filter((node) => !!cardId(node));
}

function findTitleSpan(content: Element): HTMLElement | null {
  const spans = Array.from(content.querySelectorAll<HTMLElement>('span'));
  for (const span of spans) {
    if (cardId(span)) continue;
    const style = (span.getAttribute('style') ?? '').toLowerCase();
    if (!style.includes('word-wrap') && !style.includes('white-space')) continue;
    if (!(span.textContent ?? '').trim()) continue;
    return span;
  }
  return null;
}

function roomFromTooltip(tooltip: string): string {
  // First "Lokale:"/"Lokaler:" line only: exam notes repeat "Lokale:" inside
  // the Note section, the meta line always comes first.
  const match = tooltip.match(/^\s*Lokaler?:\s*(.+?)\s*$/m);
  return match?.[1] ?? '';
}

export function parseBrickParts(content: Element, tooltip = ''): BrickParts {
  const cards = findCards(content);
  const holdEls = cards.filter((el) => GROUP_CARD.test(cardId(el)));
  const teacherEls = cards.filter((el) => TEACHER_CARD.test(cardId(el)));
  const roomCard = cards.find((el) => ROOM_CARD.test(cardId(el)));

  const titleEl = findTitleSpan(content);
  const title = (titleEl?.textContent ?? '').replace(/\s+/g, ' ').trim();

  let room = (roomCard?.textContent ?? '').trim();
  if (!room) {
    const clone = content.cloneNode(true) as Element;
    const doc = content.ownerDocument;
    const cloneTitle = findTitleSpan(clone);
    cloneTitle?.remove();
    for (const card of findCards(clone)) {
      card.replaceWith(doc.createTextNode(CARD_MARK));
    }
    const lines = (clone.textContent ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && !room; i--) {
      if (!lines[i].includes('•')) continue;
      const segments = lines[i].split('•');
      const last = (segments[segments.length - 1] ?? '').replace(/\s+/g, ' ').trim();
      if (last && !last.includes(CARD_MARK)) room = last;
      // A "•" line was found: it is the hold/teacher line whether or not it
      // ends in a room. Don't keep looking at other lines.
      break;
    }
  }
  if (!room) {
    // Exam bricks carry the room as bold text without separators.
    room = (content.querySelector('b, strong')?.textContent ?? '').trim();
  }
  if (!room && tooltip) room = roomFromTooltip(tooltip);

  return { title, titleEl, holdEls, teacherEls, room };
}

/**
 * Lines the title may use in a brick of `heightEm` (Lectio's inline height).
 * The hold/status row (≈1.4em) and padding (≈0.9em) are reserved; the title
 * gets every whole line that is left, 1–5. Bricks without an inline height
 * (forside list) get 2.
 */
export function titleLinesForHeight(heightEm: number | null, short = false): number {
  if (heightEm === null || !Number.isFinite(heightEm) || heightEm <= 0) return 2;
  if (short) return Math.max(1, Math.min(2, Math.round((heightEm - 0.5) / 1.2)));
  const lines = Math.floor((heightEm - 0.9 - 1.4 - 0.2) / 1.25 + 0.15);
  return Math.max(1, Math.min(5, lines));
}

/**
 * Full-text label for a brick from Lectio's tooltip: its first block (title,
 * date/time, Hold, Lærer, Lokale), without the homework/notes that follow the
 * first blank line. Empty when there is no tooltip.
 */
export function brickAccessibleLabel(tooltip: string): string {
  const head = tooltip.replace(/\r\n?/g, '\n').split(/\n\s*\n/)[0] ?? '';
  return head
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(', ');
}

/** Below this height (in em) a titled brick only shows its title. */
export const SHORT_BRICK_EM = 3.6;

export interface BrickRenderOptions {
  /** Display name for a hold code (mapped subject name or the code itself). */
  holdName: (code: string) => string;
  timeline?: HTMLElement | null;
  icons?: HTMLElement | null;
  /** "Erstatter …" text for merged cancelled+replacement pairs. */
  replacesName?: string;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string) {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusBadges(doc: Document, brick: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const cls = brick.classList;
  if (cls.contains('s2cancelled')) out.push(el(doc, 'span', 'il-brick-cancelled-badge', 'Aflyst'));
  else if (cls.contains('s2changed')) out.push(el(doc, 'span', 'il-brick-changed-badge', 'Ændret'));
  if (cls.contains('s2optional')) out.push(el(doc, 'span', 'il-brick-optional-badge', 'Valgfri'));
  return out;
}

function holdCode(span: HTMLElement): string {
  return span.getAttribute('title') || span.textContent?.trim() || '';
}

/** Relabel hold spans with display names and join them with ", ". */
function holdGroup(doc: Document, holdEls: HTMLElement[], holdName: (code: string) => string, className: string) {
  const wrap = el(doc, 'span', className);
  holdEls.forEach((span, idx) => {
    const code = holdCode(span);
    const name = code ? holdName(code) : '';
    if (name && name !== span.textContent?.trim()) span.textContent = name;
    if (idx > 0) wrap.appendChild(doc.createTextNode(', '));
    wrap.appendChild(span);
  });
  return wrap;
}

function appendJoined(doc: Document, target: HTMLElement, nodes: Node[], sep: string) {
  nodes.forEach((node, idx) => {
    if (idx > 0) target.appendChild(doc.createTextNode(sep));
    target.appendChild(node);
  });
}

/**
 * Rebuild `inner` (the brick's `.s2skemabrikInnerContainer`) from `parts`.
 * Context-card spans are moved, not cloned, so hovercards and the later
 * teacher-name replacement keep working on them.
 *
 * Titled bricks (Lectio gave the activity a title): title first with every
 * line there is room for, then a fainter row with status, holds, teachers and
 * time. Untitled bricks keep the subject-first layout.
 */
export function renderEnhancedBrick(
  brick: HTMLElement,
  inner: HTMLElement,
  parts: BrickParts,
  opts: BrickRenderOptions,
): void {
  const doc = brick.ownerDocument;
  const { timeline = null, icons = null } = opts;
  inner.classList.add('il-enhanced');
  inner.textContent = '';

  const roomBadge = parts.room ? el(doc, 'span', 'il-brick-room', parts.room) : null;
  const badges = statusBadges(doc, brick);
  const hasIcons = !!icons && icons.children.length > 0;

  // Narrow and short bricks clip text visually; screen readers (and the
  // hover/focus tooltip) always get the full description.
  const label = brickAccessibleLabel(brick.getAttribute('data-tooltip') ?? '');
  if (label && !brick.hasAttribute('aria-label')) brick.setAttribute('aria-label', label);

  if (parts.title) {
    const heightEm = parseFloat(brick.style.height);
    const short = Number.isFinite(heightEm) && heightEm > 0 && heightEm < SHORT_BRICK_EM;
    brick.classList.add('il-titled');
    if (short) brick.classList.add('il-short');
    const lines = titleLinesForHeight(Number.isFinite(heightEm) ? heightEm : null, short);
    inner.style.setProperty('--il-title-lines', String(lines));
    // In a narrow column the room badge wraps under the title and takes a line.
    inner.style.setProperty('--il-title-lines-tight', String(parts.room ? Math.max(1, lines - 1) : lines));

    const header = el(doc, 'div', 'il-brick-header');
    header.appendChild(el(doc, 'span', 'il-brick-subject il-brick-title', parts.title));
    if (roomBadge) header.appendChild(roomBadge);
    inner.appendChild(header);

    if (opts.replacesName) inner.appendChild(el(doc, 'div', 'il-brick-replaces', `Erstatter ${opts.replacesName}`));

    const row = el(doc, 'div', 'il-brick-holds-row');
    for (const badge of badges) row.appendChild(badge);
    const text = el(doc, 'span', 'il-brick-holds');
    const pieces: Node[] = [];
    if (parts.holdEls.length > 0) pieces.push(holdGroup(doc, parts.holdEls, opts.holdName, 'il-brick-holds-names'));
    if (parts.teacherEls.length > 0) {
      const teachers = el(doc, 'span', 'il-brick-teachers');
      appendJoined(doc, teachers, parts.teacherEls, ', ');
      pieces.push(teachers);
    }
    if (timeline) {
      timeline.style.display = 'inline';
      pieces.push(timeline);
    }
    appendJoined(doc, text, pieces, ' · ');
    if (pieces.length > 0) row.appendChild(text);
    if (hasIcons) {
      icons!.className = 'il-brick-icons';
      row.appendChild(icons!);
    }
    if (row.childNodes.length > 0) inner.appendChild(row);
    return;
  }

  // ── Untitled: subject first ──
  const header = el(doc, 'div', 'il-brick-header');
  if (parts.holdEls.length > 0) header.appendChild(holdGroup(doc, parts.holdEls, opts.holdName, 'il-brick-subject'));
  if (roomBadge) header.appendChild(roomBadge);
  for (const badge of badges) header.appendChild(badge);
  inner.appendChild(header);

  if (opts.replacesName) inner.appendChild(el(doc, 'div', 'il-brick-replaces', `Erstatter ${opts.replacesName}`));

  if (parts.teacherEls.length > 0 || timeline) {
    const meta = el(doc, 'div', 'il-brick-meta');
    const pieces: Node[] = [];
    if (parts.teacherEls.length > 0) {
      const teachers = el(doc, 'span', 'il-brick-teachers');
      appendJoined(doc, teachers, parts.teacherEls, ', ');
      pieces.push(teachers);
    }
    if (timeline) {
      timeline.style.display = 'inline';
      pieces.push(timeline);
    }
    appendJoined(doc, meta, pieces, ' · ');
    inner.appendChild(meta);
  }

  if (hasIcons) {
    icons!.className = 'il-brick-icons';
    inner.appendChild(icons!);
  }
}
