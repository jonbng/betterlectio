// Keyboard labels that match the student's OS: Mac users see ⌘ / ⌥, everyone
// else Ctrl / Alt (feedback c2836562: Windows showed ⌘K). Pure and cheap, so
// render code can call it directly; tests stub `navigator`.

type NavigatorLike = {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string } | null;
};

function currentNavigator(): NavigatorLike | null {
  return typeof navigator === 'undefined' ? null : (navigator as NavigatorLike);
}

/** True on macOS (and iPadOS/iOS, whose hardware keyboards use ⌘ too). */
export function isMac(nav: NavigatorLike | null = currentNavigator()): boolean {
  if (!nav) return false;
  const platform = nav.userAgentData?.platform || nav.platform || '';
  if (platform) return /mac|iphone|ipad|ipod/i.test(platform);
  return /mac os x|macintosh|iphone|ipad/i.test(nav.userAgent ?? '');
}

/** '⌘' on Mac, 'Ctrl' elsewhere. */
export function modKeyLabel(nav?: NavigatorLike | null): string {
  return isMac(nav === undefined ? currentNavigator() : nav) ? '⌘' : 'Ctrl';
}

/** '⌥' on Mac, 'Alt' elsewhere. */
export function altKeyLabel(nav?: NavigatorLike | null): string {
  return isMac(nav === undefined ? currentNavigator() : nav) ? '⌥' : 'Alt';
}

export type ShortcutKey = 'mod' | 'alt' | 'shift' | (string & {});

const MAC_SYMBOLS: Record<string, string> = { mod: '⌘', alt: '⌥', shift: '⇧' };
const OTHER_LABELS: Record<string, string> = { mod: 'Ctrl', alt: 'Alt', shift: 'Shift' };

/**
 * `formatShortcut(['mod', 'K'])` → '⌘K' on Mac (symbols run together, the
 * native convention) and 'Ctrl K' elsewhere (words separated by a space).
 */
export function formatShortcut(keys: readonly ShortcutKey[], nav?: NavigatorLike | null): string {
  const mac = isMac(nav === undefined ? currentNavigator() : nav);
  const parts = keys.map((key) => {
    const lower = key.toLowerCase();
    if (mac && MAC_SYMBOLS[lower]) return MAC_SYMBOLS[lower];
    if (!mac && OTHER_LABELS[lower]) return OTHER_LABELS[lower];
    return key.length === 1 ? key.toUpperCase() : key;
  });
  return parts.join(mac ? '' : ' ');
}
