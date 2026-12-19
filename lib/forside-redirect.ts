/**
 * Lectio's bare `default.aspx` is an old landing page; we send it to the
 * forside. Every query-bearing variant is a real Lectio page and must load:
 * `default.aspx?menu=hovedmenu` (Hovedmenu), `?menu=kontakt` (Kontakt /
 * Fejlmelding) and whatever Lectio adds later.
 *
 * Returns the forside URL to replace the current one with, or null to stay.
 */
export function forsideRedirectUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const match = url.pathname.match(/^(\/lectio\/\d+\/)default\.aspx$/i);
  if (!match) return null;
  // Any query string (even an empty `?`) means Lectio asked for a specific view.
  if (url.search || href.includes('?')) return null;
  return `${url.origin}${match[1]}forside.aspx${url.hash}`;
}
