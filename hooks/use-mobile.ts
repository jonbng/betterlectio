import { useEffect, useState } from 'react';

/** Below this window width the sidebar becomes its icon rail. */
export const NARROW_WINDOW_MAX_WIDTH = 900;

export function narrowWindowQuery(maxWidth = NARROW_WINDOW_MAX_WIDTH): string {
  // 899.98px: a 900 px wide window is still "wide" (matches `max-[899.98px]`).
  return `(max-width: ${maxWidth - 0.02}px)`;
}

function matches(query: string): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/**
 * True while the window is narrower than 900 px (half-screen windows,
 * tablets). The sidebar then collapses to its icon rail; it never becomes an
 * offcanvas sheet, so navigation always stays on screen.
 */
export function useIsNarrowWindow(maxWidth = NARROW_WINDOW_MAX_WIDTH): boolean {
  const query = narrowWindowQuery(maxWidth);
  const [narrow, setNarrow] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = () => setNarrow(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return narrow;
}

/**
 * Kept for shadcn components that ask for "mobile": BetterLectio never swaps
 * the sidebar for an offcanvas sheet (no navigation would be visible), so
 * this stays false. Use `useIsNarrowWindow` for the icon rail.
 */
export function useIsMobile() {
  return false;
}
