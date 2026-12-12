/**
 * Background-only PostHog SDK owner. Imported by entrypoints/background.ts
 * only, so posthog-node (+ @posthog/core) stays out of every content-script
 * bundle. Content scripts forward their already-gated, sanitised calls here
 * through `bl-ph:call` messages (lib/posthog-wire.ts).
 */
import { PostHog } from 'posthog-node';
import type { PostHogSink } from './posthog';
import {
  POSTHOG_MESSAGE_TYPE,
  decodeError,
  type PostHogWireCall,
} from './posthog-wire';

const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY as string;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST as string;

let _client: PostHog | null = null;

function getClient(): PostHog {
  if (_client) return _client;
  _client = new PostHog(POSTHOG_KEY, {
    host: POSTHOG_HOST,
    // Keep request volume down while still flushing quickly in short-lived
    // extension contexts.
    flushAt: 3,
    flushInterval: 5000,
  });
  return _client;
}

/** Sink used by lib/posthog.ts inside the background context. */
export function createNodeSink(): PostHogSink {
  return {
    capture(msg) {
      getClient().capture({
        distinctId: msg.distinctId,
        event: msg.event,
        properties: msg.properties,
        ...(msg.timestamp ? { timestamp: new Date(msg.timestamp) } : {}),
      });
    },
    identify(msg) {
      getClient().identify({ distinctId: msg.distinctId, properties: msg.properties });
    },
    captureException(error, distinctId, properties) {
      getClient().captureException(error, distinctId, properties);
    },
    async flush() {
      await getClient().flush();
    },
  };
}

const MAX_FORWARDED_CHUNK_IDS = 64;
let forwardedChunkIdCount = 0;

/**
 * posthog-cli injects `globalThis._posthogChunkIds[<stack>] = <chunkId>` into
 * every shipped JS file. Exception frames from a content script are parsed
 * here in the background, so merge the content bundle's entries in order for
 * its frames to keep resolving to the right source map.
 */
function mergeIds(globalKey: '_posthogChunkIds' | '_debugIds', ids: unknown): void {
  if (!ids || typeof ids !== 'object') return;
  const g = globalThis as unknown as Record<string, Record<string, string> | undefined>;
  const target = (g[globalKey] ??= {});
  for (const [key, value] of Object.entries(ids as Record<string, unknown>)) {
    if (typeof key !== 'string' || typeof value !== 'string') continue;
    if (target[key] === value) continue;
    if (forwardedChunkIdCount >= MAX_FORWARDED_CHUNK_IDS) return;
    target[key] = value;
    forwardedChunkIdCount += 1;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Apply one forwarded call. Gating already happened in the sender. */
export async function handlePostHogCall(sink: PostHogSink, call: PostHogWireCall): Promise<void> {
  switch (call?.op) {
    case 'capture':
      if (typeof call.distinctId !== 'string' || typeof call.event !== 'string') return;
      sink.capture({
        distinctId: call.distinctId,
        event: call.event,
        properties: isRecord(call.properties) ? call.properties : {},
        timestamp: typeof call.timestamp === 'string' ? call.timestamp : undefined,
      });
      return;
    case 'identify':
      if (typeof call.distinctId !== 'string') return;
      sink.identify({
        distinctId: call.distinctId,
        properties: isRecord(call.properties) ? call.properties : {},
      });
      return;
    case 'exception':
      if (typeof call.distinctId !== 'string') return;
      mergeIds('_posthogChunkIds', call.chunkIds);
      mergeIds('_debugIds', call.debugIds);
      sink.captureException(
        decodeError(call.error),
        call.distinctId,
        isRecord(call.properties) ? call.properties : {},
      );
      return;
    case 'flush':
      await sink.flush();
      return;
  }
}

/** Register the background listener for content-script analytics calls. */
export function installPostHogMessageHandler(sink: PostHogSink): void {
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (message?.type !== POSTHOG_MESSAGE_TYPE) return false;
    handlePostHogCall(sink, message.call as PostHogWireCall)
      .catch(() => undefined)
      .finally(() => {
        try { sendResponse({ ok: true }); } catch { /* channel closed */ }
      });
    return true;
  });
}
