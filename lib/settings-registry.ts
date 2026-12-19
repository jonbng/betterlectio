/**
 * Settings registry: every searchable row in SettingsModal, which category it
 * lives in, and the i18n keys for its label/description. Drives the settings
 * search (across both languages) and deep links (`betterlectio:openSettings`
 * with `{ section }` and/or `{ setting }`).
 *
 * Each `id` must match a `data-setting-id` attribute on the rendered row
 * (FeatureToggle renders its `id`; custom rows set it explicitly), so the
 * search can scroll to and highlight it. `fallbackId` is used when the row
 * is conditionally hidden (e.g. notification types while notifications are off).
 */
import type { TranslationKey } from './i18n/types';

export const SETTINGS_CATEGORIES = [
  'general',
  'appearance',
  'schedule',
  'navigation',
  'subjects',
  'notifications',
  'calendar',
  'invite',
  'privacy',
  'sessions',
  'advanced',
  'about',
] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

/** Old section ids other features still send. */
export const LEGACY_SECTION_ALIASES: Record<string, SettingsCategory> = {
  sidebar: 'navigation',
};

export function resolveSettingsSection(section: string | null | undefined): SettingsCategory | null {
  if (!section) return null;
  if ((SETTINGS_CATEGORIES as readonly string[]).includes(section)) return section as SettingsCategory;
  return LEGACY_SECTION_ALIASES[section] ?? null;
}

export interface SettingEntry {
  id: string;
  category: SettingsCategory;
  label: TranslationKey;
  description?: TranslationKey;
  /** Section heading the row sits under (searched too). */
  section?: TranslationKey;
  /** Extra search words in both languages (synonyms the labels don't contain). */
  keywords?: string[];
  fallbackId?: string;
  /** Only rendered in dev/admin builds. */
  devOnly?: boolean;
}

const s = (key: string) => key as TranslationKey;

export const SETTINGS_REGISTRY: SettingEntry[] = [
  // ── Generelt ──
  { id: 'interface-language', category: 'general', label: s('settings.appearance.language'), description: s('settings.appearance.languageDescription'), keywords: ['language', 'sprog', 'english', 'engelsk', 'dansk', 'danish'] },
  { id: 'behavior-activity-view', category: 'general', section: s('settings.advanced.behaviorTitle'), label: s('settings.advanced.activityViewModeLabel'), description: s('settings.advanced.activityViewModeDescription'), keywords: ['modal', 'sidepanel', 'sheet', 'brik', 'brick'] },
  { id: 'behavior-opgave-view', category: 'general', section: s('settings.advanced.behaviorTitle'), label: s('settings.advanced.opgaveViewModeLabel'), description: s('settings.advanced.opgaveViewModeDescription'), keywords: ['modal', 'sidepanel', 'sheet', 'assignment'] },
  { id: 'behavior-keyboard-shortcuts', category: 'general', section: s('settings.advanced.behaviorTitle'), label: s('navShell.settingsRows.keyboardShortcutsLabel'), description: s('navShell.settingsRows.keyboardShortcutsSearchDescription'), keywords: ['keyboard', 'tastatur', 'genvej', 'genveje', 'shortcut', 'shortcuts', 'taster', 'keys', 'piletaster', 'arrow', 'wcag', 'tilgængelighed', 'accessibility', 'cmd k', 'ctrl k'] },
  { id: 'behavior-feedback-button', category: 'general', section: s('settings.advanced.behaviorTitle'), label: s('navShell.settingsRows.showFeedbackButtonLabel'), description: s('navShell.settingsRows.showFeedbackButtonDescription'), keywords: ['feedback', 'hjælp', 'help', 'knap', 'button', 'skjul', 'hide', 'flydende', 'floating', 'boble', 'bubble'] },
  { id: 'behavior-lastschool', category: 'general', section: s('settings.advanced.behaviorTitle'), label: s('settings.advanced.lastSchoolLabel'), description: s('settings.advanced.lastSchoolDescription'), keywords: ['login', 'log ind', 'skole', 'school'] },
  { id: 'behavior-messages', category: 'general', section: s('settings.advanced.beskedTitle'), label: s('settings.advanced.messagesLabel'), description: s('settings.advanced.messagesDescription'), keywords: ['inbox', 'indbakke', 'nyeste', 'newest'] },
  { id: 'behavior-signature', category: 'general', section: s('settings.advanced.beskedTitle'), label: s('settings.advanced.signatureLabel'), description: s('settings.advanced.signatureDescription'), keywords: ['signatur', 'signature', 'sendt med'] },
  { id: 'guide-tour', category: 'general', section: s('settings.general.guidesTitle'), label: s('settings.general.tourLabel'), description: s('settings.general.tourDescription'), keywords: ['tour', 'rundvisning', 'guide', 'hjælp', 'help', 'intro'] },
  { id: 'guide-welcome', category: 'general', section: s('settings.general.guidesTitle'), label: s('settings.advanced.welcomeGuideLabel'), description: s('settings.advanced.welcomeGuideDescription'), keywords: ['onboarding', 'opsætning', 'setup', 'wizard'] },
  { id: 'guide-whats-new', category: 'general', section: s('settings.general.guidesTitle'), label: s('settings.general.whatsNewLabel'), description: s('settings.general.whatsNewDescription'), keywords: ['changelog', 'nyheder', 'news', 'opdatering', 'update', 'version'] },

  // ── Udseende ──
  { id: 'visual-theme', category: 'appearance', label: s('settings.appearance.colorThemeLabel'), description: s('settings.appearance.themeDescriptionDefault'), section: s('settings.appearance.themeTitle'), keywords: ['theme', 'tema', 'farve', 'colour', 'color', 'accent'] },
  { id: 'visual-darkmode', category: 'appearance', label: s('settings.appearance.darkModeLabel'), section: s('settings.appearance.themeTitle'), keywords: ['dark mode', 'mørk tilstand', 'mørkt', 'nat', 'night', 'lys', 'light'] },
  { id: 'forside-aktuel-info', category: 'appearance', section: s('settings.appearance.forsideTitle'), label: s('settings.appearance.aktuelInfoLabel'), description: s('settings.appearance.aktuelInfoDescription'), keywords: ['forside', 'front page', 'home'] },

  // ── Skema ──
  { id: 'schedule-today', category: 'schedule', label: s('settings.appearance.todayHighlightLabel'), description: s('settings.appearance.todayHighlightDescription') },
  { id: 'schedule-time', category: 'schedule', label: s('settings.appearance.timeIndicatorLabel'), description: s('settings.appearance.timeIndicatorDescription'), keywords: ['now', 'nu', 'linje', 'line'] },
  { id: 'schedule-time-label', category: 'schedule', label: s('settings.appearance.timeLabelLabel'), description: s('settings.appearance.timeLabelDescription'), keywords: ['clock', 'ur'] },
  { id: 'schedule-countdown', category: 'schedule', label: s('settings.appearance.countdownLabel'), description: s('settings.appearance.countdownDescription'), keywords: ['timer', 'countdown'] },
  { id: 'schedule-countdown-percent', category: 'schedule', label: s('settings.appearance.countdownPercentLabel'), description: s('settings.appearance.countdownPercentDescription'), keywords: ['procent', 'percent', '%'] },
  { id: 'schedule-subject-colors', category: 'schedule', label: s('settings.appearance.subjectColorsLabel'), description: s('settings.appearance.subjectColorsDescription'), keywords: ['colour', 'colours', 'color', 'farve', 'fag', 'subject'] },
  { id: 'schedule-end-of-module-effect', category: 'schedule', label: s('settings.appearance.endOfModuleEffectLabel'), description: s('settings.appearance.endOfModuleEffectDescription'), keywords: ['konfetti', 'confetti'] },
  { id: 'schedule-opgave-deadlines', category: 'schedule', label: s('settings.appearance.opgaveDeadlinesLabel'), description: s('settings.appearance.opgaveDeadlinesDescription'), keywords: ['deadline', 'aflevering', 'frist', 'assignment'] },
  { id: 'schedule-absence', category: 'schedule', label: s('settings.appearance.scheduleAbsenceLabel'), description: s('settings.appearance.scheduleAbsenceDescription'), keywords: ['absence', 'fravær', 'årsag'] },
  { id: 'schedule-free-periods', category: 'schedule', label: s('settings.appearance.freePeriodsLabel'), description: s('settings.appearance.freePeriodsDescription'), keywords: ['mellemtime', 'mellemtimer', 'hul', 'free', 'gap', 'pause'] },
  { id: 'schedule-next-day-line', category: 'schedule', label: s('settings.appearance.nextDayLineLabel'), description: s('settings.appearance.nextDayLineDescription'), keywords: ['i morgen', 'tomorrow', 'næste skoledag', 'next day'] },
  { id: 'schedule-workload', category: 'schedule', label: s('settings.appearance.workloadLabel'), description: s('settings.appearance.workloadDescription'), keywords: ['elevtid', 'arbejdsbyrde', 'workload', 'opgaver', 'assignments'] },
  { id: 'schedule-hidden-holds', category: 'schedule', label: s('settings.appearance.hiddenHoldsLabel'), description: s('settings.appearance.hiddenHoldsDescription'), keywords: ['skjul', 'hide', 'hold', 'class', 'valgfag'] },
  { id: 'schedule-day-notes', category: 'schedule', label: s('settings.appearance.dayNotesLabel'), description: s('settings.appearance.dayNotesDescription'), keywords: ['noter', 'notes', 'dagsbemærkninger'] },

  // ── Navigation ──
  { id: 'nav-layout', category: 'navigation', label: s('settings.sidebar.layoutTitle'), description: s('settings.sidebar.layoutDescription'), keywords: ['sidebar', 'topmenu', 'top menu', 'menu', 'layout'] },
  ...(['forside', 'skema', 'elever', 'opgaver', 'lektier', 'beskeder'] as const).map((key) => ({
    id: `sidebar-${key}`,
    category: 'navigation' as const,
    section: s('settings.sidebar.mainMenuTitle'),
    label: s(`settings.sidebar.${key}.label`),
    description: s(`settings.sidebar.${key}.description`),
    keywords: ['menu', 'sidebar', 'link'],
  })),
  ...(['karakterer', 'fravaer', 'studieplan', 'dokumenter', 'modulregnskaber', 'lokaler', 'spoergeskema', 'uvbeskrivelser'] as const).map((key) => ({
    id: `sidebar-${key}`,
    category: 'navigation' as const,
    section: s('settings.sidebar.secondaryMenuTitle'),
    label: s(`settings.sidebar.${key}.label`),
    description: s(`settings.sidebar.${key}.description`),
    keywords: ['menu', 'sidebar', 'link'],
  })),
  ...(['findskema', 'aendringer'] as const).map((key) => ({
    id: `sidebar-${key}`,
    category: 'navigation' as const,
    section: s('settings.sidebar.sectionsTitle'),
    label: s(`settings.sidebar.${key}.label`),
    description: s(`settings.sidebar.${key}.description`),
    keywords: ['menu', 'sidebar'],
  })),

  // ── Fag ──
  { id: 'subjects-editor', category: 'subjects', label: s('settings.nav.subjects'), description: s('settings.categorySummary.subjects'), keywords: ['fag', 'subjects', 'hold', 'farve', 'colour', 'color', 'navn', 'name', 'skjul', 'hide', 'opgaver'] },

  // ── Notifikationer ──
  { id: 'bl-notify-enabled', category: 'notifications', label: s('settings.notifications.enabledLabel'), description: s('settings.notifications.enabledDescription'), keywords: ['notifications', 'notifikationer', 'besked', 'klokke', 'bell', 'alerts'] },
  ...(([
    ['cancelled', 'cancelledLabel', 'cancelledDescription'],
    ['reinstated', 'reinstatedLabel', 'reinstatedDescription'],
    ['changed', 'changedLabel', 'changedDescription'],
    ['room', 'roomLabel', 'roomDescription'],
    ['homework', 'homeworkLabel', 'homeworkDescription'],
    ['messages', 'messagesLabel', 'messagesDescription'],
    ['assignments', 'assignmentsLabel', 'assignmentsDescription'],
    ['deadlines', 'deadlinesLabel', 'deadlinesDescription'],
    ['answered', 'answeredLabel', 'answeredDescription'],
    ['grades', 'gradesLabel', 'gradesDescription'],
    ['absence', 'absenceLabel', 'absenceDescription'],
  ] as const).map(([category, label, description]) => ({
    id: `bl-notify-category-${category}`,
    category: 'notifications' as const,
    section: s('settings.notifications.typesTitle'),
    label: s(`settings.notifications.${label}`),
    description: s(`settings.notifications.${description}`),
    keywords: ['notifikation', 'notification'],
    fallbackId: 'bl-notify-enabled',
  }))),
  { id: 'bl-notify-quiet', category: 'notifications', section: s('settings.notifications.quietTitle'), label: s('settings.notifications.quietLabel'), description: s('settings.notifications.quietDescription'), keywords: ['nat', 'night', 'quiet', 'stille', 'forstyr'], fallbackId: 'bl-notify-enabled' },
  { id: 'bl-notify-desktop', category: 'notifications', section: s('settings.notifications.desktopTitle'), label: s('settings.notifications.desktopLabel'), description: s('settings.notifications.desktopDescription'), keywords: ['desktop', 'skrivebord', 'system', 'push'], fallbackId: 'bl-notify-enabled' },

  // ── Kalender ──
  { id: 'calendar-feed', category: 'calendar', label: s('settings.calendar.title'), description: s('settings.calendar.description'), keywords: ['google', 'apple', 'outlook', 'ical', 'ics', 'kalender', 'calendar', 'abonnement', 'subscription'] },

  // ── Inviter ──
  { id: 'invite-share', category: 'invite', label: s('settings.invite.title'), description: s('settings.invite.description'), keywords: ['invite', 'inviter', 'venner', 'friends', 'link', 'profilbillede', 'profile picture'] },

  // ── Data og privatliv ──
  { id: 'behavior-analytics', category: 'privacy', section: s('settings.advanced.privacyTitle'), label: s('settings.advanced.analyticsLabel'), description: s('settings.advanced.analyticsDescription'), keywords: ['analytics', 'statistik', 'tracking', 'privacy', 'privatliv', 'posthog'] },
  { id: 'behavior-offline-copy', category: 'privacy', section: s('settings.advanced.dataTitle'), label: s('settings.advanced.offlineCopyLabel'), description: s('settings.advanced.offlineCopyDescription'), keywords: ['offline', 'nede', 'down', 'kopi', 'copy'] },
  { id: 'data-starred', category: 'privacy', section: s('settings.advanced.dataTitle'), label: s('settings.advanced.starredLabel'), description: s('settings.advanced.starredDescription'), keywords: ['stjerne', 'star', 'pinned', 'favorit'] },
  { id: 'data-recents', category: 'privacy', section: s('settings.advanced.dataTitle'), label: s('settings.advanced.recentsLabel'), description: s('settings.advanced.recentsDescription'), keywords: ['søgning', 'search', 'historik', 'history'] },
  { id: 'cache-pictures', category: 'privacy', section: s('settings.advanced.cacheTitle'), label: s('settings.advanced.clearPictureCacheLabel'), description: s('settings.advanced.clearPictureCacheDescription'), keywords: ['cache', 'billeder', 'pictures', 'ryd', 'clear'] },
  { id: 'cache-clear-all', category: 'privacy', section: s('settings.advanced.cacheTitle'), label: s('settings.advanced.clearAllDataLabel'), description: s('settings.advanced.clearAllDataDescription'), keywords: ['slet', 'delete', 'ryd', 'clear', 'data'] },

  // ── Sessioner ──
  { id: 'sessions-list', category: 'sessions', label: s('settings.sessions.title'), description: s('settings.sessions.description'), keywords: ['enheder', 'devices', 'log ud', 'log out', 'sessions', 'sessioner', 'login'] },

  // ── Avanceret ──
  { id: 'behavior-instant-navigation', category: 'advanced', label: s('settings.advanced.instantNavLabel'), description: s('settings.advanced.instantNavDescription'), keywords: ['beta', 'hurtig', 'fast', 'instant'] },
  { id: 'design-playground', category: 'advanced', label: s('settings.advanced.designSystemPlaygroundLabel'), description: s('settings.advanced.designSystemPlaygroundDescription'), devOnly: true },
  { id: 'reset-settings', category: 'advanced', section: s('settings.advanced.resetTitle'), label: s('settings.advanced.resetLabel'), description: s('settings.advanced.resetDescription2'), keywords: ['nulstil', 'reset', 'standard', 'default'] },

  // ── Om ──
  { id: 'about-version', category: 'about', label: s('settings.about.version'), description: s('settings.about.debugInfoTitle'), keywords: ['version', 'debug', 'browser', 'om', 'about', 'github', 'support'] },
];

export function findSettingEntry(id: string | null | undefined, registry: SettingEntry[] = SETTINGS_REGISTRY): SettingEntry | null {
  if (!id) return null;
  return registry.find((entry) => entry.id === id) ?? null;
}

// ── Search ──────────────────────────────────────────────────────────────

/** Lowercase, fold Danish letters and accents so "moerk", "mork" and "mørk" all match. */
export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/æ/g, 'ae')
    .replace(/ø/g, 'oe')
    .replace(/å/g, 'aa')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim();
}

/** Second spelling for a folded token: "oe" → "o", "ae" → "a", "aa" → "a" (users typing "mork"). */
function looseFold(text: string): string {
  return text.replace(/oe/g, 'o').replace(/ae/g, 'a').replace(/aa/g, 'a');
}

export type Resolver = (key: TranslationKey) => string;

export interface SettingSearchResult {
  entry: SettingEntry;
  score: number;
}

/**
 * Search the registry. `resolvers` turn i18n keys into text, one per locale
 * (Danish always, English once its dictionary is loaded), so a student can
 * search in either language whatever the UI language is. Every query word
 * must match somewhere; label hits rank above description/keyword hits.
 * `categoryLabel` lets the category name match too ("notifikationer").
 */
export function searchSettings(
  query: string,
  resolvers: Resolver[],
  options: { registry?: SettingEntry[]; includeDevOnly?: boolean; categoryLabel?: (category: SettingsCategory) => string[] } = {},
): SettingSearchResult[] {
  const { registry = SETTINGS_REGISTRY, includeDevOnly = false, categoryLabel } = options;
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return [];

  const results: SettingSearchResult[] = [];
  registry.forEach((entry, index) => {
    if (entry.devOnly && !includeDevOnly) return;
    const labels = resolvers.map((resolve) => normalizeSearchText(resolve(entry.label)));
    const rest = [
      ...resolvers.flatMap((resolve) => [
        entry.description ? resolve(entry.description) : '',
        entry.section ? resolve(entry.section) : '',
      ]),
      ...(entry.keywords ?? []),
      ...(categoryLabel?.(entry.category) ?? []),
    ].map(normalizeSearchText);
    const labelText = labels.join(' | ');
    const restText = rest.join(' | ');
    const labelLoose = looseFold(labelText);
    const restLoose = looseFold(restText);

    let score = 0;
    for (const token of tokens) {
      const loose = looseFold(token);
      const labelWords = labelText.split(/[ |]+/);
      if (labelWords.some((word) => word.startsWith(token))) score += 4;
      else if (labelText.includes(token) || labelLoose.includes(loose)) score += 3;
      else if (restText.includes(token) || restLoose.includes(loose)) score += 1;
      else return; // every word must match
    }
    // Stable order: higher score first, then registry order.
    results.push({ entry, score: score * 1000 - index });
  });
  return results.sort((a, b) => b.score - a.score);
}
