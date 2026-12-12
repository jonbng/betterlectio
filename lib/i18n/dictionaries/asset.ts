import { browser } from 'wxt/browser';
import type { LocaleCode } from '../locales';
import type { DaDictionary } from './da';

// Kept apart from ./index so the background can serve dictionaries without
// bundling the default dictionary itself.

export function dictionaryAssetPath(locale: LocaleCode): string {
  return `/assets/i18n/${locale}.json`;
}

/** Background relay for when a content-script fetch of the asset fails. */
export const DICTIONARY_MESSAGE_TYPE = 'bl-i18n:dictionary';

/** Fetch a packaged dictionary asset (works in content scripts and the background). */
export async function fetchDictionaryAsset(locale: LocaleCode): Promise<DaDictionary> {
  const url = (browser.runtime.getURL as (path: string) => string)(dictionaryAssetPath(locale));
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as DaDictionary;
}
