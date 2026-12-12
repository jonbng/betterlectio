import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POSTHOG_MESSAGE_TYPE } from './posthog-wire';

// Content scripts have no posthog-node: finished calls must be forwarded to
// the background (lib/posthog-node-sink.ts) as bl-ph:call messages.
const sent: Array<{ type: string; call: Record<string, unknown> }> = [];
const previousBrowser = (globalThis as { browser?: unknown }).browser;
Object.defineProperty(globalThis, 'browser', {
  configurable: true,
  writable: true,
  value: {
    runtime: {
      sendMessage: async (message: { type: string; call: Record<string, unknown> }) => {
        sent.push(message);
        return { ok: true };
      },
    },
  },
});

const { capture, setPostHogSink } = await import('./posthog');
setPostHogSink(null); // fall back to the content-script message sink

test('parser_run (and other allowed events) are forwarded to the background', () => {
  sent.length = 0;
  capture('parser_run', 'lectio:12345', { page: 'fravaer', outcome: 'ok' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, POSTHOG_MESSAGE_TYPE);
  assert.equal(sent[0].call.op, 'capture');
  assert.equal(sent[0].call.event, 'parser_run');
  assert.equal(sent[0].call.distinctId, 'lectio:12345');
  assert.equal((sent[0].call.properties as Record<string, unknown>).page, 'fravaer');
  assert.equal(typeof sent[0].call.timestamp, 'string');
});

test('gating still happens in the sender', () => {
  sent.length = 0;
  capture('not_allowlisted_event', 'lectio:12345');
  capture('parser_run', 'not-a-lectio-id');
  assert.equal(sent.length, 0);
  // Module state is shared across test files: restore for the others.
  setPostHogSink(null);
  Object.defineProperty(globalThis, 'browser', { configurable: true, writable: true, value: previousBrowser });
});
