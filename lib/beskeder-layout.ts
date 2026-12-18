/**
 * Beskeder shell breakpoints, by the shell's own container width (not the
 * viewport: the app sidebar takes 255 px of the window).
 *
 * - ≥ 1100 px: folder rail + list + conversation.
 * - 720–1099 px: list (300 px) + conversation; folders are a dropdown in the
 *   list header.
 * - < 720 px: one pane at a time, with "← Beskeder" back to the list.
 *
 * ChatShell's Tailwind container classes use the same numbers; keep them in
 * sync with these constants.
 */
export const RAIL_MIN_WIDTH = 1100;
export const LIST_MIN_WIDTH = 720;
export const NARROW_LIST_WIDTH = 300;

export type ChatPaneMode = 'list' | 'thread' | 'compose';

export interface ChatPanes {
  rail: boolean;
  list: boolean;
  main: boolean;
  /** Folders as a dropdown in the list header (rail hidden). */
  folderMenu: boolean;
  /** "← Beskeder" in the conversation header (list hidden). */
  backToList: boolean;
  /** List pane width in px when shown next to the conversation. */
  listWidth: number | null;
}

export function chatPanes(width: number, mode: ChatPaneMode): ChatPanes {
  const rail = width >= RAIL_MIN_WIDTH;
  const twoPane = width >= LIST_MIN_WIDTH;
  if (twoPane) {
    return {
      rail,
      list: true,
      main: true,
      folderMenu: !rail,
      backToList: false,
      listWidth: width >= 1320 ? 372 : rail ? 340 : NARROW_LIST_WIDTH,
    };
  }
  const showList = mode === 'list';
  return {
    rail: false,
    list: showList,
    main: !showList,
    folderMenu: true,
    backToList: !showList,
    listWidth: null,
  };
}
