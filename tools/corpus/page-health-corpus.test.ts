// Every real corpus page (and every synthetic page with expectHealth ok) must
// pass its own parser health contract. A failing
// contract on a real page means BetterLectio would fall back to native Lectio
// for that student (see lib/page-health.ts), so a false positive shows up here.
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
  contextCardTableRows,
  type PageHealth,
} from '../../lib/page-health';
import { parseFravaerOverview, parseFravaersaarsager } from '../../lib/fravaer-parse';
import { parseKaraktererFromDOM } from '../../lib/karakterer-parser';
import { parseOpgaveRowsFromDOM } from '../../lib/opgaver-parser';
import { parseFoldersFromDOM, parseThreadsFromDOM } from '../../lib/beskeder-parser';
import { parseLektierFromDOM } from '../../components/LektierPage';
import { parseAktuelInfo, parseBeskeder, parseLektier } from '../../components/ForsideDashboard';
import { parseForsideOpgaver } from '../../components/ForsideOpgaverCard';

// Same override as corpus.test.ts: LECTIO_CORPUS_DIR points at a candidate corpus.
const root = process.env.LECTIO_CORPUS_DIR || join(import.meta.dir, '../../test-corpus');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
  entries: Array<{ page: string; fixture: string; kind?: string; expectHealth?: { result: 'ok' | 'fail'; reason?: string } }>;
};
// Adversarial fixtures (expectHealth fail) are covered by contracts.test.ts;
// the real-page invariants below hold only for real captures.
const healthy = manifest.entries.filter((e) => (e.expectHealth?.result ?? 'ok') === 'ok');

function health(page: string, doc: Document): PageHealth {
  switch (page) {
    case 'fravaer-aarsager':
      return checkFravaer(doc, { holds: [], ...parseFravaersaarsager(doc) }, false);
    case 'fravaer-overview':
      return checkFravaer(doc, { holds: parseFravaerOverview(doc).holds, records: [], missingReasons: [] }, true);
    case 'grades-report':
      return checkKarakterer(doc, parseKaraktererFromDOM(doc));
    case 'opgaver-list':
      return checkOpgaver(doc, parseOpgaveRowsFromDOM(doc));
    case 'lektier':
      return checkLektier(doc, parseLektierFromDOM(doc));
    case 'beskeder-list':
      return checkBeskeder(doc, { threads: parseThreadsFromDOM(doc), folders: parseFoldersFromDOM(doc) });
    case 'forside': {
      const island = (id: string) => doc.getElementById(id);
      const aktuel = island('s_m_Content_Content_AktuelInformationIsland_pa');
      const lektier = island('s_m_Content_Content_LektierIsland_pa');
      const opgaver = island('s_m_Content_Content_ElevOpgaveAfleveringerIsland_pa');
      const beskeder = island('s_m_Content_Content_kommIsland_pa');
      return checkForside(doc, {
        aktuelInfo: aktuel ? parseAktuelInfo(aktuel) : [],
        lektier: lektier ? parseLektier(lektier) : [],
        opgaver: opgaver ? parseForsideOpgaver(opgaver) : [],
        beskeder: beskeder ? parseBeskeder(beskeder).entries : [],
      });
    }
    default:
      throw new Error(`no health contract mapped for corpus page ${page}`);
  }
}

describe('corpus pages pass their health contract', () => {
  for (const entry of healthy.filter((e) => e.page !== 'schedule-week')) {
    test(entry.fixture, () => {
      const html = readFileSync(join(root, entry.fixture), 'utf8');
      const doc = parseHTML(html).document as unknown as Document;
      expect(health(entry.page, doc)).toEqual({ ok: true });
    });
  }
});

// Fravær fell back to plain Lectio in prod on false "partial" verdicts, so its
// two signals are pinned per real page: the fixture-driven parse must pass the
// contract, and the anchor-free hold signal must equal the parsed holds on
// Oversigt (and stay out of the way on Fraværsårsager, where every
// registration names its hold inside a schedule brick).
describe('fravær corpus pages: parser + contract', () => {
  const load = (fixture: string) =>
    parseHTML(readFileSync(join(root, fixture), 'utf8')).document as unknown as Document;
  // Healthy pages only: adversarial ones fail by design (contracts.test.ts).
  // Synthetic pages may legitimately hold nothing (e.g. no registrations), so
  // "the parse found something" is asserted for real captures only.
  const fravaer = healthy.filter((e) => e.page.startsWith('fravaer-'));
  const isReal = (e: { kind?: string }) => (e.kind ?? 'real') === 'real';

  test('the corpus has fravær pages of both kinds', () => {
    expect(fravaer.some((e) => e.page === 'fravaer-overview' && isReal(e))).toBe(true);
    expect(fravaer.some((e) => e.page === 'fravaer-aarsager' && isReal(e))).toBe(true);
  });

  for (const entry of fravaer) {
    test(`${entry.fixture}`, () => {
      const doc = load(entry.fixture);
      if (entry.page === 'fravaer-overview') {
        const { holds } = parseFravaerOverview(doc);
        if (isReal(entry)) expect(holds.length).toBeGreaterThan(0);
        expect(contextCardTableRows(doc, 'HE')).toBe(holds.length);
        expect(checkFravaer(doc, { holds, records: [], missingReasons: [] }, true)).toEqual({ ok: true });
      } else if (entry.page === 'fravaer-aarsager') {
        const parsed = parseFravaersaarsager(doc);
        if (isReal(entry)) expect(parsed.records.length + parsed.missingReasons.length).toBeGreaterThan(0);
        expect(checkFravaer(doc, { holds: [], ...parsed }, false)).toEqual({ ok: true });
        expect(contextCardTableRows(doc, 'HE')).toBe(0);
      } else {
        throw new Error(`unmapped fravær corpus page ${entry.page}`);
      }
    });
  }
});
