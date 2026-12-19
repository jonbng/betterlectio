import { describe, expect, test } from 'bun:test';
import {
  POPUP_OPEN_SETTINGS_ACTION,
  POPUP_PING_ACTION,
  findLectioTab,
  isLectioUrl,
  openInLectio,
  openSettingsInLectio,
  rankTabs,
  type TabLike,
  type TabsApi,
} from './tabs';

const LECTIO = 'https://www.lectio.dk/lectio/94/forside.aspx';
const HOME = 'https://www.lectio.dk/lectio/94/forside.aspx';

/**
 * Fake browser: `pages` maps tab id → the URL our content script would report
 * (absent = no content script there, so sendMessage rejects like Chrome does).
 */
function fakeApi(tabs: TabLike[], pages: Record<number, string>, currentWindowId = 1) {
  const calls: string[] = [];
  const api: TabsApi = {
    query: async () => tabs,
    currentWindowId: async () => currentWindowId,
    async sendMessage(tabId, message) {
      const action = (message as { action: string }).action;
      calls.push(`send:${tabId}:${action}${(message as { section?: string }).section ? `:${(message as { section?: string }).section}` : ''}`);
      if (!(tabId in pages)) throw new Error('Could not establish connection. Receiving end does not exist.');
      if (action === POPUP_PING_ACTION) return { ok: true, href: pages[tabId] };
      return { ok: true };
    },
    async update(tabId, props) {
      calls.push(`update:${tabId}${props.url ? `:${props.url}` : ''}`);
    },
    async create(props) {
      calls.push(`create:${props.url}`);
    },
    async focusWindow(windowId) {
      calls.push(`focus:${windowId}`);
    },
  };
  return { api, calls };
}

describe('isLectioUrl', () => {
  test('accepts only https lectio.dk pages', () => {
    expect(isLectioUrl(LECTIO)).toBe(true);
    expect(isLectioUrl('https://lectio.dk/')).toBe(true);
    expect(isLectioUrl('http://www.lectio.dk/')).toBe(false);
    expect(isLectioUrl('https://www.lectio.dk.evil.example/')).toBe(false);
    expect(isLectioUrl('https://example.com/?lectio.dk')).toBe(false);
    expect(isLectioUrl(undefined)).toBe(false);
    expect(isLectioUrl('not a url')).toBe(false);
  });
});

describe('rankTabs', () => {
  test('prefers the active tab in this window, then this window, then recency; skips discarded and non-Lectio tabs', () => {
    const ranked = rankTabs([
      { id: 1, windowId: 2, lastAccessed: 900 },
      { id: 2, windowId: 1, lastAccessed: 100 },
      { id: 3, windowId: 1, active: true, lastAccessed: 50 },
      { id: 4, windowId: 1, discarded: true },
      { id: 5, windowId: 1, url: 'https://example.com/' },
      { windowId: 1 },
    ], 1);
    expect(ranked.map((tab) => tab.id)).toEqual([3, 2, 1]);
  });
});

describe('findLectioTab', () => {
  test('finds the tab whose content script answers, without reading tab URLs', async () => {
    const { api } = fakeApi([{ id: 1, windowId: 1, active: true }, { id: 2, windowId: 1 }], { 2: LECTIO });
    const found = await findLectioTab(api);
    expect(found?.tab.id).toBe(2);
    expect(found?.href).toBe(LECTIO);
  });

  test('ignores answers that are not a Lectio page', async () => {
    const { api } = fakeApi([{ id: 1, windowId: 1 }], { 1: 'https://example.com/' });
    expect(await findLectioTab(api)).toBeNull();
  });

  test('is null when listing tabs fails', async () => {
    const { api } = fakeApi([], {});
    api.query = async () => { throw new Error('nope'); };
    expect(await findLectioTab(api)).toBeNull();
  });
});

describe('openInLectio', () => {
  test('reuses an open Lectio tab and navigates it to the page', async () => {
    const { api, calls } = fakeApi([{ id: 7, windowId: 3 }], { 7: LECTIO });
    const messages = 'https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-70';
    expect(await openInLectio(api, messages, HOME)).toBe('reused');
    expect(calls).toContain(`update:7:${messages}`);
    expect(calls).toContain('focus:3');
    expect(calls.some((call) => call.startsWith('create:'))).toBe(false);
  });

  test('does not reload a tab that already shows the page', async () => {
    const { api, calls } = fakeApi([{ id: 7, windowId: 1 }], { 7: LECTIO });
    await openInLectio(api, LECTIO, HOME);
    expect(calls).toContain('update:7');
  });

  test('null only brings Lectio to the front', async () => {
    const { api, calls } = fakeApi([{ id: 7, windowId: 1 }], { 7: 'https://www.lectio.dk/lectio/94/SkemaNy.aspx' });
    await openInLectio(api, null, HOME);
    expect(calls).toContain('update:7');
  });

  test('opens a new tab when no Lectio tab answers', async () => {
    const { api, calls } = fakeApi([{ id: 1, windowId: 1 }], {});
    expect(await openInLectio(api, null, HOME)).toBe('created');
    expect(calls).toContain(`create:${HOME}`);
  });

  test('never navigates to a non-Lectio URL', async () => {
    const { api, calls } = fakeApi([], {});
    await openInLectio(api, 'https://example.com/phish', HOME);
    expect(calls).toEqual([`create:${HOME}`]);
  });
});

describe('openSettingsInLectio', () => {
  test('asks the open Lectio tab to open settings at a section', async () => {
    const { api, calls } = fakeApi([{ id: 4, windowId: 1 }], { 4: LECTIO });
    expect(await openSettingsInLectio(api, HOME, 'notifications')).toBe('reused');
    expect(calls).toContain(`send:4:${POPUP_OPEN_SETTINGS_ACTION}:notifications`);
  });

  test('sends the open-settings message before switching tab or window (the switch closes the popup)', async () => {
    const { api, calls } = fakeApi([{ id: 4, windowId: 2 }], { 4: LECTIO });
    expect(await openSettingsInLectio(api, HOME, 'notifications')).toBe('reused');
    const after = calls.filter((call) => !call.startsWith(`send:4:${POPUP_PING_ACTION}`));
    expect(after).toEqual([`send:4:${POPUP_OPEN_SETTINGS_ACTION}:notifications`, 'update:4', 'focus:2']);
  });

  test('stops at the first tab or window switch, like a closing popup, with settings already asked for', async () => {
    const { api, calls } = fakeApi([{ id: 4, windowId: 2 }], { 4: LECTIO });
    let popupOpen = true;
    const guarded: TabsApi = {
      ...api,
      async sendMessage(tabId, message) {
        if (!popupOpen) throw new Error('popup closed');
        return api.sendMessage(tabId, message);
      },
      async update(tabId, props) {
        if (!popupOpen) throw new Error('popup closed');
        await api.update(tabId, props);
        popupOpen = false;
      },
    };
    await openSettingsInLectio(guarded, HOME, 'notifications').catch(() => {});
    expect(calls).toContain(`send:4:${POPUP_OPEN_SETTINGS_ACTION}:notifications`);
  });

  test('opens a new tab when the open-settings message fails, without switching to the old tab', async () => {
    const { api, calls } = fakeApi([{ id: 4, windowId: 1 }], { 4: LECTIO });
    const failing: TabsApi = {
      ...api,
      async sendMessage(tabId, message) {
        if ((message as { action: string }).action === POPUP_OPEN_SETTINGS_ACTION) throw new Error('Receiving end does not exist.');
        return api.sendMessage(tabId, message);
      },
    };
    expect(await openSettingsInLectio(failing, HOME, 'notifications')).toBe('created');
    expect(calls).not.toContain('update:4');
    expect(calls).toContain(`create:${HOME}`);
  });

  test('falls back to opening Lectio', async () => {
    const { api, calls } = fakeApi([], {});
    expect(await openSettingsInLectio(api, HOME)).toBe('created');
    expect(calls).toEqual([`create:${HOME}`]);
  });
});
