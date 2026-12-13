/**
 * First-run "try it" tour (components/OnboardingTour.tsx): the student does
 * three things for real (open the schedule, tick a homework, open settings).
 * Lectio is a multi-page app, so the tour state lives in localStorage and the
 * tour resumes on the next page load. Pure transitions, unit-tested in
 * lib/onboarding-tour.test.ts.
 */

export const TOUR_STORAGE_KEY = 'bl-tour-v1';
export const TOUR_START_EVENT = 'betterlectio:tour-start';
export const TOUR_STATE_EVENT = 'betterlectio:tour-state';
/** Fired by useSyncedHomeworkDone whenever the student ticks/unticks homework. */
export const HOMEWORK_TOGGLED_EVENT = 'betterlectio:homework-toggled';

export const TOUR_STEPS = ['intro', 'schedule', 'homework', 'settings', 'finish'] as const;
export type TourStepId = (typeof TOUR_STEPS)[number];
/** Steps the student actually does (counted as "Trin x af 3"). */
export const TOUR_ACTION_STEPS: TourStepId[] = ['schedule', 'homework', 'settings'];

export type TourStatus = 'active' | 'paused' | 'done' | 'skipped';

export interface TourState {
  status: TourStatus;
  step: TourStepId;
  /** Steps the student did themselves (not skipped). */
  completed: TourStepId[];
  /** Set right after the student did a step, so the next card can say "Sådan!". */
  celebrate?: TourStepId | null;
  updatedAt: string;
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

function isStep(value: unknown): value is TourStepId {
  return typeof value === 'string' && (TOUR_STEPS as readonly string[]).includes(value);
}

export function readTourState(storage: KeyValueStorage | null): TourState | null {
  try {
    const raw = storage?.getItem(TOUR_STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<TourState>;
    if (!value || !['active', 'paused', 'done', 'skipped'].includes(value.status as string) || !isStep(value.step)) return null;
    return {
      status: value.status as TourStatus,
      step: value.step,
      completed: Array.isArray(value.completed) ? value.completed.filter(isStep) : [],
      celebrate: isStep(value.celebrate) ? value.celebrate : null,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    };
  } catch {
    return null;
  }
}

export function writeTourState(storage: KeyValueStorage | null, state: TourState): void {
  try {
    storage?.setItem(TOUR_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: the tour just won't resume on the next page.
  }
  try {
    window.dispatchEvent(new CustomEvent(TOUR_STATE_EVENT, { detail: state }));
  } catch {
    // no window (tests)
  }
}

function stamp(state: Omit<TourState, 'updatedAt'>, now: Date): TourState {
  return { ...state, updatedAt: now.toISOString() };
}

export function startTour(now: Date = new Date()): TourState {
  return stamp({ status: 'active', step: 'intro', completed: [], celebrate: null }, now);
}

function nextStepAfter(step: TourStepId): TourStepId {
  const index = TOUR_STEPS.indexOf(step);
  return TOUR_STEPS[Math.min(index + 1, TOUR_STEPS.length - 1)];
}

/**
 * The student did `step` themselves. Ignored when it is not the current step
 * (e.g. ticking homework while the tour still waits for the schedule), so
 * the tour never jumps ahead out of order.
 */
export function completeStep(state: TourState, step: TourStepId, now: Date = new Date()): TourState {
  if (state.status !== 'active' || state.step !== step) return state;
  if (step === 'finish') return finishTour(state, now);
  const completed = step === 'intro' || state.completed.includes(step) ? state.completed : [...state.completed, step];
  return stamp({ status: 'active', step: nextStepAfter(step), completed, celebrate: step === 'intro' ? null : step }, now);
}

/** Move on without doing the current step. */
export function skipStep(state: TourState, now: Date = new Date()): TourState {
  if (state.status !== 'active') return state;
  if (state.step === 'finish') return finishTour(state, now);
  return stamp({ ...state, step: nextStepAfter(state.step), celebrate: null }, now);
}

export function finishTour(state: TourState, now: Date = new Date()): TourState {
  return stamp({ ...state, status: 'done', step: 'finish', celebrate: null }, now);
}

/** "Afslut rundvisning": stop for good (can still be restarted from settings). */
export function skipTour(state: TourState | null, now: Date = new Date()): TourState {
  return stamp({ status: 'skipped', step: state?.step ?? 'intro', completed: state?.completed ?? [], celebrate: null }, now);
}

/** "Senere" / Esc: keep the step so it can be resumed from settings. */
export function pauseTour(state: TourState, now: Date = new Date()): TourState {
  if (state.status !== 'active') return state;
  return stamp({ ...state, status: 'paused', celebrate: null }, now);
}

export function resumeTour(state: TourState | null, now: Date = new Date()): TourState {
  if (!state || state.status === 'done' || state.status === 'skipped') return startTour(now);
  return stamp({ ...state, status: 'active', celebrate: null }, now);
}

/** Position among the action steps, 1-based, for "Trin 2 af 3". 0 for intro/finish. */
export function actionStepNumber(step: TourStepId): number {
  return TOUR_ACTION_STEPS.indexOf(step) + 1;
}

export function isSchedulePath(pathname: string): boolean {
  return /\/(skemany|skema1dag)\.aspx$/i.test(pathname);
}

export function isHomeworkPath(pathname: string): boolean {
  return /\/material_lektieoversigt\.aspx$/i.test(pathname);
}

/** Only the own schedule counts (opening a classmate's schedule from search also lands on SkemaNy). */
export function isOwnScheduleUrl(url: URL): boolean {
  if (!isSchedulePath(url.pathname)) return false;
  const type = url.searchParams.get('type');
  return !type || type.toLowerCase() === 'elev';
}

/**
 * Apply what the current page proves: arriving on the schedule completes the
 * schedule step. Returns the same object when nothing changed.
 */
export function applyPageVisit(state: TourState, url: URL, ownStudentId: string | null, now: Date = new Date()): TourState {
  if (state.status !== 'active' || state.step !== 'schedule') return state;
  if (!isOwnScheduleUrl(url)) return state;
  const elevid = url.searchParams.get('elevid');
  if (elevid && ownStudentId && elevid !== ownStudentId) return state;
  return completeStep(state, 'schedule', now);
}
