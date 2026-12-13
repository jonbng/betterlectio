// Reading notification state from storage. Kept free of the engine's fetch
// and parser imports so the toolbar popup and the background badge can use it
// without bundling them.

import {
  CATEGORY_SOURCE,
  DEFAULT_NOTIFY_SETTINGS,
  DEFAULT_POLL_STATE,
  DEFAULT_QUIET_HOURS,
  NOTIFY_CATEGORIES,
  OPT_IN_CATEGORIES,
  STORAGE_KEYS,
  type LectioContext,
  type NotifySettings,
  type PollState,
  type Snapshot,
} from './types';

export interface KeyValueStore {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface StoredState {
  settings: NotifySettings;
  context: LectioContext | null;
  state: PollState;
  snapshot: Snapshot | null;
}

export async function loadState(kv: KeyValueStore): Promise<StoredState> {
  const raw = await kv.get([STORAGE_KEYS.settings, STORAGE_KEYS.context, STORAGE_KEYS.state, STORAGE_KEYS.snapshot]);
  const settings = raw[STORAGE_KEYS.settings] as Partial<NotifySettings> | undefined;
  const types = { ...DEFAULT_NOTIFY_SETTINGS.types, ...settings?.types };
  // v1 stored only per-source switches: a source turned off seeds all of its
  // categories off, so upgrading never turns anything back on.
  const seeded = Object.fromEntries(
    NOTIFY_CATEGORIES.map((category) => [
      category,
      !OPT_IN_CATEGORIES.has(category) && types[CATEGORY_SOURCE[category]] !== false,
    ]),
  ) as NotifySettings['categories'];
  // v3 split "back on the schedule" out of `changed`: inherit that switch so
  // a student who turned schedule changes off is not notified again.
  const storedCategories = settings?.categories as Partial<NotifySettings['categories']> | undefined;
  if (storedCategories && storedCategories.reinstated === undefined && storedCategories.changed !== undefined) {
    seeded.reinstated = storedCategories.changed;
  }
  return {
    settings: {
      ...DEFAULT_NOTIFY_SETTINGS,
      ...settings,
      types,
      categories: { ...seeded, ...settings?.categories },
      quietHours: { ...DEFAULT_QUIET_HOURS, ...settings?.quietHours },
    },
    context: (raw[STORAGE_KEYS.context] as LectioContext | undefined) ?? null,
    state: { ...DEFAULT_POLL_STATE, ...(raw[STORAGE_KEYS.state] as Partial<PollState> | undefined) },
    snapshot: (raw[STORAGE_KEYS.snapshot] as Snapshot | undefined) ?? null,
  };
}
