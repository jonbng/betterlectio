import { describe, expect, test } from 'bun:test';
import { DOMParser } from 'linkedom';
import { isBlockingOverlayOpen } from './feedback-fab-visibility';

function page(body: string): Document {
  return new DOMParser().parseFromString(`<!doctype html><html><body>${body}</body></html>`, 'text/html') as unknown as Document;
}

const WIDGET = '<div data-bl-feedback-widget><div id="bl-feedback-panel" role="dialog" aria-modal="false"></div><button>Feedback</button></div>';

describe('isBlockingOverlayOpen (feedback button visibility)', () => {
  test('nothing open: the button shows', () => {
    const doc = page(`<main>Skema</main>${WIDGET}`);
    expect(isBlockingOverlayOpen(doc, doc.querySelector('[data-bl-feedback-widget]'))).toBe(false);
  });

  test('a modal dialog hides it (assignment sheet, lesson overlay)', () => {
    const doc = page(`<div class="fixed"><div role="dialog" aria-modal="true" aria-label="Opgave"></div></div>${WIDGET}`);
    expect(isBlockingOverlayOpen(doc, doc.querySelector('[data-bl-feedback-widget]'))).toBe(true);
  });

  test('an alertdialog and shadcn sheets/dialogs/drawers hide it', () => {
    for (const html of [
      '<div role="alertdialog" aria-modal="true"></div>',
      '<div data-slot="sheet-content" data-state="open"></div>',
      '<div data-slot="dialog-content" role="dialog"></div>',
      '<div data-slot="drawer-content"></div>',
    ]) {
      const doc = page(html + WIDGET);
      expect(isBlockingOverlayOpen(doc, doc.querySelector('[data-bl-feedback-widget]'))).toBe(true);
    }
  });

  test('its own panel, non-modal dialogs and closed or hidden overlays do not', () => {
    const doc = page(`
      <div role="dialog" aria-label="Rundvisning"></div>
      <div role="dialog" aria-modal="false"></div>
      <div data-state="closed"><div data-slot="sheet-content"></div></div>
      <div hidden><div role="dialog" aria-modal="true"></div></div>
      <div aria-hidden="true"><div role="dialog" aria-modal="true"></div></div>
      ${WIDGET}`);
    expect(isBlockingOverlayOpen(doc, doc.querySelector('[data-bl-feedback-widget]'))).toBe(false);
  });
});
