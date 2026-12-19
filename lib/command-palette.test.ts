import { describe, expect, test } from 'bun:test';
import {
  EXTRA_PAGES,
  bareKeyShortcutsEnabled,
  findSkemaEntries,
  knownPagePath,
  pageIdForLocation,
  pushRecentPage,
  sanitizeRecentPages,
  isPageShortcut,
  isPaletteShortcut,
  isTypingTarget,
  makeEntry,
  pageForDigit,
  rankEntries,
  scoreEntry,
  threadEntries,
  visibleMainPages,
} from './command-palette';

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean }> = {}) => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods,
});

describe('shortcuts', () => {
  test('digits 1–9 follow the visible menu order', () => {
    expect(pageForDigit('1', {})?.id).toBe('forside');
    expect(pageForDigit('3', {})?.id).toBe('elever');
    // Hiding Elever in the menu shifts the digits like the menu itself.
    expect(pageForDigit('3', { showElever: false })?.id).toBe('opgaver');
    expect(pageForDigit('0', {})).toBeNull();
    expect(pageForDigit('a', {})).toBeNull();
    expect(visibleMainPages({ showKarakterer: false }).some((page) => page.id === 'karakterer')).toBe(false);
  });

  test('bare digits only, never while typing', () => {
    expect(isPageShortcut(key('2'), null)).toBe(true);
    expect(isPageShortcut(key('2'), { tagName: 'BODY' })).toBe(true);
    expect(isPageShortcut(key('2'), { tagName: 'A' })).toBe(true);
    expect(isPageShortcut(key('2'), { tagName: 'INPUT', type: 'text' })).toBe(false);
    expect(isPageShortcut(key('2'), { tagName: 'INPUT', type: 'checkbox' })).toBe(true);
    expect(isPageShortcut(key('2'), { tagName: 'DIV', isContentEditable: true })).toBe(false);
    expect(isPageShortcut(key('2'), { tagName: 'TEXTAREA' })).toBe(false);
    expect(isPageShortcut(key('2', { ctrlKey: true }), null)).toBe(false);
    expect(isPageShortcut(key('2', { shiftKey: true }), null)).toBe(false);
    expect(isPageShortcut(key('2', { repeat: true }), null)).toBe(false);
    expect(isPageShortcut(key('0'), null)).toBe(false);
    expect(isTypingTarget({ tagName: 'select' })).toBe(true);
  });

  test('⌘K and Ctrl+K open the palette', () => {
    expect(isPaletteShortcut(key('k', { metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(key('K', { ctrlKey: true }))).toBe(true);
    expect(isPaletteShortcut(key('k'))).toBe(false);
    expect(isPaletteShortcut(key('k', { metaKey: true, shiftKey: true }))).toBe(false);
  });
});

describe('ranking', () => {
  const entries = [
    makeEntry({ key: 'p1', group: 'pages', title: 'Skema', keywords: 'schedule', suggested: true }),
    makeEntry({ key: 'p2', group: 'pages', title: 'Opgaver', suggested: true }),
    makeEntry({ key: 'a1', group: 'assignments', title: 'Novelleanalyse', subtitle: '3g DA' }),
    makeEntry({ key: 'a2', group: 'assignments', title: 'Analyse af novelle i dansk', subtitle: '3g DA' }),
    makeEntry({ key: 'h1', group: 'holds', title: '3g DA' }),
    makeEntry({ key: 't1', group: 'threads', title: 'Syg i dag', suggested: true, boost: 40 }),
  ];

  test('empty query shows the suggestions, pages in menu order', () => {
    const groups = rankEntries(entries, '');
    expect(groups.map((g) => [g.group, g.entries.map((e) => e.key)])).toEqual([
      ['pages', ['p1', 'p2']],
      ['threads', ['t1']],
    ]);
  });

  test('"novelle" finds the assignment, title prefix first', () => {
    const groups = rankEntries(entries, 'novelle');
    expect(groups.map((g) => g.group)).toEqual(['assignments']);
    expect(groups[0].entries.map((e) => e.key)).toEqual(['a1', 'a2']);
  });

  test('keywords, diacritics and multiple words match', () => {
    expect(rankEntries(entries, 'schedule')[0].entries[0].key).toBe('p1');
    expect(scoreEntry(makeEntry({ key: 'f', group: 'pages', title: 'Fravær' }), 'fravaer')).not.toBeNull();
    expect(rankEntries(entries, 'da 3g').flatMap((g) => g.entries.map((e) => e.key)).sort()).toEqual(['a1', 'a2', 'h1']);
  });

  test('typo-tolerant only from three letters', () => {
    expect(scoreEntry(entries[1], 'opgvr')).not.toBeNull();
    expect(scoreEntry(entries[1], 'og')).toBeNull();
  });
});

describe('sources', () => {
  test('FindSkema index → groups by id type; starred people suggested', () => {
    const list = findSkemaEntries(
      [['Anna Andersen (1x)', 'S11'], ['Bo Bech (BB)', 'T22'], ['1x MA', 'HE33'], ['Lokale 12', 'RO44'], ['1x', 'SC55'], ['Projektor', 'RE66']],
      (id) => `/s/${id}`,
      new Set(['S11']),
    );
    expect(list.map((e) => [e.group, e.href, !!e.suggested])).toEqual([
      ['people', '/s/S11', true],
      ['people', '/s/T22', false],
      ['holds', '/s/HE33', false],
      ['rooms', '/s/RO44', false],
      ['classes', '/s/SC55', false],
    ]);
  });

  test('threads de-duplicate across caches and keep pins on top', () => {
    const list = threadEntries([
      { id: '1', subject: 'Studievejledning', pinned: true },
      { id: '1', subject: 'Studievejledning', sender: 'Vejleder' },
      { id: '2', subject: '', sender: 'X' },
      { id: '3', subject: 'Ekskursion', unread: true },
    ], (id) => `/t/${id}`, 'Fastgjort');
    expect(list.map((e) => [e.title, e.subtitle, e.boost, !!e.suggested])).toEqual([
      ['Studievejledning', 'Fastgjort · Vejleder', 40, true],
      ['Ekskursion', undefined, 10, false],
    ]);
  });
});

describe('Tastaturgenveje switch (behavior.keyboardShortcuts)', () => {
  test('off: digits do nothing; on or missing: they work', () => {
    expect(pageForDigit('1', {}, { keyboardShortcuts: false })).toBeNull();
    expect(pageForDigit('9', {}, { keyboardShortcuts: false })).toBeNull();
    expect(pageForDigit('1', {}, { keyboardShortcuts: true })?.id).toBe('forside');
    expect(pageForDigit('1', {}, {})?.id).toBe('forside');
    expect(pageForDigit('1', {}, undefined)?.id).toBe('forside');
    expect(bareKeyShortcutsEnabled(undefined)).toBe(true);
    expect(bareKeyShortcutsEnabled({ keyboardShortcuts: false })).toBe(false);
  });

  test('⌘K / Ctrl+K does not depend on the switch', () => {
    // isPaletteShortcut takes no settings at all: it always opens the palette.
    expect(isPaletteShortcut(key('k', { ctrlKey: true }))).toBe(true);
  });
});

describe('extra pages and recent pages', () => {
  test('Studiekort, Hjælp and Kontakt Lectio point at Lectio\'s own pages', () => {
    expect(EXTRA_PAGES.map((page) => [page.id, page.path])).toEqual([
      ['studiekort', 'digitaltStudiekort.aspx'],
      ['hjaelp', 'help/mainhelp.aspx'],
      ['kontakt', 'default.aspx?menu=kontakt'],
    ]);
    // They never take a number: digits stay the menu's pages.
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => pageForDigit(String(n), {})?.id))
      .not.toContain('studiekort');
  });

  test('locations map to page ids, query pages need their query', () => {
    expect(pageIdForLocation('/lectio/94/forside.aspx')).toBe('forside');
    expect(pageIdForLocation('/lectio/94/Forside.aspx', '?bl=lokaler')).toBe('lokaler');
    expect(pageIdForLocation('/lectio/94/forside.aspx', '?bl=modulregnskaber')).toBe('modulregnskaber');
    expect(pageIdForLocation('/lectio/94/forside.aspx', '?bl=noget-nyt')).toBeNull();
    expect(pageIdForLocation('/lectio/94/SkemaNy.aspx', '?week=012027')).toBe('skema');
    expect(pageIdForLocation('/lectio/681/subnav/fravaerelev_fravaersaarsager.aspx')).toBe('fravaer');
    expect(pageIdForLocation('/lectio/94/digitaltStudiekort.aspx')).toBe('studiekort');
    expect(pageIdForLocation('/lectio/94/help/mainhelp.aspx')).toBe('hjaelp');
    expect(pageIdForLocation('/lectio/94/default.aspx', '?menu=kontakt')).toBe('kontakt');
    expect(pageIdForLocation('/lectio/94/default.aspx', '?menu=hovedmenu')).toBeNull();
    expect(pageIdForLocation('/lectio/94/aktivitet/aktivitetforside2.aspx')).toBeNull();
    expect(pageIdForLocation('/somewhere/else')).toBeNull();
  });

  test('recent list: newest first, unique, bounded, unknown ids dropped', () => {
    let list: string[] = [];
    for (const id of ['skema', 'opgaver', 'skema', 'studiekort', 'nope', 'beskeder', 'lektier', 'fravaer']) {
      list = pushRecentPage(list, id);
    }
    expect(list).toEqual(['fravaer', 'lektier', 'beskeder', 'studiekort', 'skema']);
    expect(sanitizeRecentPages(['skema', 'skema', 3, null, 'x', 'opgaver'])).toEqual(['skema', 'opgaver']);
    expect(sanitizeRecentPages('garbage')).toEqual([]);
    expect(knownPagePath('kontakt')).toBe('default.aspx?menu=kontakt');
    expect(knownPagePath('nope')).toBeNull();
  });

  test('empty query: actions first, then recent, then pages; recent rows never match a query', () => {
    const entries = [
      makeEntry({ key: 'page:skema', group: 'pages', title: 'Skema', suggested: true }),
      makeEntry({ key: 'action:compose', group: 'actions', title: 'Ny besked', suggested: true }),
      makeEntry({ key: 'action:settings', group: 'actions', title: 'Indstillinger', suggested: true }),
      makeEntry({ key: 'action:studiekort', group: 'actions', title: 'Studiekort', suggested: true }),
      makeEntry({ key: 'action:hjaelp', group: 'actions', title: 'Hjælp' }),
      makeEntry({ key: 'recent:skema', group: 'recent', title: 'Skema', suggested: true, emptyOnly: true }),
    ];
    expect(rankEntries(entries, '').map((g) => [g.group, g.entries.map((e) => e.key)])).toEqual([
      ['actions', ['action:compose', 'action:settings', 'action:studiekort']],
      ['recent', ['recent:skema']],
      ['pages', ['page:skema']],
    ]);
    expect(rankEntries(entries, 'skema').flatMap((g) => g.entries.map((e) => e.key))).toEqual(['page:skema']);
    expect(rankEntries(entries, 'hjælp').flatMap((g) => g.entries.map((e) => e.key))).toEqual(['action:hjaelp']);
  });
});
