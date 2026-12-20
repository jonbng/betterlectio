// The forside greeting's assignment rows, when "Brug for dig" already lists
// them. Pure helpers (no DOM, no storage): ForsideGreeting reads the layout
// setting and the urgent assignments, these decide what it shows.
//
// With the Brug for dig card on the page, listing the same deadlines in the
// greeting too is noise: the greeting says how many there are in one line
// and links to the card. With the card hidden, the greeting keeps its list.

import { BRUG_FOR_DIG_CARD, sanitizeForsideLayout } from '@/lib/forside-layout';

export type GreetingOpgaveMode = 'summary' | 'list';

/**
 * `summary` when the Brug for dig card is shown on the forside (the default,
 * also with no saved layout), `list` when the student hid it. `cardLayout`
 * is the raw `forside.cardLayout` setting that ForsideDashboard uses.
 */
export function greetingOpgaveMode(cardLayout: unknown): GreetingOpgaveMode {
  const layout = sanitizeForsideLayout(cardLayout);
  return layout?.hidden.includes(BRUG_FOR_DIG_CARD) ? 'list' : 'summary';
}

export interface GreetingOpgave {
  deadline: Date;
  /** Past due and never submitted (OpgaverElev "Mangler"). */
  isMissing?: boolean;
  /** Lectio says it is handed in. */
  isSubmitted?: boolean;
}

export interface GreetingOpgaveCounts {
  /** Overdue / missing, not handed in. */
  missing: number;
  /** Due later today. */
  today: number;
  /** Due within the greeting's 24 h window, but after today. */
  tomorrow: number;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Handed-in assignments need nothing, so they are not counted. */
export function countGreetingOpgaver(opgaver: readonly GreetingOpgave[], now: Date): GreetingOpgaveCounts {
  const counts: GreetingOpgaveCounts = { missing: 0, today: 0, tomorrow: 0 };
  for (const opgave of opgaver) {
    if (opgave.isSubmitted) continue;
    if (opgave.isMissing || opgave.deadline.getTime() < now.getTime()) counts.missing++;
    else if (sameDay(opgave.deadline, now)) counts.today++;
    else counts.tomorrow++;
  }
  return counts;
}

export type GreetingLocale = 'da' | 'en';

const PHRASES: Record<GreetingLocale, {
  noun: (n: number) => string;
  missing: string;
  today: string;
  tomorrow: string;
}> = {
  da: {
    noun: (n) => (n === 1 ? 'opgave' : 'opgaver'),
    missing: 'mangler',
    today: 'skal afleveres i dag',
    tomorrow: 'skal afleveres i morgen',
  },
  en: {
    noun: (n) => (n === 1 ? 'assignment' : 'assignments'),
    missing: 'missing',
    today: 'due today',
    tomorrow: 'due tomorrow',
  },
};

/**
 * The one-line summary, e.g. "3 opgaver mangler", "1 opgave mangler",
 * "2 opgaver skal afleveres i dag", or several parts joined with " · ".
 * Null when nothing needs the student.
 */
export function greetingOpgaveSummary(counts: GreetingOpgaveCounts, locale: GreetingLocale = 'da'): string | null {
  const p = PHRASES[locale] ?? PHRASES.da;
  const parts: string[] = [];
  if (counts.missing > 0) parts.push(`${counts.missing} ${p.noun(counts.missing)} ${p.missing}`);
  if (counts.today > 0) parts.push(`${counts.today} ${p.noun(counts.today)} ${p.today}`);
  if (counts.tomorrow > 0) parts.push(`${counts.tomorrow} ${p.noun(counts.tomorrow)} ${p.tomorrow}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}
