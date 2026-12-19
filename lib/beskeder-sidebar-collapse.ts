/**
 * Narrow windows (< 900 px) give Beskeder the whole width: while the app is
 * mounted, the app sidebar slides out of the way and comes back as an overlay
 * from the menu button in the Beskeder header (`[data-bl-sidebar-toggle]`).
 * Only the sidebar layout is affected (the horizontal navbar layout has no
 * sidebar), and only while BeskederApp is on screen: the native Lectio
 * fallback and every other page keep the normal sidebar.
 *
 * The rules live in one <style> element that BeskederApp adds on mount and
 * removes on unmount, unlayered so they beat the sidebar's Tailwind width.
 */

export const APP_ACTIVE_CLASS = 'il-beskeder-app-active';
export const SIDEBAR_OPEN_CLASS = 'il-beskeder-sidebar-open';
/** Widest window (px) where the app sidebar collapses. */
export const SIDEBAR_COLLAPSE_MAX = 899;
const STYLE_ID = 'bl-beskeder-sidebar-collapse';

const ROOT = `html.${APP_ACTIVE_CLASS}`;
const SIDEBAR = '[data-slot="sidebar-wrapper"] > [data-slot="sidebar"]';

export const SIDEBAR_COLLAPSE_CSS = `
[data-bl-sidebar-toggle] { display: none; }
@media (max-width: ${SIDEBAR_COLLAPSE_MAX}px) {
  ${ROOT} ${SIDEBAR} > [data-slot="sidebar-gap"] { width: 0 !important; }
  ${ROOT} ${SIDEBAR} > [data-slot="sidebar-container"] {
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform 180ms ease, visibility 0s linear 180ms;
  }
  ${ROOT}.${SIDEBAR_OPEN_CLASS} ${SIDEBAR} > [data-slot="sidebar-container"] {
    transform: none;
    visibility: visible;
    transition: transform 180ms ease;
    box-shadow: 0 16px 48px oklch(0 0 0 / 0.28);
  }
  ${ROOT}:has(${SIDEBAR}) [data-bl-sidebar-toggle] { display: inline-flex; }
}
@media (prefers-reduced-motion: reduce) {
  ${ROOT} ${SIDEBAR} > [data-slot="sidebar-container"] { transition: none !important; }
}
`;

/** Mount: add the root class and the rules. Returns the cleanup for unmount. */
export function installSidebarCollapse(doc: Document = document): () => void {
  const root = doc.documentElement;
  root.classList.add(APP_ACTIVE_CLASS);
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = SIDEBAR_COLLAPSE_CSS;
    (doc.head || root).appendChild(style);
  }
  return () => {
    root.classList.remove(APP_ACTIVE_CLASS, SIDEBAR_OPEN_CLASS);
    doc.getElementById(STYLE_ID)?.remove();
  };
}

export function isAppSidebarOpen(doc: Document = document): boolean {
  return doc.documentElement.classList.contains(SIDEBAR_OPEN_CLASS);
}

/** Show or hide the overlaid app sidebar (narrow windows only; a no-op look elsewhere). */
export function setAppSidebarOpen(open: boolean, doc: Document = document): void {
  doc.documentElement.classList.toggle(SIDEBAR_OPEN_CLASS, open);
}

/**
 * While the overlay is open: a press outside the sidebar (and outside the
 * toggle) or Escape closes it. Returns the cleanup.
 */
export function watchSidebarDismiss(doc: Document = document): () => void {
  const onDown = (e: PointerEvent) => {
    if (!isAppSidebarOpen(doc)) return;
    const target = e.target as Element | null;
    if (target?.closest?.('[data-slot="sidebar-container"], [data-bl-sidebar-toggle]')) return;
    setAppSidebarOpen(false, doc);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isAppSidebarOpen(doc)) setAppSidebarOpen(false, doc);
  };
  doc.addEventListener('pointerdown', onDown, true);
  doc.addEventListener('keydown', onKey, true);
  return () => {
    doc.removeEventListener('pointerdown', onDown, true);
    doc.removeEventListener('keydown', onKey, true);
  };
}
