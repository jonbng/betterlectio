import { isRemoteNative } from './remote-config';

/**
 * Per-action kill-switch keys for Beskeder (remote config, read with
 * `isRemoteNative`; school- and version-scoped rules work as for pages).
 * A killed action shows a "Skriv i Lectio" fallback instead of the control.
 * `beskeder-spa` falls back to one Lectio page load per state; folder
 * switches and compose stay plain GETs.
 */
export const BESKEDER_ACTION_KEYS = [
  'beskeder-send',
  'beskeder-reply',
  'beskeder-attach',
  'beskeder-edit',
  'beskeder-reactions',
  'beskeder-spa',
] as const;

export type BeskederActionKey = (typeof BESKEDER_ACTION_KEYS)[number];

export type BeskederKills = Record<BeskederActionKey, boolean>;

export function readBeskederKills(check: (key: string) => boolean = isRemoteNative): BeskederKills {
  const out = {} as BeskederKills;
  for (const key of BESKEDER_ACTION_KEYS) {
    try {
      out[key] = check(key);
    } catch {
      out[key] = false;
    }
  }
  return out;
}
