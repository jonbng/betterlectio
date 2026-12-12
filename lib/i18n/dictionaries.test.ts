import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mock } from 'bun:test';
import { en } from './dictionaries/en';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from './locales';

// Fake extension runtime (wxt/browser may already be cached by other files).
let fetchFails = false;
const relayed: unknown[] = [];
const fakeBrowser = {
  runtime: {
    id: 'test-extension',
    getURL: (path: string) => `chrome-extension://test-extension${path}`,
    sendMessage: async (message: { locale: string }) => {
      relayed.push(message);
      return { ok: true, dictionary: JSON.parse(JSON.stringify(en)) };
    },
  },
};
mock.module('wxt/browser', () => ({ browser: fakeBrowser }));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => {
  if (fetchFails) throw new TypeError('Failed to fetch');
  assert.equal(url, 'chrome-extension://test-extension/assets/i18n/en.json');
  return new Response(JSON.stringify(en), { status: 200 });
}) as typeof fetch;

const { makeT } = await import('./t');
const { isDictionaryLoaded, loadDictionary, registerDictionary } = await import('./dictionaries');

test('only the default locale needs no asset (wxt.config emits the rest)', () => {
  assert.deepEqual(SUPPORTED_LOCALES.filter((l) => l !== DEFAULT_LOCALE), ['en']);
  assert.equal(isDictionaryLoaded('da'), true);
});

test('an unloaded locale silently falls back to Danish, then switches once loaded', async () => {
  assert.equal(isDictionaryLoaded('en'), false);
  assert.equal(makeT('en')('settings.closeLabel'), 'Luk');
  assert.equal(await loadDictionary('en'), true);
  assert.equal(makeT('en')('settings.closeLabel'), 'Close');
});

test('falls back to the background relay when the direct fetch fails', async () => {
  registerDictionary('en', undefined as never);
  fetchFails = true;
  relayed.length = 0;
  assert.equal(await loadDictionary('en'), true);
  assert.equal(relayed.length, 1);
  assert.equal(makeT('en')('settings.closeLabel'), 'Close');
  fetchFails = false;
  globalThis.fetch = realFetch;
});
