import { describe, expect, test } from 'bun:test';
import {
  ASK_WINDOW_MS,
  SENDING_STALE_MS,
  SENT_KEEP_MS,
  SendGate,
  beginSend,
  decideAfterVerify,
  decideBeforeSend,
  entriesToAutoVerify,
  hashBody,
  loadOutbox,
  markAutoVerified,
  normalizeSubject,
  outboxKey,
  settleSend,
  type OutboxStore,
} from './beskeder-outbox';

function memoryStore(): OutboxStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

const KEY = outboxKey('94', '123');
const NEW = { kind: 'new' as const, subject: 'Spørgsmål om SRP', body: 'Hej [b]Lars[/b], hvornår er fristen?' };
const REPLY = { kind: 'reply' as const, threadId: '777', subject: 'Re: Tur', body: 'Jeg kommer!' };

describe('normalizing', () => {
  test('subject drops Re:/Sv: prefixes, case and spacing', () => {
    expect(normalizeSubject('Re: RE:  Spørgsmål  om SRP ')).toBe('spørgsmål om srp');
  });
  test('body hash ignores BBCode and whitespace but not words', () => {
    expect(hashBody('Hej [b]Lars[/b]')).toBe(hashBody('hej   Lars'));
    expect(hashBody('Hej Lars')).not.toBe(hashBody('Hej Lise'));
  });
  test('never stores the text itself', () => {
    const store = memoryStore();
    beginSend(store, KEY, NEW, 1000);
    expect(store.data.get(KEY)).not.toContain('fristen');
  });
});

describe('state machine', () => {
  test('sending → sent, then pruned after 10 minutes', () => {
    const store = memoryStore();
    const entry = beginSend(store, KEY, NEW, 1000);
    expect(decideBeforeSend(loadOutbox(store, KEY, 1500), NEW).action).toBe('verify');
    settleSend(store, KEY, entry.id, 'sent', 2000);
    const after = loadOutbox(store, KEY, 3000);
    expect(after[0].state).toBe('sent');
    expect(loadOutbox(store, KEY, 2000 + SENT_KEEP_MS + 1)).toEqual([]);
  });

  test('a confirmed send never blocks a deliberate repeat of the same text', () => {
    const store = memoryStore();
    const first = beginSend(store, KEY, NEW, 1000);
    settleSend(store, KEY, first.id, 'sent', 2000);
    // Same "Jeg er syg i dag" to another teacher a minute later.
    expect(decideBeforeSend(loadOutbox(store, KEY, 62_000), NEW).action).toBe('send');
    const reply = beginSend(store, KEY, REPLY, 3000);
    settleSend(store, KEY, reply.id, 'sent', 4000);
    // A second "Tak" in the same thread.
    expect(decideBeforeSend(loadOutbox(store, KEY, 5000), REPLY).action).toBe('send');
    // The new attempt is tracked on its own; the confirmed entry stays as it was.
    const again = beginSend(store, KEY, REPLY, 6000);
    const entries = loadOutbox(store, KEY, 6500);
    expect(entries.filter((e) => e.kind === 'reply').map((e) => e.state)).toEqual(['sent', 'sending']);
    expect(decideBeforeSend(entries, REPLY)).toEqual({ action: 'verify', entry: again });
  });

  test('confirmed failure removes the entry', () => {
    const store = memoryStore();
    const entry = beginSend(store, KEY, NEW, 1000);
    settleSend(store, KEY, entry.id, 'failed', 1200);
    expect(decideBeforeSend(loadOutbox(store, KEY, 1300), NEW).action).toBe('send');
  });

  test('sending → unknown → verified on the next Send', () => {
    const store = memoryStore();
    const entry = beginSend(store, KEY, NEW, 1000);
    settleSend(store, KEY, entry.id, 'unknown', 46_000);
    const decision = decideBeforeSend(loadOutbox(store, KEY, 50_000), NEW);
    expect(decision.action).toBe('verify');
    if (decision.action !== 'verify') return;
    expect(decideAfterVerify(decision.entry, 'landed', 50_000)).toBe('already_sent');
    expect(decideAfterVerify(decision.entry, 'not_landed', 50_000)).toBe('ask');
    expect(decideAfterVerify(decision.entry, 'not_landed', 1000 + ASK_WINDOW_MS + 1)).toBe('send');
    expect(decideAfterVerify(decision.entry, 'unknown', 10 * ASK_WINDOW_MS)).toBe('ask');
  });

  test('reload in the middle of sending: a stale sending entry becomes unknown and is auto-verified once', () => {
    const store = memoryStore();
    const entry = beginSend(store, KEY, REPLY, 1000);
    // The tab was closed before the answer arrived.
    const loaded = loadOutbox(store, KEY, 1000 + SENDING_STALE_MS + 1);
    expect(loaded[0].state).toBe('unknown');
    expect(entriesToAutoVerify(loaded).map((e) => e.id)).toEqual([entry.id]);
    markAutoVerified(store, KEY, entry.id);
    expect(entriesToAutoVerify(loadOutbox(store, KEY, 1000 + SENDING_STALE_MS + 2))).toEqual([]);
    // A young sending entry (another tab still waiting) stays sending.
    const fresh = beginSend(store, KEY, NEW, 100_000);
    expect(loadOutbox(store, KEY, 110_000).find((e) => e.id === fresh.id)?.state).toBe('sending');
  });

  test('matching: replies by thread + body hash, new messages by subject + body hash', () => {
    const store = memoryStore();
    beginSend(store, KEY, REPLY, 1000);
    beginSend(store, KEY, NEW, 1000);
    const entries = loadOutbox(store, KEY, 2000);
    expect(decideBeforeSend(entries, { ...REPLY, body: 'Jeg  kommer!' }).action).toBe('verify');
    expect(decideBeforeSend(entries, { ...REPLY, threadId: '778' }).action).toBe('send');
    expect(decideBeforeSend(entries, { ...REPLY, body: 'Jeg kommer ikke' }).action).toBe('send');
    expect(decideBeforeSend(entries, { ...NEW, subject: 're: spørgsmål om srp' }).action).toBe('verify');
    expect(decideBeforeSend(entries, { ...NEW, subject: 'Andet emne' }).action).toBe('send');
  });

  test('a new attempt of the same content replaces the older pending entry', () => {
    const store = memoryStore();
    beginSend(store, KEY, NEW, 1000);
    beginSend(store, KEY, NEW, 2000);
    expect(loadOutbox(store, KEY, 2500)).toHaveLength(1);
  });

  test('corrupt storage reads as empty', () => {
    const store = memoryStore();
    store.setItem(KEY, '{nope');
    expect(loadOutbox(store, KEY)).toEqual([]);
  });
});

describe('SendGate (rapid double-click)', () => {
  test('one write at a time and clicks ignored within 1 s', () => {
    let now = 10_000;
    const gate = new SendGate(() => now);
    const release = gate.tryAcquire();
    expect(release).not.toBeNull();
    expect(gate.tryAcquire()).toBeNull(); // double-click while busy
    release!();
    now += 500;
    expect(gate.tryAcquire()).toBeNull(); // released, but within 1 s
    now += 600;
    const again = gate.tryAcquire();
    expect(again).not.toBeNull();
    again!();
    again!(); // releasing twice is harmless
    expect(gate.locked).toBe(false);
  });
});
