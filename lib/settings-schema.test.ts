import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { z } from 'zod';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from './i18n/locales';
import { FeatureSettingsSchema } from './settings-storage';
import { sanitizeForsideLayout } from './forside-layout';
import { sanitizeHiddenHolds } from './hidden-holds-model';
import { sanitizeBeskederSettings } from './message-templates-schema';
import { boolean as miniBoolean, lenient, object as miniObject } from './settings-schema';

// Verbatim copy of the zod schema lib/settings-storage.ts used before the
// dependency-free replica (lib/settings-schema.ts). The replica must produce
// identical results and identical failures for every input.
const SETTINGS_VERSION = 1;
// Define nested schemas separately so we can use them for defaults
const VisualSettingsSchema = z.object({
  darkMode: z.boolean().default(false),
});

const InterfaceSettingsSchema = z.object({
  language: z
    .enum(SUPPORTED_LOCALES as unknown as [string, ...string[]])
    .default(DEFAULT_LOCALE),
  navigationLayout: z.enum(['sidebar', 'horizontal']).default('sidebar'),
});

const ScheduleSettingsSchema = z.object({
  todayHighlight: z.boolean().default(true),
  currentTimeIndicator: z.boolean().default(true),
  currentTimeLabel: z.boolean().default(false),
  countdownBar: z.boolean().default(true),
  subjectColors: z.boolean().default(false),
  endOfModuleEffect: z.boolean().default(true),
  countdownPercent: z.boolean().default(false),
  opgaveDeadlines: z.boolean().default(false),
  absence: z.boolean().default(true),
  dayNotes: z.enum(['full', 'compact', 'hidden']).default('full'),
  freePeriods: z.boolean().default(true),
  nextDayLine: z.boolean().default(true),
  workload: z.boolean().default(true),
  // lenient() == a transform that never fails.
  hiddenHolds: z.unknown().transform((v) => sanitizeHiddenHolds(v)).default([]),
});

const BehaviorSettingsSchema = z.object({
  messagesAutoRedirect: z.boolean().default(true),
  continueToLastSchool: z.boolean().default(true),
  disableSignature: z.boolean().default(false),
  analyticsOptOut: z.boolean().default(false),
  activityViewMode: z.enum(['modal', 'sheet']).default('modal'),
  opgaveViewMode: z.enum(['modal', 'sheet']).default('sheet'),
  /** Beta: swap allowlisted read-only pages in place instead of reloading. */
  instantNavigation: z.boolean().default(false),
  offlineCopy: z.boolean().default(true),
  keyboardShortcuts: z.boolean().default(true),
  showFeedbackButton: z.boolean().default(true),
});

const ForsideSettingsSchema = z.object({
  showAktuelInfo: z.boolean().default(true),
  // lenient() == a transform that never fails.
  cardLayout: z.unknown().transform((v) => sanitizeForsideLayout(v)).default(null),
});

const AssignmentSettingsSchema = z.object({
  hiddenSubjectKeys: z.array(z.string()).default([]),
});

// Note: pictureCaching is always enabled to avoid Lectio rate limiting
const DataSettingsSchema = z.object({
  starredPeople: z.boolean().default(false),
  recentSearches: z.boolean().default(false),
});

const SidebarSettingsSchema = z.object({
  showForside: z.boolean().default(true),
  showSkema: z.boolean().default(true),
  showElever: z.boolean().default(true),
  showOpgaver: z.boolean().default(true),
  showLektier: z.boolean().default(true),
  showBeskeder: z.boolean().default(true),
  showKarakterer: z.boolean().default(true),
  showFravaer: z.boolean().default(true),
  showStudieplan: z.boolean().default(true),
  showDokumenter: z.boolean().default(true),
  showModulregnskaber: z.boolean().default(true),
  showLokaler: z.boolean().default(true),
  showSpoergeskema: z.boolean().default(true),
  showUVBeskrivelser: z.boolean().default(true),
  showFindSkema: z.boolean().default(true),
  showAendringer: z.boolean().default(true),
});

// Default values for each category - needed because Zod doesn't recursively apply defaults

const DEFAULT_VISUAL = VisualSettingsSchema.parse({});
const DEFAULT_INTERFACE = InterfaceSettingsSchema.parse({});
const DEFAULT_SCHEDULE = ScheduleSettingsSchema.parse({});
const DEFAULT_BEHAVIOR = BehaviorSettingsSchema.parse({});
const DEFAULT_FORSIDE = ForsideSettingsSchema.parse({});
const DEFAULT_ASSIGNMENTS = AssignmentSettingsSchema.parse({});
const DEFAULT_DATA = DataSettingsSchema.parse({});
const DEFAULT_SIDEBAR = SidebarSettingsSchema.parse({});

/**
 * Feature settings schema with Zod validation.
 * All settings default to true (enabled) for backward compatibility.
 */
const ZodFeatureSettingsSchema = z.object({
  version: z.number().default(SETTINGS_VERSION),
  visual: VisualSettingsSchema.default(DEFAULT_VISUAL),
  interface: InterfaceSettingsSchema.default(DEFAULT_INTERFACE),
  schedule: ScheduleSettingsSchema.default(DEFAULT_SCHEDULE),
  behavior: BehaviorSettingsSchema.default(DEFAULT_BEHAVIOR),
  forside: ForsideSettingsSchema.default(DEFAULT_FORSIDE),
  assignments: AssignmentSettingsSchema.default(DEFAULT_ASSIGNMENTS),
  data: DataSettingsSchema.default(DEFAULT_DATA),
  sidebar: SidebarSettingsSchema.default(DEFAULT_SIDEBAR),
  // lenient() == a transform that never fails (null when absent).
  beskeder: z.unknown().transform((v) => sanitizeBeskederSettings(v)).default(null),
});

function outcome(schema: { safeParse(input: unknown): { success: boolean; data?: unknown; error?: unknown } }, input: unknown) {
  const result = schema.safeParse(input);
  if (result.success) return { success: true, data: result.data };
  const error = result.error as Error;
  return { success: false, name: error.name, message: error.message, isError: error instanceof Error };
}

function assertSame(input: unknown) {
  const expected = outcome(ZodFeatureSettingsSchema, input);
  const actual = outcome(FeatureSettingsSchema, input);
  assert.deepEqual(actual, expected, `input: ${String(JSON.stringify(input))}`);
}

// Deterministic PRNG so failures are reproducible.
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Custom { a = 1; }

const LEAVES: unknown[] = [
  undefined, null, true, false, 0, 1, -3.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
  '', 'x', 'da', 'en', 'fr', 'sidebar', 'horizontal', 'modal', 'sheet', 'subject:ma', 'full', 'compact', 'hidden',
  [], ['a'], ['a', 1, null], {}, new Date(0), new Custom(), Object.create(null),
];

const SHAPE: Record<string, string[]> = {
  visual: ['darkMode'],
  interface: ['language', 'navigationLayout'],
  schedule: ['todayHighlight', 'currentTimeIndicator', 'currentTimeLabel', 'countdownBar', 'subjectColors', 'endOfModuleEffect', 'countdownPercent', 'opgaveDeadlines', 'absence', 'dayNotes', 'freePeriods', 'nextDayLine', 'workload', 'hiddenHolds'],
  behavior: ['messagesAutoRedirect', 'continueToLastSchool', 'disableSignature', 'analyticsOptOut', 'activityViewMode', 'opgaveViewMode', 'instantNavigation', 'offlineCopy', 'keyboardShortcuts', 'showFeedbackButton'],
  forside: ['showAktuelInfo', 'cardLayout'],
  assignments: ['hiddenSubjectKeys'],
  data: ['starredPeople', 'recentSearches'],
  sidebar: ['showForside', 'showSkema', 'showElever', 'showLektier', 'showFravaer'],
};

function randomInput(rand: () => number): unknown {
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  if (rand() < 0.08) return pick(LEAVES);
  const out: Record<string, unknown> = {};
  if (rand() < 0.5) out.version = rand() < 0.7 ? 1 : pick(LEAVES);
  if (rand() < 0.2) out.extra = pick(LEAVES);
  for (const [category, keys] of Object.entries(SHAPE)) {
    const r = rand();
    if (r < 0.3) continue;
    if (r < 0.4) { out[category] = pick(LEAVES); continue; }
    const cat: Record<string, unknown> = {};
    for (const key of keys) {
      const k = rand();
      if (k < 0.35) continue;
      if (k < 0.7) {
        // Mostly valid values.
        if (key === 'language') cat[key] = pick(['da', 'en']);
        else if (key === 'navigationLayout') cat[key] = pick(['sidebar', 'horizontal']);
        else if (key.endsWith('ViewMode')) cat[key] = pick(['modal', 'sheet']);
        else if (key === 'hiddenHolds') cat[key] = pick([[], [{ school: '94', id: 'HE1', code: '1x Ma' }], [{ school: 'x' }], 'junk']);
        else if (key === 'hiddenSubjectKeys') cat[key] = pick([[], ['subject:fy'], ['a', 'b']]);
        else cat[key] = rand() < 0.5;
      } else {
        cat[key] = pick(LEAVES);
      }
    }
    if (rand() < 0.2) cat.unknownKey = pick(LEAVES);
    out[category] = cat;
  }
  return out;
}

describe('settings schema replica matches zod', () => {
  test('hand-picked inputs', () => {
    const inputs: unknown[] = [
      {}, { version: 1 }, null, [], 'x', 5, undefined, new Date(0),
      { visual: 'x' }, { sidebar: null }, { version: Number.NaN }, { version: Number.POSITIVE_INFINITY },
      { visual: { darkMode: 'yes' }, interface: { language: 'fr', navigationLayout: 3 }, assignments: { hiddenSubjectKeys: [1, 'a', null] }, version: Number.POSITIVE_INFINITY, extra: 1 },
      { assignments: { hiddenSubjectKeys: 'a' } },
      { visual: undefined, interface: { language: undefined } },
      { interface: { language: 'en', navigationLayout: 'horizontal' }, behavior: { activityViewMode: 'sheet', opgaveViewMode: 'modal' } },
      { visual: new Custom() }, { visual: Object.create(null) },
    ];
    for (const input of inputs) assertSame(input);
  });

  test('5000 random inputs', () => {
    const rand = mulberry32(1337);
    for (let i = 0; i < 5000; i++) assertSame(randomInput(rand));
  });

  test('defaults are shallow clones exactly like zod', () => {
    const a = FeatureSettingsSchema.parse({});
    const b = FeatureSettingsSchema.parse({});
    const za = ZodFeatureSettingsSchema.parse({});
    const zb = ZodFeatureSettingsSchema.parse({});
    assert.equal(a.visual === b.visual, za.visual === zb.visual);
    assert.equal(
      a.assignments.hiddenSubjectKeys === b.assignments.hiddenSubjectKeys,
      za.assignments.hiddenSubjectKeys === zb.assignments.hiddenSubjectKeys,
    );
    const c = FeatureSettingsSchema.parse({ assignments: {} });
    const zc = ZodFeatureSettingsSchema.parse({ assignments: {} });
    assert.equal(c.assignments.hiddenSubjectKeys === a.assignments.hiddenSubjectKeys, zc.assignments.hiddenSubjectKeys === za.assignments.hiddenSubjectKeys);
  });

  test('a failed parse throws an Error named ZodError', () => {
    assert.throws(() => FeatureSettingsSchema.parse(null), (err: Error) => err instanceof Error && err.name === 'ZodError');
  });
});


describe('lenient', () => {
  test('coerces anything and never fails the parse', () => {
    const schema = miniObject({ flag: miniBoolean().default(true), layout: lenient((v) => (Array.isArray(v) ? v.length : null)) });
    assert.deepEqual(schema.parse({}), { flag: true, layout: null });
    assert.deepEqual(schema.parse({ layout: [1, 2] }), { flag: true, layout: 2 });
    assert.equal(schema.safeParse({ layout: 'junk' }).success, true);
  });
});
