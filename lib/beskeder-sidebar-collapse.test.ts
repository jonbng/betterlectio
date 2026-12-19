import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  APP_ACTIVE_CLASS,
  SIDEBAR_COLLAPSE_CSS,
  SIDEBAR_COLLAPSE_MAX,
  SIDEBAR_OPEN_CLASS,
  installSidebarCollapse,
  isAppSidebarOpen,
  setAppSidebarOpen,
  watchSidebarDismiss,
} from './beskeder-sidebar-collapse';

function makeDoc() {
  const win = parseHTML('<!doctype html><html><head></head><body></body></html>');
  const doc = win.document as unknown as Document;
  doc.body.innerHTML = `
    <div data-slot="sidebar-wrapper"><div data-slot="sidebar"><div data-slot="sidebar-gap"></div>
      <div data-slot="sidebar-container"><a id="nav">Skema</a></div></div>
      <main><button data-bl-sidebar-toggle id="toggle"></button><p id="outside">x</p></main>
    </div>`;
  return { win, doc };
}

describe('Beskeder app sidebar collapse (narrow windows)', () => {
  test('the rules only apply under the narrow media query and only while the app class is on <html>', () => {
    expect(SIDEBAR_COLLAPSE_CSS).toContain(`@media (max-width: ${SIDEBAR_COLLAPSE_MAX}px)`);
    expect(SIDEBAR_COLLAPSE_CSS).toContain(`html.${APP_ACTIVE_CLASS} [data-slot="sidebar-wrapper"] > [data-slot="sidebar"] > [data-slot="sidebar-gap"]`);
    // The toggle is hidden by default and only shown with the sidebar layout.
    expect(SIDEBAR_COLLAPSE_CSS).toContain('[data-bl-sidebar-toggle] { display: none; }');
    expect(SIDEBAR_COLLAPSE_CSS).toContain(`html.${APP_ACTIVE_CLASS}:has([data-slot="sidebar-wrapper"]`);
  });

  test('install adds the class and one style element; cleanup removes both', () => {
    const { doc } = makeDoc();
    const cleanup = installSidebarCollapse(doc);
    installSidebarCollapse(doc);
    expect(doc.documentElement.classList.contains(APP_ACTIVE_CLASS)).toBe(true);
    expect(doc.querySelectorAll('#bl-beskeder-sidebar-collapse')).toHaveLength(1);
    setAppSidebarOpen(true, doc);
    cleanup();
    expect(doc.documentElement.classList.contains(APP_ACTIVE_CLASS)).toBe(false);
    expect(doc.documentElement.classList.contains(SIDEBAR_OPEN_CLASS)).toBe(false);
    expect(doc.getElementById('bl-beskeder-sidebar-collapse')).toBeNull();
  });

  test('a press outside or Escape closes the overlay; a press inside the sidebar or on the toggle does not', () => {
    const { win, doc } = makeDoc();
    const stop = watchSidebarDismiss(doc);
    const press = (id: string) => doc.getElementById(id)!.dispatchEvent(new win.Event('pointerdown', { bubbles: true }) as unknown as Event);
    setAppSidebarOpen(true, doc);
    press('nav');
    press('toggle');
    expect(isAppSidebarOpen(doc)).toBe(true);
    press('outside');
    expect(isAppSidebarOpen(doc)).toBe(false);
    setAppSidebarOpen(true, doc);
    const esc = new win.Event('keydown') as unknown as Event;
    Object.defineProperty(esc, 'key', { value: 'Escape' });
    doc.dispatchEvent(esc);
    expect(isAppSidebarOpen(doc)).toBe(false);
    stop();
  });
});
