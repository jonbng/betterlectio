// Content-side access to notification state in `browser.storage.local`
// (existing `storage` permission). Every call tolerates an invalidated
// extension context (after an update, old content scripts lose the runtime).

import { browser } from 'wxt/browser';
import type { KeyValueStore } from './engine';
import { loadState } from './engine';
import {
  STORAGE_KEYS,
  type FeedEntry,
  type NotifySettings,
  type NotifyType,
  type PollState,
  type PromptState,
} from './types';

export const extensionKV: KeyValueStore = {
  async get(keys) {
    return (await browser.storage.local.get(keys)) as Record<string, unknown>;
  },
  async set(items) {
    await browser.storage.local.set(items);
  },
};

export interface NotifyUiState {
  settings: NotifySettings;
  state: PollState;
  feed: FeedEntry[];
  prompt: PromptState;
}

export async function readUiState(): Promise<NotifyUiState> {
  const [{ settings, state }, raw] = await Promise.all([
    loadState(extensionKV),
    extensionKV.get([STORAGE_KEYS.feed, STORAGE_KEYS.prompt]),
  ]);
  return {
    settings,
    state,
    feed: (raw[STORAGE_KEYS.feed] as FeedEntry[] | undefined) ?? [],
    prompt: (raw[STORAGE_KEYS.prompt] as PromptState | undefined) ?? {},
  };
}

export async function updateSettings(patch: Partial<Omit<NotifySettings, 'types'>> & { types?: Partial<Record<NotifyType, boolean>> }): Promise<NotifySettings> {
  const { settings } = await loadState(extensionKV);
  const next: NotifySettings = {
    ...settings,
    ...patch,
    types: { ...settings.types, ...patch.types },
  };
  await extensionKV.set({ [STORAGE_KEYS.settings]: next });
  return next;
}

export async function setPromptState(prompt: PromptState): Promise<void> {
  const raw = await extensionKV.get([STORAGE_KEYS.prompt]);
  await extensionKV.set({ [STORAGE_KEYS.prompt]: { ...(raw[STORAGE_KEYS.prompt] as PromptState | undefined), ...prompt } });
}

export async function markFeedRead(ids?: string[]): Promise<void> {
  const raw = await extensionKV.get([STORAGE_KEYS.feed]);
  const feed = (raw[STORAGE_KEYS.feed] as FeedEntry[] | undefined) ?? [];
  const target = ids ? new Set(ids) : null;
  await extensionKV.set({
    [STORAGE_KEYS.feed]: feed.map((entry) => (!target || target.has(entry.id) ? { ...entry, read: true } : entry)),
  });
}

/** Subscribe to any notification-state change from any tab. Returns an unsubscribe. */
export function onNotifyStorageChange(listener: (changedKeys: string[]) => void): () => void {
  const keys = new Set<string>(Object.values(STORAGE_KEYS));
  const handler = (changes: Record<string, unknown>, area: string) => {
    if (area !== 'local') return;
    const changed = Object.keys(changes).filter((key) => keys.has(key));
    if (changed.length) listener(changed);
  };
  try {
    browser.storage.onChanged.addListener(handler);
  } catch {
    return () => {};
  }
  return () => {
    try {
      browser.storage.onChanged.removeListener(handler);
    } catch {
      /* context invalidated */
    }
  };
}
