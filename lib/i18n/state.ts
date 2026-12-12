import { updateSetting } from '@/lib/settings-storage';
import { isSupportedLocale, type LocaleCode } from './locales';
import { resolveInitialLocale } from './resolve';
import { isDictionaryLoaded, loadDictionary } from './dictionaries';

export const LOCALE_CHANGED_EVENT = 'betterlectio:locale-changed';

let currentLocale: LocaleCode | null = null;

export function getLocale(): LocaleCode {
  if (currentLocale === null) {
    currentLocale = resolveInitialLocale();
  }
  return currentLocale;
}

export function setLocale(next: LocaleCode): void {
  if (!isSupportedLocale(next)) return;
  if (currentLocale === next) return;
  currentLocale = next;

  try {
    updateSetting('interface', 'language', next);
  } catch (err) {
    console.error('[BetterLectio i18n] failed to persist locale', err);
  }

  const announce = () => {
    if (currentLocale !== next) return; // superseded by a later switch
    try {
      window.dispatchEvent(new CustomEvent<LocaleCode>(LOCALE_CHANGED_EVENT, { detail: next }));
    } catch {
      // window or CustomEvent unavailable — providers won't react, but storage is updated
    }
  };

  if (isDictionaryLoaded(next)) {
    announce();
  } else {
    // Non-default dictionaries are fetched on demand; re-render once it is here.
    void loadDictionary(next).finally(announce);
  }
}

/**
 * Make sure the active locale's dictionary is available before the first
 * render. A no-op for the bundled default locale.
 */
export async function ensureActiveLocaleLoaded(): Promise<void> {
  try {
    const locale = getLocale();
    if (!isDictionaryLoaded(locale)) await loadDictionary(locale);
  } catch {
    // Fall back to the default locale.
  }
}
