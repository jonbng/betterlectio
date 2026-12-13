import { describe, expect, test } from 'bun:test';
import {
  actionStepNumber,
  applyPageVisit,
  completeStep,
  pauseTour,
  readTourState,
  resumeTour,
  skipStep,
  skipTour,
  startTour,
  writeTourState,
} from './onboarding-tour';

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

const url = (path: string) => new URL(`https://www.lectio.dk/lectio/94/${path}`);

describe('tour transitions', () => {
  test('the student does every step in order', () => {
    let state = startTour();
    expect(state).toMatchObject({ status: 'active', step: 'intro' });
    state = completeStep(state, 'intro');
    expect(state.step).toBe('schedule');
    state = completeStep(state, 'schedule');
    expect(state).toMatchObject({ step: 'homework', celebrate: 'schedule', completed: ['schedule'] });
    state = completeStep(state, 'homework');
    state = completeStep(state, 'settings');
    expect(state.step).toBe('finish');
    state = completeStep(state, 'finish');
    expect(state.status).toBe('done');
    expect(state.completed).toEqual(['schedule', 'homework', 'settings']);
  });

  test('doing a later step early does not jump ahead', () => {
    const state = completeStep(startTour(), 'intro');
    expect(completeStep(state, 'homework')).toBe(state);
  });

  test('skip a step, pause, resume and skip the whole tour', () => {
    let state = completeStep(startTour(), 'intro');
    state = skipStep(state);
    expect(state).toMatchObject({ step: 'homework', completed: [] });
    state = pauseTour(state);
    expect(state).toMatchObject({ status: 'paused', step: 'homework' });
    expect(completeStep(state, 'homework')).toBe(state); // paused tours ignore actions
    state = resumeTour(state);
    expect(state).toMatchObject({ status: 'active', step: 'homework' });
    expect(skipTour(state)).toMatchObject({ status: 'skipped', step: 'homework' });
  });

  test('resuming a finished or skipped tour starts over', () => {
    expect(resumeTour(skipTour(null))).toMatchObject({ status: 'active', step: 'intro', completed: [] });
    expect(resumeTour(null).step).toBe('intro');
  });

  test('step numbers count only the three action steps', () => {
    expect(actionStepNumber('intro')).toBe(0);
    expect(actionStepNumber('schedule')).toBe(1);
    expect(actionStepNumber('settings')).toBe(3);
  });
});

describe('page visits (resumable across page loads)', () => {
  const waitingForSchedule = completeStep(startTour(), 'intro');

  test('landing on the own schedule completes the schedule step', () => {
    expect(applyPageVisit(waitingForSchedule, url('SkemaNy.aspx'), '123').step).toBe('homework');
    expect(applyPageVisit(waitingForSchedule, url('SkemaNy.aspx?type=elev&elevid=123'), '123').step).toBe('homework');
  });

  test("someone else's or a class schedule does not count", () => {
    expect(applyPageVisit(waitingForSchedule, url('SkemaNy.aspx?type=elev&elevid=999'), '123')).toBe(waitingForSchedule);
    expect(applyPageVisit(waitingForSchedule, url('SkemaNy.aspx?type=stamklasse&klasseid=1'), '123')).toBe(waitingForSchedule);
    expect(applyPageVisit(waitingForSchedule, url('forside.aspx'), '123')).toBe(waitingForSchedule);
  });

  test('state survives a storage round trip', () => {
    const storage = memoryStorage();
    writeTourState(storage, waitingForSchedule);
    expect(readTourState(storage)).toEqual(waitingForSchedule);
  });
});
