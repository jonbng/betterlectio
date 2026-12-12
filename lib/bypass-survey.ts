// "Hvorfor skiftede du til Lectio?" — a one-tap prompt shown on the native
// schedule right after a student pressed the bypass button there.
//
// ~20 % of weekly users bypass the schedule redesign and the bypass event says
// nothing about why. This asks once, on the page they fled to, and sends one
// anonymous PostHog event (`schedule_bypass_reason`, see
// `captureAnonymousEvent`): the chosen reason and, for "Andet", a short
// free-text with obvious identifiers scrubbed. No student id, school or name.
//
// Rules: only after a bypass armed on SkemaNy, only on the next load within
// 10 minutes, at most once per 14 days (shown counts, answered or not), never
// when analytics are off. Rendered as plain DOM with scoped inline CSS: in
// bypass mode BetterLectio's stylesheet is not applied and Lectio's own CSS is
// live.

const STATE_KEY = 'bl-bypass-survey-v1';
export const SURVEY_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const SURVEY_PENDING_TTL_MS = 10 * 60 * 1000;
const FREE_TEXT_MAX = 200;

export type BypassReason = 'missing_info' | 'hard_to_read' | 'broken' | 'habit' | 'other';
export const BYPASS_REASONS: readonly BypassReason[] = ['missing_info', 'hard_to_read', 'broken', 'habit', 'other'];

export interface SurveyState {
  pendingAt?: number;
  pendingPage?: string;
  lastShownAt?: number;
}

export interface SurveyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): SurveyStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readSurveyState(storage: SurveyStorage | null = defaultStorage()): SurveyState {
  try {
    const raw = storage?.getItem(STATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SurveyState | null;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: SurveyState = {};
    if (typeof parsed.pendingAt === 'number') out.pendingAt = parsed.pendingAt;
    if (typeof parsed.pendingPage === 'string') out.pendingPage = parsed.pendingPage;
    if (typeof parsed.lastShownAt === 'number') out.lastShownAt = parsed.lastShownAt;
    return out;
  } catch {
    return {};
  }
}

function writeSurveyState(state: SurveyState, storage: SurveyStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Non-critical
  }
}

/** Page slug the survey cares about ("skemany.aspx"), or null. */
export function surveyPageFor(pathname: string): string | null {
  const slug = pathname.split('/').pop()?.split('?')[0]?.toLowerCase() ?? '';
  return slug === 'skemany.aspx' ? 'skema' : null;
}

/**
 * Called when the bypass is armed. Marks the survey pending if the bypass
 * happened on the schedule and the cooldown has passed.
 */
export function noteBypassForSurvey(
  pathname: string,
  now = Date.now(),
  storage: SurveyStorage | null = defaultStorage(),
): boolean {
  const page = surveyPageFor(pathname);
  if (!page) return false;
  const state = readSurveyState(storage);
  if (state.lastShownAt !== undefined && now - state.lastShownAt < SURVEY_COOLDOWN_MS) return false;
  writeSurveyState({ ...state, pendingAt: now, pendingPage: page }, storage);
  return true;
}

/**
 * Consume a pending survey: returns the page it belongs to and starts the
 * cooldown, or null when nothing should be shown. Expired pendings are
 * cleared.
 */
export function takePendingSurvey(
  now = Date.now(),
  storage: SurveyStorage | null = defaultStorage(),
): string | null {
  const state = readSurveyState(storage);
  if (state.pendingAt === undefined || !state.pendingPage) return null;
  const fresh = now - state.pendingAt >= 0 && now - state.pendingAt <= SURVEY_PENDING_TTL_MS;
  const cooled = state.lastShownAt === undefined || now - state.lastShownAt >= SURVEY_COOLDOWN_MS;
  const next: SurveyState = { lastShownAt: state.lastShownAt };
  if (fresh && cooled) next.lastShownAt = now;
  writeSurveyState(next, storage);
  return fresh && cooled ? state.pendingPage : null;
}

/** Scrub obvious identifiers from the free text and cap its length. */
export function sanitizeSurveyText(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/\d[\d\s-]{4,}\d/g, '[tal]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FREE_TEXT_MAX);
}

export interface SurveyLabels {
  title: string;
  subtitle: string;
  options: Record<BypassReason, string>;
  otherPlaceholder: string;
  send: string;
  close: string;
  thanks: string;
}

export interface SurveyAnswer {
  reason: BypassReason;
  freeText?: string;
}

const ROOT_ID = 'il-bypass-survey';

const CSS = `
#${ROOT_ID}, #${ROOT_ID} * { box-sizing: border-box; font-family: Geist, Inter, system-ui, sans-serif; letter-spacing: normal; text-transform: none; }
#${ROOT_ID} { position: fixed; right: 16px; bottom: 72px; z-index: 2147483647; width: min(320px, calc(100vw - 32px)); padding: 14px; border-radius: 14px; background: oklch(0.99 0.003 265); color: oklch(0.2 0.02 265); border: 1px solid oklch(0.9 0.01 265); box-shadow: 0 12px 32px oklch(0 0 0 / 0.18); font-size: 13px; line-height: 1.4; text-align: left; }
#${ROOT_ID} .ilbs-head { display: flex; align-items: flex-start; gap: 8px; margin: 0 0 10px; }
#${ROOT_ID} .ilbs-title { flex: 1; margin: 0; font-size: 14px; font-weight: 600; color: inherit; }
#${ROOT_ID} .ilbs-sub { margin: 2px 0 0; font-size: 12px; color: oklch(0.5 0.02 265); font-weight: 400; }
#${ROOT_ID} button { all: unset; box-sizing: border-box; cursor: pointer; font: inherit; }
#${ROOT_ID} button:focus-visible, #${ROOT_ID} input:focus-visible { outline: 2px solid oklch(0.54 0.2 265); outline-offset: 2px; }
#${ROOT_ID} .ilbs-close { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; color: oklch(0.5 0.02 265); font-size: 16px; line-height: 1; }
#${ROOT_ID} .ilbs-close:hover { background: oklch(0.94 0.01 265); }
#${ROOT_ID} .ilbs-options { display: flex; flex-direction: column; gap: 6px; }
#${ROOT_ID} .ilbs-option { display: block; width: 100%; padding: 8px 10px; border-radius: 9px; background: oklch(0.96 0.012 265); color: oklch(0.25 0.03 265); font-weight: 500; }
#${ROOT_ID} .ilbs-option:hover { background: oklch(0.92 0.03 265); }
#${ROOT_ID} .ilbs-other { display: flex; gap: 6px; margin-top: 6px; }
#${ROOT_ID} .ilbs-other input { all: unset; box-sizing: border-box; flex: 1; min-width: 0; padding: 7px 9px; border-radius: 8px; border: 1px solid oklch(0.88 0.01 265); background: oklch(1 0 0); color: oklch(0.2 0.02 265); font: inherit; }
#${ROOT_ID} .ilbs-send { padding: 7px 12px; border-radius: 8px; background: oklch(0.54 0.2 265); color: oklch(0.99 0 0); font-weight: 600; }
#${ROOT_ID} .ilbs-thanks { margin: 0; font-weight: 500; }
`;

/**
 * Mount the prompt. `onAnswer` runs once with the choice; closing without an
 * answer sends nothing. Returns a cleanup function.
 */
export function mountBypassSurvey(
  doc: Document,
  labels: SurveyLabels,
  onAnswer: (answer: SurveyAnswer) => void,
): () => void {
  doc.getElementById(ROOT_ID)?.remove();
  const root = doc.createElement('div');
  root.id = ROOT_ID;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-labelledby', `${ROOT_ID}-title`);

  const style = doc.createElement('style');
  style.textContent = CSS;
  root.appendChild(style);

  const head = doc.createElement('div');
  head.className = 'ilbs-head';
  const headText = doc.createElement('div');
  headText.style.flex = '1';
  const title = doc.createElement('p');
  title.className = 'ilbs-title';
  title.id = `${ROOT_ID}-title`;
  title.textContent = labels.title;
  const sub = doc.createElement('p');
  sub.className = 'ilbs-sub';
  sub.textContent = labels.subtitle;
  headText.append(title, sub);
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'ilbs-close';
  close.setAttribute('aria-label', labels.close);
  close.textContent = '×';
  head.append(headText, close);
  root.appendChild(head);

  const body = doc.createElement('div');
  body.className = 'ilbs-options';
  root.appendChild(body);

  let done = false;
  const cleanup = () => root.remove();
  const finish = (answer: SurveyAnswer) => {
    if (done) return;
    done = true;
    try {
      onAnswer(answer);
    } catch {
      // Analytics must never break the native page
    }
    body.textContent = '';
    const thanks = doc.createElement('p');
    thanks.className = 'ilbs-thanks';
    thanks.textContent = labels.thanks;
    body.appendChild(thanks);
    sub.remove();
    setTimeout(cleanup, 1800);
  };

  for (const reason of BYPASS_REASONS) {
    if (reason === 'other') continue;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ilbs-option';
    button.dataset.reason = reason;
    button.textContent = labels.options[reason];
    button.addEventListener('click', () => finish({ reason }));
    body.appendChild(button);
  }

  const other = doc.createElement('button');
  other.type = 'button';
  other.className = 'ilbs-option';
  other.dataset.reason = 'other';
  other.textContent = labels.options.other;
  body.appendChild(other);
  other.addEventListener('click', () => {
    const row = doc.createElement('form');
    row.className = 'ilbs-other';
    const input = doc.createElement('input');
    input.type = 'text';
    input.maxLength = FREE_TEXT_MAX;
    input.placeholder = labels.otherPlaceholder;
    input.setAttribute('aria-label', labels.otherPlaceholder);
    input.autocomplete = 'off';
    const send = doc.createElement('button');
    send.type = 'submit';
    send.className = 'ilbs-send';
    send.textContent = labels.send;
    row.append(input, send);
    row.addEventListener('submit', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const text = sanitizeSurveyText(input.value);
      finish(text ? { reason: 'other', freeText: text } : { reason: 'other' });
    });
    // Lectio binds global key handlers; keep typing inside the field.
    input.addEventListener('keydown', (event) => event.stopPropagation());
    other.replaceWith(row);
    input.focus();
  });

  close.addEventListener('click', () => {
    done = true;
    cleanup();
  });
  root.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') {
      done = true;
      cleanup();
    }
  });

  (doc.body ?? doc.documentElement).appendChild(root);
  return cleanup;
}
