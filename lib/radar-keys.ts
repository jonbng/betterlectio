// Every key the remote kill switch (lib/remote-config.ts) can target in this
// extension, with the first version that honours it. Admin vendors the
// generated `lib/radar-keys.json` for its key picker, so an operator can see
// which installs ignore a rule.
//
// Keep this list complete: `radar-keys.test.ts` scans entrypoints/content.tsx
// for isRemoteNative(/isRemoteFeatureOff(/getRemoteOverride(/safeInject(/
// safeStep( literals and fails on any key missing here. After editing, run
// `bun run tools/write-radar-keys.ts` (the test also fails when the JSON is stale).
//
// Dependency-free (no DOM, no browser APIs): the JSON writer imports it.

import { REMOTE_CAPABILITIES } from './remote-config';

export type RadarKeyKind =
  /** `layout`: the whole redesign, shell included. */
  | 'layout'
  /** `*`: every redesigned page and enhancement step (never layout, contract or exact-only keys). */
  | 'wildcard'
  /** A redesigned page injected through safeInject. */
  | 'page'
  /** A feature checked with isRemoteNative / isRemoteFeatureOff. */
  | 'feature'
  /** An enhancement step run through safeStep (its name is a key). */
  | 'step'
  /** `contract:<page>`: mode lenient ignores that page's failed health contract. */
  | 'contract';

export type RadarKeyMode = 'native' | 'enabled' | 'lenient';

export interface RadarKey {
  key: string;
  kind: RadarKeyKind;
  /** First extension version that honours this key. */
  sinceVersion: string;
  /** Modes that mean something for this key. */
  modes: readonly RadarKeyMode[];
  /** True when the `*` wildcard does not cover the key (an exact rule is needed). */
  exactOnly?: boolean;
  /** Short operator-facing description. */
  description: string;
}

/** First version with any kill switch (≤ 0.0.49 has none). */
const V50 = '0.0.50';
/** Protocol v2: lenient, rules2, platform, expiresAt, rule ids. */
const V51 = '0.0.51';

const KILL: readonly RadarKeyMode[] = ['native', 'enabled'];
const LENIENT: readonly RadarKeyMode[] = ['lenient', 'enabled'];

/** Pages with a parser health contract (keys `contract:<page>`). */
export const CONTRACT_PAGES = [
  'forside',
  'members',
  'beskeder',
  'beskeder-thread',
  'lektier',
  'opgaver',
  'fravaer',
  'karakterer',
  'dokumenter',
  'profil',
] as const;

export const RADAR_KEYS: readonly RadarKey[] = [
  { key: 'layout', kind: 'layout', sinceVersion: V50, modes: KILL, exactOnly: true, description: 'Whole redesign off (like bypass), shell included' },
  { key: '*', kind: 'wildcard', sinceVersion: V50, modes: KILL, description: 'Every redesigned page and enhancement step; shell stays' },

  // Pages (safeInject)
  { key: 'forside', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Forside dashboard' },
  { key: 'findskema', kind: 'page', sinceVersion: V50, modes: KILL, description: 'FindSkema search page' },
  { key: 'modulregnskaber', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Modulregnskaber page' },
  { key: 'lokaler', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Lokaler page' },
  { key: 'members', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Hold/klasse members page' },
  { key: 'lektier', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Lektier page' },
  { key: 'opgaver', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Opgaver page' },
  { key: 'elevaflevering', kind: 'page', sinceVersion: V51, modes: KILL, description: 'Assignment page on direct ElevAflevering links (GET loads only)' },
  { key: 'beskeder', kind: 'page', sinceVersion: V50, modes: KILL, description: 'All Beskeder pages (list, thread, compose)' },
  { key: 'beskeder-thread', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Beskeder thread view only' },
  { key: 'beskeder-compose', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Beskeder compose only' },
  { key: 'fravaer', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Fravær (both tabs)' },
  { key: 'karakterer', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Karakterer page' },
  { key: 'dokumenter', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Dokumenter page' },
  { key: 'profil', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Own profile editor' },
  { key: 'viewing-header', kind: 'page', sinceVersion: V50, modes: KILL, description: 'Header when viewing another schedule' },

  // Features (isRemoteNative / isRemoteFeatureOff)
  { key: 'schedule', kind: 'feature', sinceVersion: V50, modes: KILL, description: 'All SkemaNy enhancements (and schedule offline copy)' },
  { key: 'notifications', kind: 'feature', sinceVersion: V50, modes: KILL, exactOnly: true, description: 'Change-notification poller (own Lectio traffic)' },
  { key: 'calendarFeed', kind: 'feature', sinceVersion: V50, modes: KILL, exactOnly: true, description: 'Calendar feed week sync (own Lectio traffic)' },
  { key: 'scheduleCompare', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Schedule compare (exact key or schedule)' },
  { key: 'roomDay', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Lokaler: room week fetches for "Ledig til", day strips and the room popover (exact key)' },
  { key: 'personNow', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Person cards: "lige nu" line from their SkemaNy week (exact key or schedule)' },
  { key: 'fravaer-multi', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Fravær: one cause for several registrations (hides the checkboxes)' },
  { key: 'beskeder-send', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: hide Send in compose, show "Skriv i Lectio"' },
  { key: 'beskeder-reply', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: reply composer becomes "Svar i Lectio"' },
  { key: 'beskeder-attach', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: hide attachments in compose and reply' },
  { key: 'beskeder-edit', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: hide editing of own messages' },
  { key: 'beskeder-reactions', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: hide sending reactions (rendering stays)' },
  { key: 'beskeder-spa', kind: 'feature', sinceVersion: V51, modes: KILL, description: 'Beskeder: one Lectio page load per state instead of the one-page app' },

  // Steps (safeStep names; also features where noted in content.tsx)
  { key: 'offlineCopy', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Last good copy (exact key stops the feature, * only the step)' },
  { key: 'scheduleAbsence', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Fravær chips on schedule bricks' },
  { key: 'injectDeadlineBricks', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Assignment deadline bricks on the schedule' },
  { key: 'installInstantNavigation', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Instant navigation (beta)' },
  { key: 'initPreloading', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Skema warm-up and hover prefetch' },
  { key: 'recordSchoolDays', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Record lesson counts per day (I aften)' },
  { key: 'mergeReplacedBricks', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Merge replaced schedule bricks' },
  { key: 'hideHolds', kind: 'step', sinceVersion: V51, modes: KILL, description: 'Hidden holds on the schedule' },
  { key: 'layoutOverlappingBricks', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Overlapping brick layout' },
  { key: 'enhanceScheduleBricks', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Redesigned schedule bricks' },
  { key: 'initBrickTooltips', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Brick hover tooltips' },
  { key: 'enhanceProeveholdPage', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Prøvehold page polish' },
  { key: 'nativeSubnav', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Lectio second-row tabs in the sidebar layout' },
  { key: 'schoolYearBanner', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Other-school-year banner' },
  { key: 'observeTitleChanges', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Page title cleanup' },
  { key: 'injectScheduleColgroup', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Schedule column widths' },
  { key: 'cleanUpModuleLabels', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Schedule module labels' },
  { key: 'addExtendedHourMarks', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Evening hour marks' },
  { key: 'injectTodayButton', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Schedule "I dag" button' },
  { key: 'injectScheduleToolbar', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Schedule toolbar' },
  { key: 'enhanceDayNotes', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Dagsbemærkninger' },
  { key: 'setupWeekendCollapse', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Weekend column collapse' },
  { key: 'highlightTodayInSchedule', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Today highlight' },
  { key: 'injectCurrentTimeIndicator', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Current-time line' },
  { key: 'scheduleExtras', kind: 'step', sinceVersion: V51, modes: KILL, description: 'Own-schedule extras (hide holds, gaps, workload, compare)' },
  { key: 'scheduleHealth', kind: 'step', sinceVersion: V51, modes: KILL, description: 'Schedule parser health telemetry (parser_run page skema), schedule page and forside panel' },
  { key: 'removeActivityTitleTooltip', kind: 'step', sinceVersion: V50, modes: KILL, description: 'Remove native activity title tooltip' },
  { key: 'initCKEditorDarkMode', kind: 'step', sinceVersion: V50, modes: KILL, description: 'CKEditor dark mode' },

  // Contracts (mode lenient)
  ...CONTRACT_PAGES.map((page): RadarKey => ({
    key: `contract:${page}`,
    kind: 'contract',
    sinceVersion: V51,
    modes: LENIENT,
    exactOnly: true,
    description: `Render ${page} even when its health contract fails (append :<reason> or :<check> to narrow)`,
  })),
];

export function radarKeySet(): Set<string> {
  return new Set(RADAR_KEYS.map((k) => k.key));
}

/** The JSON admin vendors (`lib/radar-keys.json`). Stable key order. */
export function radarKeysDocument(): {
  schema: 1;
  generatedBy: string;
  protocol: { rules2SinceVersion: string; lenientSinceVersion: string; capabilities: readonly string[] };
  keys: readonly RadarKey[];
} {
  return {
    schema: 1,
    generatedBy: 'bun run tools/write-radar-keys.ts (from lib/radar-keys.ts)',
    protocol: { rules2SinceVersion: V51, lenientSinceVersion: V51, capabilities: REMOTE_CAPABILITIES },
    keys: RADAR_KEYS,
  };
}

export function radarKeysJson(): string {
  return `${JSON.stringify(radarKeysDocument(), null, 2)}\n`;
}
