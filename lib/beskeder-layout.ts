/**
 * Beskeder shell breakpoints, by the shell's own container width (not the
 * viewport: the app sidebar takes 255 px of the window).
 *
 * - ≥ 1100 px: folder rail (240 px, one line per folder name) + list (380 px,
 *   420 px from 1140, 440 px from 1320) + conversation (≥ 480 px). A 1440 px
 *   window (≈ 1152 px shell) gets 240 + 420 + 492.
 * - 720–1099 px: list (300 px, 330 px from 860) + conversation; folders are a
 *   dropdown in the list header.
 * - < 720 px: one pane at a time, with "← Beskeder" back to the list.
 *
 * ChatShell's Tailwind container classes use the same numbers; keep them in
 * sync with these constants.
 */
export const RAIL_MIN_WIDTH = 1100;
export const LIST_MIN_WIDTH = 720;
export const NARROW_LIST_WIDTH = 300;
export const RAIL_WIDTH = 240;

/** List pane width next to the conversation (wide enough for "2 ulæste · 46 tråde" and full names). */
export function listPaneWidth(width: number): number {
  if (width >= 1320) return 440;
  if (width >= 1140) return 420;
  if (width >= RAIL_MIN_WIDTH) return 380;
  if (width >= 860) return 330;
  return NARROW_LIST_WIDTH;
}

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
      listWidth: listPaneWidth(width),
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
