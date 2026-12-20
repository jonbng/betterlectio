/**
 * The floating feedback button steps aside while a modal or one of our sheets
 * is on screen: it sat on top of the assignment sheet's footer buttons (its
 * z-index is the page's highest) and covered them on phones.
 *
 * "Open" = a modal dialog (`[role=dialog|alertdialog][aria-modal=true]`) or a
 * shadcn sheet/dialog/drawer content element that is not inside a hidden,
 * inert or closing subtree. The feedback panel itself (`aria-modal=false`)
 * and anything inside `ignore` never count.
 */
export const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"][aria-modal="true"]',
  '[data-slot="sheet-content"]',
  '[data-slot="dialog-content"]',
  '[data-slot="drawer-content"]',
].join(',');

const HIDDEN_ANCESTOR = '[hidden],[inert],[aria-hidden="true"],[data-state="closed"]';

export function isBlockingOverlayOpen(root: ParentNode, ignore?: Element | null): boolean {
  const candidates = root.querySelectorAll(BLOCKING_OVERLAY_SELECTOR);
  for (const el of Array.from(candidates)) {
    if (ignore && ignore.contains(el)) continue;
    if (el.closest(HIDDEN_ANCESTOR)) continue;
    return true;
  }
  return false;
}

/** Attributes whose change can open or close an overlay without adding nodes. */
export const OVERLAY_ATTRIBUTE_FILTER = ['role', 'aria-modal', 'data-state', 'hidden', 'inert', 'aria-hidden', 'data-slot'];
