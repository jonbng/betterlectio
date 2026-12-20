import { describe, expect, test } from 'bun:test';
import { countGreetingOpgaver, greetingOpgaveMode, greetingOpgaveSummary } from './forside-greeting-opgaver';

// Monday 14 Dec 2026, 10:15 local time
const NOW = new Date(2026, 11, 14, 10, 15);
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe('greetingOpgaveMode', () => {
  test('summary while Brug for dig is shown (also with no saved layout)', () => {
    expect(greetingOpgaveMode(null)).toBe('summary');
    expect(greetingOpgaveMode(undefined)).toBe('summary');
    expect(greetingOpgaveMode({ left: ['brugForDig', 'tonight'], right: ['opgaver'], hidden: ['tonight'] })).toBe('summary');
    expect(greetingOpgaveMode('garbage')).toBe('summary');
  });

  test('list when the student hid Brug for dig', () => {
    expect(greetingOpgaveMode({ left: ['tonight'], right: ['opgaver'], hidden: ['brugForDig'] })).toBe('list');
  });
});

describe('greetingOpgaveSummary', () => {
  test('plurals', () => {
    expect(greetingOpgaveSummary({ missing: 3, today: 0, tomorrow: 0 })).toBe('3 opgaver mangler');
    expect(greetingOpgaveSummary({ missing: 1, today: 0, tomorrow: 0 })).toBe('1 opgave mangler');
    expect(greetingOpgaveSummary({ missing: 0, today: 2, tomorrow: 0 })).toBe('2 opgaver skal afleveres i dag');
    expect(greetingOpgaveSummary({ missing: 0, today: 1, tomorrow: 0 })).toBe('1 opgave skal afleveres i dag');
    expect(greetingOpgaveSummary({ missing: 0, today: 0, tomorrow: 1 })).toBe('1 opgave skal afleveres i morgen');
    expect(greetingOpgaveSummary({ missing: 2, today: 1, tomorrow: 0 })).toBe('2 opgaver mangler · 1 opgave skal afleveres i dag');
    expect(greetingOpgaveSummary({ missing: 0, today: 0, tomorrow: 0 })).toBeNull();
  });

  test('English', () => {
    expect(greetingOpgaveSummary({ missing: 1, today: 2, tomorrow: 0 }, 'en')).toBe('1 assignment missing · 2 assignments due today');
  });

  test('counts missing, due today and due tomorrow; handed-in work is not counted', () => {
    const counts = countGreetingOpgaver([
      { deadline: at(10, 23, 59), isMissing: true },
      { deadline: at(14, 8, 0) }, // overdue a few hours
      { deadline: at(14, 16, 0) },
      { deadline: at(14, 18, 0), isSubmitted: true },
      { deadline: at(15, 8, 0) },
    ], NOW);
    expect(counts).toEqual({ missing: 2, today: 1, tomorrow: 1 });
    expect(greetingOpgaveSummary(counts)).toBe('2 opgaver mangler · 1 opgave skal afleveres i dag · 1 opgave skal afleveres i morgen');
  });
});
