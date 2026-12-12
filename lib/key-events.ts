/**
 * Element BetterLectio UI should attach bubble-phase keyboard listeners to.
 *
 * content.tsx stops key-event propagation at <body> so Lectio's Combokeys
 * shortcuts (bound on <html>) never fire inside our UI. That also hides key
 * events from bubble-phase listeners on `document`/`window`, so ours live on
 * <body> itself: listeners on the same node still run after stopPropagation,
 * and ordering relative to inner handlers is unchanged.
 */
export function keyEventRoot(): HTMLElement {
  return document.body ?? document.documentElement;
}
