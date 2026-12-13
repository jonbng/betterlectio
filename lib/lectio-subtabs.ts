// Lectio's second navigation row (`.ls-subnav2`) as tabs for the sidebar layout.
//
// The sidebar shell hides Lectio's own subnav rows, so pages that Lectio only
// links from that row were unreachable: Karakterer → "Karaktermeddelelse"
// (grades/grade_karakterblad.aspx) and Studieplan → Studieretning / Valgfag /
// Fagvalg. The horizontal layout already renders the row (HorizontalNavbar).
//
// The tabs are always Lectio's own live links (lib/lectio-navigation.ts), never
// a hard-coded URL list: which tabs exist varies per school and role. This
// module only decides on which pages to show them and which links are safe
// plain navigations.

import type { LectioNavigationItem } from '@/lib/lectio-navigation';

export type SubTabFamily = 'grades' | 'studieplan';

/**
 * Pages whose Lectio second row belongs in our tab strip. Explicit allowlist:
 * other pages either have a redesign that merges their tabs (Fravær) or have
 * not been checked.
 */
export function subTabFamily(pathname: string, search = ''): SubTabFamily | null {
  const path = pathname.toLowerCase();
  if (/\/lectio\/\d+\/grades\/[^/]+\.aspx$/.test(path)) return 'grades';
  if (
    /\/lectio\/\d+\/studieplan\.aspx$/.test(path)
    || /\/lectio\/\d+\/studieplan\/[^/]+\.aspx$/.test(path)
    || /\/lectio\/\d+\/studieretningelevvalg\.aspx$/.test(path)
    || /\/lectio\/\d+\/studieretningvalgfag\.aspx$/.test(path)
    || /\/lectio\/\d+\/fagvalg\/[^/]+\.aspx$/.test(path)
    || (/\/lectio\/\d+\/teacherstudybook\.aspx$/.test(path) && /(?:^|[?&])type=contactbooks(?:&|$)/i.test(search))
  ) {
    return 'studieplan';
  }
  return null;
}

/**
 * Lectio links that are plain same-site navigations (no postback, no
 * `javascript:`, no other host). Fewer than two usable tabs = no strip.
 */
export function usableSubTabs(items: readonly LectioNavigationItem[]): LectioNavigationItem[] {
  const usable = items.filter((item) => {
    if (item.nativeAction || !item.label) return false;
    const href = item.href.trim();
    if (!href.startsWith('/lectio/')) return false;
    return !/^\/lectio\/[^?#]*(?:logout|login)/i.test(href);
  });
  return usable.length >= 2 ? usable : [];
}

/** Sidebar layout only: the horizontal navbar shows the row itself. */
export function isSidebarNavigation(doc: Document = document): boolean {
  return doc.body?.classList.contains('il-sidebar-navigation') ?? false;
}
