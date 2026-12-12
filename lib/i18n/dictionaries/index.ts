import { browser } from 'wxt/browser';
import { DEFAULT_LOCALE, type LocaleCode } from '../locales';
import type { DaDictionary } from './da';
import { da } from './da';
import { DICTIONARY_MESSAGE_TYPE, fetchDictionaryAsset } from './asset';

export { DICTIONARY_MESSAGE_TYPE, dictionaryAssetPath, fetchDictionaryAsset } from './asset';

/**
 * Only the default (and fallback) dictionary is bundled. Other locales are
 * emitted at build time as `assets/i18n/<code>.json` (see the
 * `build:publicAssets` hook in wxt.config.ts; `assets/*` is already
 * web-accessible) and fetched once per page, before first render, only when
 * that locale is active. This keeps ~46 KB of strings per extra locale out
 * of the content scripts that are re-parsed on every Lectio navigation.
 */
export const DICTIONARY_LOADED_EVENT = 'betterlectio:dictionary-loaded';

const loaded: Partial<Record<LocaleCode, DaDictionary>> = { [DEFAULT_LOCALE]: da };
const inflight = new Map<LocaleCode, Promise<boolean>>();

export function getDictionary(locale: LocaleCode): DaDictionary | undefined {
  return loaded[locale];
}

export function isDictionaryLoaded(locale: LocaleCode): boolean {
  return loaded[locale] !== undefined;
}

/** Register a dictionary directly (tests, or a caller that already has it). */
export function registerDictionary(locale: LocaleCode, dictionary: DaDictionary): void {
  loaded[locale] = dictionary;
}

/** Fetch and register a non-bundled dictionary. Resolves false on failure (callers fall back to `da`). */
export function loadDictionary(locale: LocaleCode): Promise<boolean> {
  if (loaded[locale]) return Promise.resolve(true);
  const existing = inflight.get(locale);
  if (existing) return existing;

  const pending = (async () => {
    try {
      let dictionary: DaDictionary | null = null;
      try {
        dictionary = await fetchDictionaryAsset(locale);
      } catch (directError) {
        // A page CSP could block the content-script fetch in some browsers;
        // the background can always read its own package.
        const relayed = (await browser.runtime.sendMessage({
          type: DICTIONARY_MESSAGE_TYPE,
          locale,
        })) as { ok?: boolean; dictionary?: DaDictionary } | undefined;
        if (!relayed?.ok || !relayed.dictionary) throw directError;
        dictionary = relayed.dictionary;
      }
      if (!dictionary || typeof dictionary !== 'object') throw new Error('Invalid dictionary');
      loaded[locale] = dictionary;
      try {
        window.dispatchEvent(new CustomEvent<LocaleCode>(DICTIONARY_LOADED_EVENT, { detail: locale }));
      } catch {
        // No window (non-page context) — nothing to re-render.
      }
      return true;
    } catch (err) {
      console.warn(`[BetterLectio i18n] could not load "${locale}" dictionary, using ${DEFAULT_LOCALE}`, err);
      return false;
    } finally {
      inflight.delete(locale);
    }
  })();
  inflight.set(locale, pending);
  return pending;
}
