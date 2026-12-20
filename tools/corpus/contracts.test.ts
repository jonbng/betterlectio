// The corpus is the contract. Every manifest fixture runs through its real
// parser and its page-health check (lib/page-health.ts) and must be healthy
// (or match the manifest's `expectHealth`). Then each real page is mutated
// in-test, the way a Lectio release changes markup, and BetterLectio must
// notice: if the mutation changed what the parser reads, the contract (first
// visit) or the was-non-empty guard (returning visit, lib/parser-health.ts)
// fails with a stable reason; if the parse is unchanged, nothing fails.
// A silent wrong page is the one outcome this file forbids.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseHTML } from 'linkedom';
import {
  checkBeskeder,
  checkForside,
  checkFravaer,
  checkKarakterer,
  checkLektier,
  checkOpgaver,
  checkSchedule,
  coverage,
  FORSIDE_CARDS,
  isPageHealthError,
  isValidCheckName,
  parserAnchorFound,
  type PageHealth,
} from '../../lib/page-health';
import {
  assertParsedPage,
  BROAD_CONTENT_MIN_ROWS,
  broadNativeRows,
  lastParserGuardDecision,
  LAST_ROWS_STORAGE_KEY,
  parserGuardScope,
  type KeyValueStore,
} from '../../lib/parser-health';
import { parseFravaerOverview, parseFravaersaarsager } from '../../lib/fravaer-parse';
import { parseKaraktererFromDOM } from '../../lib/karakterer-parser';
import { parseOpgaveRowsFromDOM } from '../../lib/opgaver-parser';
import { parseFoldersFromDOM, parseThreadsFromDOM } from '../../lib/beskeder-parser';
import { parseScheduleWeek } from '../../lib/schedule-week-parse';
import { parseLektierFromDOM } from '../../components/LektierPage';
import { parseAktuelInfo, parseBeskeder, parseLektier } from '../../components/ForsideDashboard';
import { parseForsideOpgaver } from '../../components/ForsideOpgaverCard';
import { studentIdOf } from './canonical';
import {
  dataRows,
  dropLastCell,
  keepEveryThird,
  renameAttribute,
  renameClass,
  renameHeaders,
  renameIdToken,
  rewriteAttribute,
} from './mutations';

const root = process.env.LECTIO_CORPUS_DIR || join(import.meta.dir, '../../test-corpus');

interface ManifestEntry {
  page: string;
  fixture: string;
  lectioVersion: string;
  kind?: string;
  /** Added by the corpus (LC2): what the contract must say about this fixture. */
  expectHealth?: { result: 'ok' | 'fail'; reason?: string };
}

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as { entries: ManifestEntry[] };

const load = (fixture: string): Document =>
  parseHTML(readFileSync(join(root, fixture), 'utf8')).document as unknown as Document;

// ── Page adapters: parse + contract + guard, like content.tsx ───────────

interface Run {
  health: PageHealth;
  /** Rows content.tsx reports to assertParsedPage (the guard's memory). */
  rows: number;
  /** Per-list item counts, for "did the mutation change the parse?". */
  items: number[];
}

interface PageContract {
  /** Guard layout key (PARSER_ANCHORS), or null for an unguarded page. */
  guard: string | null;
  run(doc: Document, html: string): Run | Promise<Run>;
  /** The contract on the same page with nothing parsed. */
  empty(doc: Document): PageHealth;
}

const forsideCards = (doc: Document) => {
  // Same lookup as parseForsideCards in entrypoints/content.tsx: island first.
  const island = (id: string) => doc.getElementById(id);
  const aktuel = island(FORSIDE_CARDS.aktuel.island);
  const lektier = island(FORSIDE_CARDS.lektier.island);
  const opgaver = island(FORSIDE_CARDS.opgaver.island);
  const beskeder = island(FORSIDE_CARDS.beskeder.island);
  return {
    aktuelInfo: aktuel ? parseAktuelInfo(aktuel) : [],
    lektier: lektier ? parseLektier(lektier) : [],
    opgaver: opgaver ? parseForsideOpgaver(opgaver) : [],
    beskeder: beskeder ? parseBeskeder(beskeder).entries : [],
  };
};

const noFravaer = { holds: [], records: [], missingReasons: [] };

const PAGES: Record<string, PageContract> = {
  'beskeder-list': {
    guard: 'beskeder',
    run: (doc) => {
      const data = { threads: parseThreadsFromDOM(doc), folders: parseFoldersFromDOM(doc) };
      return { health: checkBeskeder(doc, data), rows: data.threads.length, items: [data.threads.length, data.folders.length] };
    },
    empty: (doc) => checkBeskeder(doc, { threads: [], folders: [] }),
  },
  forside: {
    guard: 'forside',
    run: (doc) => {
      const cards = forsideCards(doc);
      const rows = cards.aktuelInfo.length + cards.lektier.length + cards.opgaver.length + cards.beskeder.length;
      return {
        health: checkForside(doc, cards),
        rows,
        items: [cards.aktuelInfo.length, cards.lektier.length, cards.opgaver.length, cards.beskeder.length],
      };
    },
    empty: (doc) => checkForside(doc, { aktuelInfo: [], lektier: [], opgaver: [], beskeder: [] }),
  },
  'fravaer-aarsager': {
    guard: 'fravaer:aarsager',
    run: (doc) => {
      const parsed = parseFravaersaarsager(doc);
      const rows = parsed.records.length + parsed.missingReasons.length;
      return { health: checkFravaer(doc, { holds: [], ...parsed }, false), rows, items: [parsed.records.length, parsed.missingReasons.length] };
    },
    empty: (doc) => checkFravaer(doc, noFravaer, false),
  },
  'fravaer-overview': {
    guard: 'fravaer:oversigt',
    run: (doc) => {
      const holds = parseFravaerOverview(doc).holds ?? [];
      return { health: checkFravaer(doc, { ...noFravaer, holds }, true), rows: holds.length, items: [holds.length] };
    },
    empty: (doc) => checkFravaer(doc, noFravaer, true),
  },
  'grades-report': {
    guard: 'karakterer',
    run: (doc) => {
      const data = parseKaraktererFromDOM(doc);
      return { health: checkKarakterer(doc, data), rows: data.grades.length, items: [data.grades.length, data.columns.length] };
    },
    empty: (doc) => checkKarakterer(doc, { columns: [], grades: [] }),
  },
  lektier: {
    guard: 'lektier',
    run: (doc) => {
      const entries = parseLektierFromDOM(doc);
      return { health: checkLektier(doc, entries), rows: entries.length, items: [entries.length] };
    },
    empty: (doc) => checkLektier(doc, []),
  },
  'opgaver-list': {
    guard: 'opgaver',
    run: (doc) => {
      const entries = parseOpgaveRowsFromDOM(doc);
      return { health: checkOpgaver(doc, entries), rows: entries.length, items: [entries.length] };
    },
    empty: (doc) => checkOpgaver(doc, []),
  },
  'schedule-week': {
    guard: null,
    run: async (doc, html) => {
      const lessons = await parseScheduleWeek(doc, studentIdOf(html) ?? '');
      return { health: checkSchedule(doc, lessons), rows: lessons.length, items: [lessons.length] };
    },
    empty: (doc) => checkSchedule(doc, []),
  },
};

const reasonOf = (h: PageHealth) => (h.ok ? null : h.reason);

/** True when any parsed list shrank (a gain in one list can't hide a loss in another). */
const lostItems = (before: Run, after: Run) => before.items.some((n, i) => (after.items[i] ?? 0) < n);

function memoryStore(): KeyValueStore {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 18, 12).getTime();
const SCOPE = parserGuardScope({ schoolId: '94', viewerId: '1' });

/**
 * Contract, then the was-non-empty guard as a returning visitor whose last
 * visit (yesterday) parsed `lastRows`. Returns the reason, or null.
 */
function returningVisit(page: string, doc: Document, run: Run, lastRows: number): string | null {
  const guard = PAGES[page].guard;
  if (!run.health.ok || !guard) return reasonOf(run.health);
  const storage = memoryStore();
  storage.setItem(LAST_ROWS_STORAGE_KEY, JSON.stringify({ [`${SCOPE}:${guard}`]: { n: lastRows, at: NOW - DAY } }));
  try {
    assertParsedPage(page, run.health, run.rows, { key: guard, scope: SCOPE, storage, root: doc, now: NOW });
    return null;
  } catch (err) {
    if (isPageHealthError(err)) return err.reason;
    throw err;
  }
}

// ── 1. Every fixture passes its contract (or matches expectHealth) ──────

describe('every corpus fixture against its page contract', () => {
  test('every manifest page has a contract', () => {
    for (const e of manifest.entries) expect(PAGES[e.page], e.page).toBeDefined();
  });

  for (const entry of manifest.entries) {
    test(`${entry.fixture} (${entry.lectioVersion})`, async () => {
      const html = readFileSync(join(root, entry.fixture), 'utf8');
      const doc = load(entry.fixture);
      const run = await PAGES[entry.page].run(doc, html);
      const want = entry.expectHealth ?? { result: 'ok' as const };
      if (want.result === 'ok') {
        expect(run.health).toEqual({ ok: true });
      } else {
        // An adversarial page: the contract must catch it on a first visit,
        // with exactly the reason the corpus pins (extension check_kind codes).
        expect(entry.kind, 'a real capture must always pass its contract').toBe('synthetic');
        expect(want.reason, 'an expectHealth fail entry names its reason').toBeDefined();
        expect(run.health.ok).toBe(false);
        expect(reasonOf(run.health)).toBe(want.reason!);
      }
      if (want.result === 'ok' && PAGES[entry.page].guard) {
        // A returning visitor with a bigger memory is never pushed to native.
        expect(returningVisit(entry.page, doc, run, run.rows + 5)).toBeNull();
      }
    });

    test(`${entry.fixture}: an empty parse fails when Lectio shows content`, async () => {
      // An adversarial page is already unreadable (its verdict is pinned
      // above), so the healthy-page premise of this check does not hold.
      if (entry.expectHealth?.result === 'fail') return;
      const html = readFileSync(join(root, entry.fixture), 'utf8');
      const doc = load(entry.fixture);
      const run = await PAGES[entry.page].run(doc, html);
      const empty = PAGES[entry.page].empty(doc);
      if (run.rows === 0) {
        // Nothing to lose (e.g. grades before the first grade): stays healthy.
        expect(empty.ok).toBe(true);
        return;
      }
      expect(empty.ok).toBe(false);
      if (!empty.ok) {
        expect(['empty', 'missing']).toContain(empty.kind);
        expect(isValidCheckName(empty.check)).toBe(true);
        expect(empty.nativeRows ?? 0).toBeGreaterThan(0);
      }
    });
  }
});

// ── 2. Adversarial mutations ────────────────────────────────────────────

interface Mutation {
  id: string;
  apply(doc: Document): void;
  /** Allowed failure reasons (all static codes). */
  reasons: string[];
  /** Caught on a first visit by the contract alone (no guard memory). Default true. */
  firstVisit?: boolean;
}

const SKEMA_REASONS = ['skema_bricks_empty', 'skema_day_empty', 'skema_bricks_partial'];

const tables = (...ids: string[]) => ids.map((id) => `table[id*="${id}"]`).join(', ');

const MUTATIONS: Record<string, Mutation[]> = {
  'beskeder-list': [
    { id: 'thread table id renamed', apply: (d) => renameIdToken(d, 'threadGV', 'messageGV'), reasons: ['beskeder_threads_empty'] },
    {
      id: 'thread table id + headers renamed',
      apply: (d) => { renameIdToken(d, 'threadGV', 'messageGV'); renameHeaders(d); },
      reasons: ['beskeder_was_nonempty'],
      firstVisit: false,
    },
    { id: 'folder tree id renamed', apply: (d) => renameIdToken(d, 'ListGridSelectionTree', 'FolderTreeV2'), reasons: ['beskeder_folders_empty'] },
    {
      id: 'three thread columns dropped',
      apply: (d) => { for (let i = 0; i < 3; i++) dropLastCell(d, tables('threadGV_ctl00')); },
      reasons: ['beskeder_threads_empty'],
    },
    {
      id: 'thread row handlers moved off onclick',
      apply: (d) => renameAttribute(d, `${tables('threadGV_ctl00')} [onclick]`, 'onclick', 'data-action'),
      reasons: ['beskeder_threads_empty', 'beskeder_threads_partial'],
    },
  ],
  forside: [
    {
      id: 'island ids renamed',
      apply: (d) => { for (const c of Object.values(FORSIDE_CARDS)) renameIdToken(d, c.island, `${c.island}_v2`); },
      reasons: ['forside_aktuel_empty', 'forside_lektier_empty', 'forside_opgaver_empty', 'forside_beskeder_empty'],
    },
    {
      id: 'card block ids renamed',
      apply: (d) => { for (const c of Object.values(FORSIDE_CARDS)) renameIdToken(d, c.block, `${c.block}V2`); },
      reasons: ['forside_aktuel_empty', 'forside_lektier_empty', 'forside_opgaver_empty', 'forside_beskeder_empty'],
    },
    {
      id: 'island + block ids renamed',
      apply: (d) => {
        for (const c of Object.values(FORSIDE_CARDS)) {
          renameIdToken(d, c.block, `${c.block}V2`);
          renameIdToken(d, c.island, `${c.island}_v2`);
        }
      },
      reasons: ['forside_aktuel_empty', 'forside_lektier_empty', 'forside_opgaver_empty', 'forside_beskeder_empty'],
    },
    {
      id: 'infoCol cell class renamed',
      apply: (d) => renameClass(d, 'infoCol', 'contentCol'),
      reasons: ['forside_aktuel_empty', 'forside_lektier_empty', 'forside_opgaver_empty', 'forside_beskeder_empty'],
    },
    { id: 'beskeder block renamed', apply: (d) => renameIdToken(d, FORSIDE_CARDS.beskeder.block, 'BeskederInfoV2'), reasons: ['forside_beskeder_empty'] },
    { id: 'opgaver block renamed', apply: (d) => renameIdToken(d, FORSIDE_CARDS.opgaver.block, 'OpgaverDBBV2'), reasons: ['forside_opgaver_empty'] },
  ],
  'fravaer-aarsager': [
    {
      id: 'both table ids renamed',
      apply: (d) => { renameIdToken(d, 'FatabAbsenceFravaerGV', 'FatabAbsenceGrid'); renameIdToken(d, 'FatabMissingAarsagerGV', 'FatabMissingGrid'); },
      reasons: ['fravaer_records_empty', 'fravaer_missing_reasons_empty'],
    },
    {
      id: 'table ids + headers renamed',
      apply: (d) => {
        renameIdToken(d, 'FatabAbsenceFravaerGV', 'FatabAbsenceGrid');
        renameIdToken(d, 'FatabMissingAarsagerGV', 'FatabMissingGrid');
        renameHeaders(d);
      },
      reasons: ['fravaer_aarsager_was_nonempty'],
      firstVisit: false,
    },
    {
      id: 'edit links renamed',
      apply: (d) => rewriteAttribute(d, 'a[href*="fravaer_aarsag.aspx"]', 'href', (v) => v.replace('fravaer_aarsag.aspx', 'fravaer_registrering.aspx')),
      reasons: ['fravaer_records_empty', 'fravaer_missing_reasons_empty'],
    },
    {
      id: 'most rows lose their edit link',
      apply: (d) => {
        for (const [i, row] of dataRows(d, tables('FatabAbsenceFravaerGV', 'FatabMissingAarsagerGV')).entries()) {
          if (keepEveryThird(i)) continue;
          for (const a of Array.from(row.querySelectorAll('a[href*="fravaer_aarsag.aspx"]'))) {
            a.setAttribute('href', (a.getAttribute('href') ?? '').replace('fravaer_aarsag.aspx', 'fravaer_registrering.aspx'));
          }
        }
      },
      reasons: ['fravaer_records_partial', 'fravaer_records_empty', 'fravaer_missing_reasons_partial', 'fravaer_missing_reasons_empty'],
    },
    {
      id: 'missing-reasons table id renamed',
      apply: (d) => renameIdToken(d, 'FatabMissingAarsagerGV', 'FatabMissingGrid'),
      reasons: ['fravaer_missing_reasons_empty'],
    },
  ],
  'fravaer-overview': [
    {
      id: 'hold table id renamed',
      apply: (d) => renameIdToken(d, 'SFTabStudentAbsenceDataTable', 'SFTabStudentAbsenceGrid'),
      reasons: ['fravaer_holds_empty'],
    },
    {
      id: 'hold table id + headers renamed',
      apply: (d) => { renameIdToken(d, 'SFTabStudentAbsenceDataTable', 'SFTabStudentAbsenceGrid'); renameHeaders(d); },
      reasons: ['fravaer_holds_empty'],
    },
    {
      id: 'a hold column dropped',
      apply: (d) => { dropLastCell(d, tables('SFTabStudentAbsenceDataTable')); dropLastCell(d, tables('SFTabStudentAbsenceDataTable')); dropLastCell(d, tables('SFTabStudentAbsenceDataTable')); },
      reasons: ['fravaer_holds_empty', 'fravaer_holds_partial'],
    },
    {
      id: 'hold rows lose their cells but one',
      apply: (d) => {
        for (const row of dataRows(d, tables('SFTabStudentAbsenceDataTable'))) {
          const cells = Array.from(row.children).filter((c) => c.tagName === 'TD');
          cells.slice(2).forEach((c) => c.remove());
        }
      },
      reasons: ['fravaer_holds_empty'],
    },
  ],
  'grades-report': [
    { id: 'grade table id renamed', apply: (d) => renameIdToken(d, 'karakterView_KarakterGV', 'karakterView_GradeGrid'), reasons: ['karakterer_no_columns'] },
    {
      id: 'grade table id + headers renamed',
      apply: (d) => { renameIdToken(d, 'karakterView_KarakterGV', 'karakterView_GradeGrid'); renameHeaders(d); },
      reasons: ['karakterer_was_nonempty'],
      firstVisit: false,
    },
    {
      id: 'header cell class renamed',
      apply: (d) => renameClass(d, 'OnlyDesktop', 'OnlyWide', `${tables('karakterView_KarakterGV')} th.OnlyDesktop`),
      reasons: ['karakterer_no_columns'],
    },
    {
      id: 'data cell class renamed',
      apply: (d) => renameClass(d, 'OnlyDesktop', 'OnlyWide', `${tables('karakterView_KarakterGV')} td.OnlyDesktop`),
      reasons: ['karakterer_empty'],
    },
  ],
  lektier: [
    { id: 'activity brick class renamed', apply: (d) => renameClass(d, 's2skemabrik', 's2brick'), reasons: ['lektier_empty'] },
    {
      id: 'table id + brick class renamed',
      apply: (d) => { renameIdToken(d, 'MaterialLektieOverblikGV', 'MaterialLektieGrid'); renameClass(d, 's2skemabrik', 's2brick'); },
      reasons: ['lektier_empty'],
    },
    {
      id: 'table id + headers + brick class renamed',
      apply: (d) => { renameIdToken(d, 'MaterialLektieOverblikGV', 'MaterialLektieGrid'); renameHeaders(d); renameClass(d, 's2skemabrik', 's2brick'); },
      reasons: ['lektier_was_nonempty'],
      firstVisit: false,
    },
    {
      id: 'homework column dropped',
      apply: (d) => {
        for (const row of dataRows(d, tables('MaterialLektieOverblikGV'))) {
          const cells = Array.from(row.children).filter((c) => c.tagName === 'TD');
          const brick = cells.findIndex((c) => !!c.querySelector('a.s2skemabrik'));
          if (brick >= 0) cells.slice(brick + 1).forEach((c) => c.remove());
        }
      },
      reasons: ['lektier_empty'],
    },
  ],
  'opgaver-list': [
    { id: 'table id renamed', apply: (d) => renameIdToken(d, 'ExerciseGV', 'ExerciseGrid'), reasons: ['opgaver_empty'] },
    {
      id: 'table id + headers renamed',
      apply: (d) => { renameIdToken(d, 'ExerciseGV', 'ExerciseGrid'); renameHeaders(d); },
      reasons: ['opgaver_was_nonempty'],
      firstVisit: false,
    },
    { id: 'cell class renamed', apply: (d) => renameClass(d, 'OnlyDesktop', 'OnlyWide', `${tables('ExerciseGV')} td.OnlyDesktop`), reasons: ['opgaver_empty'] },
    {
      id: 'most rows lose two desktop columns',
      apply: (d) => {
        for (const [i, row] of dataRows(d, tables('ExerciseGV')).entries()) {
          if (keepEveryThird(i)) continue;
          Array.from(row.children).filter((c) => c.matches('td.OnlyDesktop')).slice(-2).forEach((c) => c.remove());
        }
      },
      reasons: ['opgaver_partial', 'opgaver_empty'],
    },
  ],
  'schedule-week': [
    { id: 's2brik class dropped', apply: (d) => renameClass(d, 's2brik', 's2box'), reasons: SKEMA_REASONS },
    {
      id: 'tooltip attribute renamed',
      apply: (d) => renameAttribute(d, 'a.s2skemabrik', 'data-tooltip', 'data-title'),
      reasons: SKEMA_REASONS,
    },
    {
      id: 'tooltip time format changed',
      apply: (d) => rewriteAttribute(d, 'a.s2skemabrik', 'data-tooltip', (v) => v.replace(/(\d{1,2}):(\d{2})/g, '$1.$2')),
      reasons: SKEMA_REASONS,
    },
    {
      id: 'most bricks lose their tooltip',
      apply: (d) => {
        Array.from(d.querySelectorAll('td[data-date] a.s2skemabrik')).forEach((a, i) => {
          if (!keepEveryThird(i)) a.removeAttribute('data-tooltip');
        });
      },
      reasons: SKEMA_REASONS,
    },
  ],
};

/** Mutations that must never break a parse that still reads the page. */
const HARMLESS: Record<string, Mutation[]> = {
  lektier: [{ id: 'table id renamed (parser falls back to the brick table)', apply: (d) => renameIdToken(d, 'MaterialLektieOverblikGV', 'MaterialLektieGrid'), reasons: [] }],
  'opgaver-list': [{ id: 'headers renamed (parser falls back to column order)', apply: (d) => renameHeaders(d), reasons: [] }],
  'beskeder-list': [{ id: 'headers renamed', apply: (d) => renameHeaders(d), reasons: [] }],
  forside: [{ id: 'aktuel bullet classes renamed', apply: (d) => renameClass(d, 'prepend-fonticon-bullit-prio3', 'prepend-fonticon-dot'), reasons: [] }],
};

const realEntries = (page: string) => manifest.entries.filter((e) => e.page === page && (e.kind ?? 'real') === 'real' && !e.expectHealth);

describe('adversarial mutations of real pages', () => {
  const applied = new Map<string, Set<string>>();

  for (const [page, mutations] of Object.entries(MUTATIONS)) {
    for (const entry of realEntries(page)) {
      for (const mutation of mutations) {
        test(`${entry.fixture}: ${mutation.id}`, async () => {
          const html = readFileSync(join(root, entry.fixture), 'utf8');
          const before = await PAGES[page].run(load(entry.fixture), html);
          const doc = load(entry.fixture);
          mutation.apply(doc);
          const mutatedHtml = doc.documentElement.outerHTML;
          let after: Run;
          try {
            after = await PAGES[page].run(doc, mutatedHtml);
          } catch (err) {
            throw new Error(`parser threw on mutation "${mutation.id}": ${String(err)}`);
          }
          if (!lostItems(before, after)) {
            // The parser still reads everything (or there was nothing to read):
            // nothing may fail, or the student lands on native Lectio for nothing.
            expect(after.health).toEqual({ ok: true });
            return;
          }
          const reason = returningVisit(page, doc, after, Math.max(1, before.rows));
          if (mutation.firstVisit === false && after.health.ok && broadNativeRows(doc) < BROAD_CONTENT_MIN_ROWS) {
            // Documented blind spot: every anchor and header renamed on a page
            // with fewer than 3 content rows. The guard needs 3 rows of
            // evidence before it may override a passing contract.
            expect(reason).toBeNull();
            return;
          }
          applied.set(page, (applied.get(page) ?? new Set()).add(mutation.id));
          expect(mutation.reasons).toContain(reason);
          if (mutation.firstVisit !== false) expect(mutation.reasons).toContain(reasonOf(after.health));
          // Deterministic: the same mutation gives the same reason again.
          const again = load(entry.fixture);
          mutation.apply(again);
          expect(reasonOf((await PAGES[page].run(again, again.documentElement.outerHTML)).health)).toBe(reasonOf(after.health));
        });
      }
    }
  }

  for (const [page, mutations] of Object.entries(HARMLESS)) {
    for (const entry of realEntries(page)) {
      for (const mutation of mutations) {
        test(`${entry.fixture}: ${mutation.id} stays healthy`, async () => {
          const doc = load(entry.fixture);
          mutation.apply(doc);
          const after = await PAGES[page].run(doc, doc.documentElement.outerHTML);
          const before = await PAGES[page].run(load(entry.fixture), readFileSync(join(root, entry.fixture), 'utf8'));
          expect(after.items).toEqual(before.items);
          expect(after.health).toEqual({ ok: true });
        });
      }
    }
  }

  // Lectio leaves a card out entirely (island and block gone). The parser
  // reads nothing for that card, and the anchor-free route must not borrow
  // rows from other islands (Registreringer's fravær bullet is not Aktuel).
  for (const entry of realEntries('forside')) {
    for (const [card, { island, block }] of Object.entries(FORSIDE_CARDS)) {
      test(`${entry.fixture}: ${card} card left out stays healthy`, async () => {
        const doc = load(entry.fixture);
        doc.getElementById(island)?.remove();
        doc.getElementById(block)?.remove();
        expect(doc.getElementById(island)).toBeNull();
        expect(doc.getElementById(block)).toBeNull();
        const after = await PAGES.forside.run(doc, doc.documentElement.outerHTML);
        expect(after.health).toEqual({ ok: true });
      });
    }
  }

  test('every page has at least 4 mutations that break its parser and are caught', () => {
    for (const page of Object.keys(PAGES)) {
      if (!realEntries(page).length) continue;
      expect(applied.get(page)?.size ?? 0, page).toBeGreaterThanOrEqual(4);
    }
  });
});

// ── 3. Synthetic shapes from real pages ─────────────────────────────────

describe('årsager: missing reasons are the majority', () => {
  /**
   * The real 24.092 page, rewritten so that 2 of 3 answered registrations
   * lose their reason: each moves into the missing-reasons table (Lectio's
   * shorter row: no Registreret / Fraværsårsag cells) and stays in the full
   * table, exactly like Lectio renders it. This is the shape that sent 65
   * students back to native Lectio as `fravaer_records_partial` in 0.0.50.
   */
  function majorityMissing(): Document {
    const doc = load('fixtures/fravaer-aarsager/24.092-real.html');
    const missing = doc.getElementById('s_m_Content_Content_FatabMissingAarsagerGV')!;
    const body = missing.querySelector('tbody') ?? missing;
    const existing = new Set(
      Array.from(missing.querySelectorAll('a[href*="fravaer_aarsag.aspx"]'), (a) => a.getAttribute('href')),
    );
    for (const [i, row] of dataRows(doc, '#s_m_Content_Content_FatabAbsenceFravaerGV').entries()) {
      const edit = row.querySelector('a[href*="fravaer_aarsag.aspx"]')?.getAttribute('href');
      if (keepEveryThird(i) || !edit || existing.has(edit)) continue;
      const clone = row.cloneNode(true) as Element;
      const desktop = Array.from(clone.children).filter((c) => c.tagName === 'TD' && !(c.getAttribute('class') ?? '').includes('OnlyMobile'));
      // Full row: Uge, Aktivitet, Fravær, Registreret, Bemærkning, Fraværsårsag, edit.
      desktop[3]?.remove();
      desktop[5]?.remove();
      body.appendChild(clone);
    }
    return doc;
  }

  test('the synthetic page really has a majority of missing reasons', () => {
    const parsed = parseFravaersaarsager(majorityMissing());
    expect(parsed.missingReasons.length).toBeGreaterThan(parsed.records.length);
    expect(parsed.records.length).toBeGreaterThan(0);
  });

  test('it passes the contract (and the old 0.0.50 rule would have failed it)', () => {
    const doc = majorityMissing();
    const parsed = parseFravaersaarsager(doc);
    expect(checkFravaer(doc, { holds: [], ...parsed }, false)).toEqual({ ok: true });
    const nativeAll = dataRows(doc, '#s_m_Content_Content_FatabAbsenceFravaerGV').length;
    expect(coverage('fravaer_records', parsed.records.length, nativeAll).ok).toBe(false);
  });
});

// ── 4. Was-non-empty guard on real pages ────────────────────────────────

describe('was-non-empty guard on real pages', () => {
  test('karakterer: the school-year rollover (24.031, 0 grades) is a trusted empty page', () => {
    const doc = load('fixtures/grades-report/24.031-real.html');
    const data = parseKaraktererFromDOM(doc);
    expect(data.grades.length).toBe(0);
    // The page still has 9 data rows in other tables (protocol lines), so the
    // anchor-free content signal alone would have fired for 45 days.
    expect(parserAnchorFound('karakterer', doc)).toBe(true);
    const run: Run = { health: checkKarakterer(doc, data), rows: 0, items: [] };
    expect(returningVisit('grades-report', doc, run, 8)).toBeNull();
    expect(lastParserGuardDecision()).toBe('anchor_present');
  });

  test('karakterer: the same page with the grade table gone still trips the guard', () => {
    const doc = load('fixtures/grades-report/24.031-real.html');
    renameIdToken(doc, 'karakterView_KarakterGV', 'karakterView_GradeGrid');
    const data = parseKaraktererFromDOM(doc);
    const run: Run = { health: checkKarakterer(doc, data), rows: data.grades.length, items: [] };
    expect(returningVisit('grades-report', doc, run, 8)).toBe('karakterer_was_nonempty');
  });

  test('every guarded layout has registered anchors that exist on its real pages', () => {
    for (const [page, contract] of Object.entries(PAGES)) {
      if (!contract.guard) continue;
      for (const entry of realEntries(page)) {
        expect([entry.fixture, parserAnchorFound(contract.guard, load(entry.fixture))]).toEqual([entry.fixture, true]);
      }
    }
  });
});
