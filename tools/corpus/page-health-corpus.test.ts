// Every real corpus page must pass its own parser health contract. A failing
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
  type PageHealth,
} from '../../lib/page-health';
import { parseFravaerOverview, parseFravaersaarsager } from '../../lib/fravaer-parse';
import { parseKaraktererFromDOM } from '../../lib/karakterer-parser';
import { parseOpgaveRowsFromDOM } from '../../lib/opgaver-parser';
import { parseFoldersFromDOM, parseThreadsFromDOM } from '../../lib/beskeder-parser';
import { parseLektierFromDOM } from '../../components/LektierPage';
import { parseAktuelInfo, parseBeskeder, parseLektier } from '../../components/ForsideDashboard';
import { parseForsideOpgaver } from '../../components/ForsideOpgaverCard';

const root = join(import.meta.dir, '../../test-corpus');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
  entries: Array<{ page: string; fixture: string }>;
};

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
  for (const entry of manifest.entries.filter((e) => e.page !== 'schedule-week')) {
    test(entry.fixture, () => {
      const html = readFileSync(join(root, entry.fixture), 'utf8');
      const doc = parseHTML(html).document as unknown as Document;
      expect(health(entry.page, doc)).toEqual({ ok: true });
    });
  }
});
