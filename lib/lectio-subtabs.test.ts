import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { parseLectioNavigation } from './lectio-navigation';
import { existsSync, readFileSync } from 'node:fs';
import { isMembersPage, membersPageSubTabs, subTabFamily, usableSubTabs } from './lectio-subtabs';

// Synthetic second row mirroring Lectio's `.ls-subnav2` structure (no real data).
function secondRow(links: Array<[label: string, href: string, active?: boolean, onclick?: string]>): Document {
  const cells = links
    .map(([label, href, active, onclick]) =>
      `<div class='buttonlink${active ? ' ls-subnav-active' : ''}'><a href="${href}"${onclick ? ` onclick="${onclick}"` : ''} id="s_m_HeaderContent_subnavigator_ctl${label.length}">${label}</a></div>`)
    .join('');
  return parseHTML(`<html><body><nav id="s_m_HeaderContent_subnavigator_navigatortbl" class="ls-subnav-container">
    <div class="ls-subnav1"></div>
    <div id="s_m_HeaderContent_subnavigator_genericSecondRow_tr" class="ls-subnav2">${cells}</div>
  </nav></body></html>`).document as unknown as Document;
}

describe('subTabFamily', () => {
  test('grades pages', () => {
    expect(subTabFamily('/lectio/7/grades/grade_report.aspx')).toBe('grades');
    expect(subTabFamily('/lectio/7/grades/grade_karakterblad.aspx')).toBe('grades');
  });

  test('studieplan pages incl. valgfag, studieretning, fagvalg and contact books', () => {
    expect(subTabFamily('/lectio/7/studieplan.aspx', '?displaytype=ugeteksttabel')).toBe('studieplan');
    expect(subTabFamily('/lectio/7/studieplan/undervisningsbeskrivelse.aspx')).toBe('studieplan');
    expect(subTabFamily('/lectio/7/studieretningValgfag.aspx')).toBe('studieplan');
    expect(subTabFamily('/lectio/7/studieretningElevValg.aspx')).toBe('studieplan');
    expect(subTabFamily('/lectio/7/fagvalg/fagvalgoversigt.aspx')).toBe('studieplan');
    expect(subTabFamily('/lectio/7/teacherstudybook.aspx', '?type=contactbooks')).toBe('studieplan');
  });

  test('everything else stays untouched', () => {
    expect(subTabFamily('/lectio/7/teacherstudybook.aspx', '?type=other')).toBeNull();
    expect(subTabFamily('/lectio/7/subnav/fravaerelev.aspx')).toBeNull();
    expect(subTabFamily('/lectio/7/forside.aspx')).toBeNull();
    expect(subTabFamily('/lectio/7/SkemaNy.aspx')).toBeNull();
  });
});

describe('usableSubTabs', () => {
  test('keeps Lectio\'s own grades tabs with the active one marked', () => {
    const doc = secondRow([
      ['Oversigt', '/lectio/7/grades/grade_report.aspx', true],
      ['Karaktermeddelelse', '/lectio/7/grades/grade_karakterblad.aspx'],
    ]);
    const tabs = usableSubTabs(parseLectioNavigation(doc).secondaryItems);
    expect(tabs.map((t) => [t.label, t.href, t.active])).toEqual([
      ['Oversigt', '/lectio/7/grades/grade_report.aspx', true],
      ['Karaktermeddelelse', '/lectio/7/grades/grade_karakterblad.aspx', false],
    ]);
  });

  test('drops postback, foreign and logout links; a single tab is no strip', () => {
    const doc = secondRow([
      ['Kalender', '/lectio/7/studieplan.aspx', true],
      ['Ekstern', 'https://example.org/x'],
      ['Handling', '#', false, "__doPostBack('x','')"],
      ['Log ud', '/lectio/7/logout.aspx'],
      ['Valgfag', '/lectio/7/studieretningValgfag.aspx'],
    ]);
    expect(usableSubTabs(parseLectioNavigation(doc).secondaryItems).map((t) => t.label)).toEqual(['Kalender', 'Valgfag']);
    expect(usableSubTabs(parseLectioNavigation(secondRow([['Oversigt', '/lectio/7/grades/grade_report.aspx', true]])).secondaryItems)).toEqual([]);
  });
});

// ── Members pages (hold/group/class) ────────────────────────────────────


function firstRow(links: Array<[label: string, href: string, active?: boolean, onclick?: string]>): Document {
  const cells = links
    .map(([label, href, active, onclick]) =>
      `<div class='buttonlink${active ? ' ls-subnav-active' : ''}'><a href="${href}"${onclick ? ` onclick="${onclick}"` : ''}>${label}</a></div>`)
    .join('');
  return parseHTML(`<html><body><nav id="s_m_HeaderContent_subnavigator_navigatortbl" class="ls-subnav-container">
    <div id="s_m_HeaderContent_subnavigator_generic_tr" class="ls-subnav1">${cells}</div>
  </nav></body></html>`).document as unknown as Document;
}

describe('members page tabs', () => {
  test('only members.aspx counts', () => {
    expect(isMembersPage('/lectio/7/subnav/members.aspx')).toBe(true);
    expect(isMembersPage('/lectio/7/SkemaNy.aspx')).toBe(false);
  });

  test('Lectio\'s first row becomes tabs; the members tab keeps the picture view', () => {
    const doc = firstRow([
      ['Skema', '/lectio/7/SkemaNy.aspx?type=holdelement&holdelementid=1'],
      ['Aktiviteter', '/lectio/7/aktivitet/AktivitetListe2.aspx?holdelementid=1'],
      ['Lærere-Elever', '/lectio/7/subnav/members.aspx?holdelementid=1&showteachers=1&showstudents=1', true],
      ['Ekstra', '#', false, "__doPostBack('x','')"],
      ['Dokumenter', '/lectio/7/DokumentOversigt.aspx?holdid=2&holdelementid=1'],
    ]);
    const tabs = membersPageSubTabs(parseLectioNavigation(doc).primaryItems);
    expect(tabs.map((tab) => [tab.label, tab.active])).toEqual([
      ['Skema', false], ['Aktiviteter', false], ['Lærere-Elever', true], ['Dokumenter', false],
    ]);
    expect(tabs[2].href).toBe('/lectio/7/subnav/members.aspx?holdelementid=1&showteachers=1&showstudents=1&reporttype=withpics');
  });

  // Real hold page (private capture, never committed): skipped when absent.
  const FIXTURE = new URL('../../plan/fixtures-private/live-2026-12-12/members-holdelement-withpics.html', import.meta.url).pathname;
  test.skipIf(!existsSync(FIXTURE))('real hold members page offers its ten tabs', () => {
    const doc = parseHTML(readFileSync(FIXTURE, 'utf8')).document as unknown as Document;
    const tabs = membersPageSubTabs(parseLectioNavigation(doc).primaryItems);
    expect(tabs.map((tab) => tab.label)).toEqual([
      'Skema', 'Medlemsskema', 'Studieplan', 'Materialer', 'Modulregnskab', 'Aktiviteter', 'Lærere-Elever', 'Bøger', 'Dokumenter', 'Beskeder',
    ]);
    expect(tabs.filter((tab) => tab.active).map((tab) => tab.label)).toEqual(['Lærere-Elever']);
    expect(tabs.every((tab) => tab.href.startsWith('/lectio/94/'))).toBe(true);
  });
});
