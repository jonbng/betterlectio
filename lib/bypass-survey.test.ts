import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  SURVEY_COOLDOWN_MS,
  SURVEY_PENDING_TTL_MS,
  mountBypassSurvey,
  noteBypassForSurvey,
  readSurveyState,
  sanitizeSurveyText,
  takePendingSurvey,
  type SurveyAnswer,
} from './bypass-survey';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

const T0 = 1_800_000_000_000;

describe('bypass survey scheduling', () => {
  test('only schedule bypasses become pending', () => {
    const s = memoryStorage();
    expect(noteBypassForSurvey('/lectio/1/forside.aspx', T0, s)).toBe(false);
    expect(takePendingSurvey(T0 + 1000, s)).toBeNull();
    expect(noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0, s)).toBe(true);
    expect(takePendingSurvey(T0 + 1000, s)).toBe('skema');
  });

  test('shown at most once per 14 days', () => {
    const s = memoryStorage();
    noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0, s);
    expect(takePendingSurvey(T0 + 1, s)).toBe('skema');
    // Pending was consumed.
    expect(takePendingSurvey(T0 + 2, s)).toBeNull();
    // A second bypass inside the cooldown is ignored.
    expect(noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0 + SURVEY_COOLDOWN_MS - 1, s)).toBe(false);
    expect(takePendingSurvey(T0 + SURVEY_COOLDOWN_MS, s)).toBeNull();
    // After the cooldown it can show again.
    expect(noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0 + SURVEY_COOLDOWN_MS + 5, s)).toBe(true);
    expect(takePendingSurvey(T0 + SURVEY_COOLDOWN_MS + 6, s)).toBe('skema');
  });

  test('stale pending is dropped without starting the cooldown', () => {
    const s = memoryStorage();
    noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0, s);
    expect(takePendingSurvey(T0 + SURVEY_PENDING_TTL_MS + 1, s)).toBeNull();
    expect(readSurveyState(s)).toEqual({});
  });

  test('broken storage never throws', () => {
    const bad = { getItem: () => '{not json', setItem: () => { throw new Error('quota'); } };
    expect(takePendingSurvey(T0, bad)).toBeNull();
    expect(noteBypassForSurvey('/lectio/1/SkemaNy.aspx', T0, bad)).toBe(true);
  });
});

describe('sanitizeSurveyText', () => {
  test('scrubs emails, links and long numbers, caps length', () => {
    expect(sanitizeSurveyText('skriv til a.b@example.com eller 12 34 56 78')).toBe('skriv til [email] eller [tal]');
    expect(sanitizeSurveyText('se https://x.dk/a?elevid=1 her')).toBe('se [link] her');
    expect(sanitizeSurveyText('kl 8 i lokale 12')).toBe('kl 8 i lokale 12');
    expect(sanitizeSurveyText('x'.repeat(500))).toHaveLength(200);
  });
});

describe('mountBypassSurvey', () => {
  const labels = {
    title: 'Hvorfor?',
    subtitle: 'Anonymt',
    options: { missing_info: 'Mangler', hard_to_read: 'Svært', broken: 'Fejl', habit: 'Vane', other: 'Andet' },
    otherPlaceholder: 'Hvad?',
    send: 'Send',
    close: 'Luk',
    thanks: 'Tak',
  };

  test('one tap answers once and thanks the user', () => {
    const { document } = parseHTML('<html><body></body></html>');
    const answers: SurveyAnswer[] = [];
    mountBypassSurvey(document as unknown as Document, labels, (a) => answers.push(a));
    const root = document.getElementById('il-bypass-survey')!;
    const options = Array.from(root.querySelectorAll('button.ilbs-option'));
    expect(options.map((b) => b.getAttribute('data-reason'))).toEqual(['missing_info', 'hard_to_read', 'broken', 'habit', 'other']);
    (options[0] as HTMLElement).click();
    (options[1] as HTMLElement).click();
    expect(answers).toEqual([{ reason: 'missing_info' }]);
    expect(root.textContent).toContain('Tak');
  });

  test('closing sends nothing', () => {
    const { document } = parseHTML('<html><body></body></html>');
    const answers: SurveyAnswer[] = [];
    mountBypassSurvey(document as unknown as Document, labels, (a) => answers.push(a));
    (document.querySelector('.ilbs-close') as HTMLElement).click();
    expect(answers).toEqual([]);
    expect(document.getElementById('il-bypass-survey')).toBeNull();
  });
});
