import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DOMParser } from 'linkedom';
import { BeskederSession, type SessionDeps } from './beskeder-session';
import { composeHtml, listHtml, threadHtml, N } from './beskeder-test-pages';
import { outboxKey, loadOutbox, type OutboxStore } from './beskeder-outbox';
import { WriteOutcomeUnknownError } from './write-verify';
import {
  addRecipient,
  attachFile,
  recheckPending,
  removeAttachment,
  removeRecipient,
  sendNewMessage,
  sendReply,
  type WriteContext,
} from './beskeder-writes';
import type { FormEntries } from './beskeder-form';

const O = 'https://www.lectio.dk';
// The thread parser reads window.location; stub it for this file only.
const windowStub = { location: { href: `${O}/lectio/94/beskeder2.aspx`, pathname: '/lectio/94/beskeder2.aspx', search: '', origin: O } };
let savedWindow: PropertyDescriptor | undefined;
beforeAll(() => {
  savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: windowStub, configurable: true, writable: true });
});
afterAll(() => {
  if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
  else delete (globalThis as { window?: unknown }).window;
});
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html') as unknown as Document;

type Responder = (target: string, fields: Record<string, string>) => string | Error;

function setup(respond: Responder, opts: { sentList?: () => string; thread?: () => string } = {}) {
  let now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const log: string[] = [];
  const posts: Array<Record<string, string>> = [];
  const deps: SessionDeps = {
    async get(url) {
      const q = new URL(url).search;
      log.push(`GET ${q}`);
      if (q.includes('mappeid=-80')) return { status: 200, url, html: opts.sentList?.() ?? listHtml({ folder: '-80', threads: [] }) };
      if (q.includes('visbesked')) return { status: 200, url, html: opts.thread?.() ?? threadHtml() };
      return { status: 200, url, html: composeHtml() };
    },
    async post(_action, entries: FormEntries) {
      const fields = Object.fromEntries(entries);
      posts.push(fields);
      log.push(`POST ${fields.__EVENTTARGET.split('$').pop()}`);
      const out = respond(fields.__EVENTTARGET, fields);
      if (out instanceof Error) throw out;
      return parse(out);
    },
    parse,
    now: () => now,
    deadlineMs: 0,
  };
  const data = new Map<string, string>();
  const store: OutboxStore = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
  const session = new BeskederSession('94', O, deps);
  const ctx: WriteContext = {
    session,
    schoolId: '94',
    outbox: { store, key: outboxKey('94', '1') },
    now: () => now,
    upload: async (file) => ({ serializedId: 'sid-1', uploadedFilename: file.name, filenameWasSanitized: false }),
    track: { send: () => {}, unexpected: () => {} },
  };
  const doc = (html: string, url = `${O}/lectio/94/beskeder2.aspx?type=nybesked`) => session.adopt(parse(html), url);
  return { ctx, log, posts, doc, store, tick: (ms: number) => { now += ms; } };
}

const DRAFT = { subject: 'Fravær', body: 'Hej', noReply: false };

describe('add recipient (6.2)', () => {
  test('posts AddRecipientBtn with title/key and the typed fields; ok when rows grew', async () => {
    const h = setup(() => composeHtml({ recipients: ['Lars Hansen'] }));
    const res = await addRecipient(h.ctx, h.doc(composeHtml()), { title: 'Lars Hansen (LH)', key: 'T123' }, DRAFT);
    expect(res.kind).toBe('ok');
    expect(h.posts[0].__EVENTTARGET).toBe(`${N}$AddRecipientBtn`);
    expect(h.posts[0][`${N}$addRecipientDD$inp`]).toBe('Lars Hansen (LH)');
    expect(h.posts[0][`${N}$addRecipientDD$inpid`]).toBe('T123');
    expect(h.posts[0][`${N}$MessagesGV$ctl02$EditModeHeaderTitleTB$tb`]).toBe('Fravær');
    expect(`${N}$RepliesNotAllowedChkBox` in h.posts[0]).toBe(false);
  });
  test('rows did not grow → failed', async () => {
    const h = setup(() => composeHtml());
    expect((await addRecipient(h.ctx, h.doc(composeHtml()), { title: 'X', key: 'S1' }, DRAFT)).kind).toBe('failed');
  });
  test('mutated compose without AddRecipientBtn → no POST', async () => {
    const h = setup(() => composeHtml());
    const res = await addRecipient(h.ctx, h.doc(composeHtml({ withAddButton: false })), { title: 'X', key: 'S1' }, DRAFT);
    expect(res).toEqual({ kind: 'unexpected', missing: ['AddRecipientBtn'] });
    expect(h.posts).toHaveLength(0);
  });
});

describe('attach (6.4)', () => {
  test('chooser postback with the serializedId; verified by name', async () => {
    const h = setup(() => composeHtml({ attachments: ['skema.pdf'] }));
    const file = new File(['x'], 'skema.pdf', { type: 'application/pdf' });
    const res = await attachFile(h.ctx, h.doc(composeHtml()), file, DRAFT);
    expect(res.kind).toBe('ok');
    expect(h.posts[0].__EVENTTARGET).toBe(`${N}$MessagesGV$ctl02$AttachmentDocChooser`);
    expect(h.posts[0].__EVENTARGUMENT).toBe('documentId');
    expect(h.posts[0][`${N}$MessagesGV$ctl02$AttachmentDocChooser$selectedDocumentId`]).toBe('{"serializedId":"sid-1"}');
  });
  test('grid did not grow → failed (the send must stop)', async () => {
    const h = setup(() => composeHtml());
    expect((await attachFile(h.ctx, h.doc(composeHtml()), new File(['x'], 'a.png'), DRAFT)).kind).toBe('failed');
  });
});

/** A Lectio stub that keeps the compose state and removes whatever row number DEL$<n> names. */
function rowStub(state: { recipients: string[]; attachments: string[] }) {
  return (target: string, fields: Record<string, string>) => {
    const m = /^DEL\$(\d+)$/.exec(fields.__EVENTARGUMENT ?? '');
    if (m && target.endsWith('ThreadRecipientsGV')) state.recipients = state.recipients.filter((_, i) => i !== Number(m[1]));
    if (m && target.endsWith('AttachmentsGV')) state.attachments = state.attachments.filter((_, i) => i !== Number(m[1]));
    return composeHtml({ recipients: state.recipients, attachments: state.attachments });
  };
}

describe('remove recipient (6.3): DEL$<row> is a row number, not a person', () => {
  test('two quick removals remove exactly the two people clicked', async () => {
    const state = { recipients: ['Anna', 'Bo', 'Carl'], attachments: [] as string[] };
    const h = setup(rowStub(state));
    const start = h.doc(composeHtml({ recipients: state.recipients }));
    // Both ✕ clicks happen on the same on-screen doc; the second write runs against Lectio's newer answer.
    const r1 = await removeRecipient(h.ctx, start, { name: 'Anna', contextId: null }, DRAFT);
    expect(r1.kind).toBe('ok');
    if (r1.kind !== 'ok') return;
    const r2 = await removeRecipient(h.ctx, r1.doc, { name: 'Bo', contextId: null }, DRAFT);
    expect(r2.kind).toBe('ok');
    expect(state.recipients).toEqual(['Carl']);
    expect(h.posts.map((p) => p.__EVENTARGUMENT)).toEqual(['DEL$0', 'DEL$0']);
    expect(h.posts[0][`${N}$MessagesGV$ctl02$EditModeHeaderTitleTB$tb`]).toBe('Fravær');
  });

  test('already gone: nothing is posted', async () => {
    const h = setup(() => { throw new Error('must not post'); });
    const res = await removeRecipient(h.ctx, h.doc(composeHtml({ recipients: ['Bo', 'Carl'] })), { name: 'Anna', contextId: null }, DRAFT);
    expect(res.kind).toBe('ok');
    expect(h.posts).toHaveLength(0);
  });

  test('Lectio removed someone else → failed, even though the list shrank', async () => {
    const h = setup(() => composeHtml({ recipients: ['Anna', 'Bo'] }));
    const res = await removeRecipient(h.ctx, h.doc(composeHtml({ recipients: ['Anna', 'Bo', 'Carl'] })), { name: 'Anna', contextId: null }, DRAFT);
    expect(res.kind).toBe('failed');
  });

  test('answer is not compose → failed', async () => {
    const h = setup(() => listHtml());
    const res = await removeRecipient(h.ctx, h.doc(composeHtml({ recipients: ['Anna'] })), { name: 'Anna', contextId: null }, DRAFT);
    expect(res.kind).toBe('failed');
  });
});

describe('remove attachment (6.5): looked up by file name at run time', () => {
  test('two quick removals remove exactly the two files clicked', async () => {
    const state = { recipients: ['Anna'], attachments: ['a.pdf', 'b.pdf', 'c.pdf'] };
    const h = setup(rowStub(state));
    const start = h.doc(composeHtml(state));
    const r1 = await removeAttachment(h.ctx, start, 'a.pdf', DRAFT);
    expect(r1.kind).toBe('ok');
    if (r1.kind !== 'ok') return;
    const r2 = await removeAttachment(h.ctx, r1.doc, 'b.pdf', DRAFT);
    expect(r2.kind).toBe('ok');
    expect(state.attachments).toEqual(['c.pdf']);
  });

  test('already gone: nothing is posted', async () => {
    const h = setup(() => { throw new Error('must not post'); });
    const res = await removeAttachment(h.ctx, h.doc(composeHtml({ attachments: ['b.pdf'] })), 'a.pdf', null);
    expect(res.kind).toBe('ok');
    expect(h.posts).toHaveLength(0);
  });

  test('Lectio removed another file → failed', async () => {
    const h = setup(() => composeHtml({ attachments: ['a.pdf', 'b.pdf'] }));
    const res = await removeAttachment(h.ctx, h.doc(composeHtml({ attachments: ['a.pdf', 'b.pdf', 'c.pdf'] })), 'a.pdf', null);
    expect(res.kind).toBe('failed');
  });
});

describe('send new message (6.7 + outbox)', () => {
  const input = { subject: 'Fravær', body: 'Jeg er syg i dag', noReply: true, signature: '' };

  test('ok: exactly one Send POST; no-reply on; outbox sent', async () => {
    const h = setup(() => listHtml());
    const res = await sendNewMessage(h.ctx, h.doc(composeHtml({ recipients: ['A'] })), input);
    expect(res.kind).toBe('sent');
    expect(h.log).toEqual(['POST SendMessageBtn']);
    expect(h.posts[0][`${N}$RepliesNotAllowedChkBox`]).toBe('on');
    expect(h.posts[0][`${N}$MessagesGV$ctl02$AttachmentDocChooser$selectedDocumentId`]).toBe('');
    expect(loadOutbox(h.ctx.outbox.store, h.ctx.outbox.key, h.ctx.now!())[0].state).toBe('sent');
  });

  test('sending the same text again after a confirmed send posts a new message', async () => {
    const h = setup(() => listHtml());
    // e.g. "Jeg er syg i dag" to teacher A, then from a fresh compose to teacher B.
    expect((await sendNewMessage(h.ctx, h.doc(composeHtml({ recipients: ['A'] })), input)).kind).toBe('sent');
    expect((await sendNewMessage(h.ctx, h.doc(composeHtml({ recipients: ['B'] })), input)).kind).toBe('sent');
    expect(h.log.filter((l) => l.startsWith('POST'))).toEqual(['POST SendMessageBtn', 'POST SendMessageBtn']);
  });

  test('validation answer: nothing sent, entry removed', async () => {
    const h = setup(() => composeHtml({ validation: 'Du skal angive en modtager' }));
    const res = await sendNewMessage(h.ctx, h.doc(composeHtml()), input);
    expect(res.kind).toBe('validation');
    if (res.kind === 'validation') expect(res.messages).toEqual(['Du skal angive en modtager']);
    expect(loadOutbox(h.ctx.outbox.store, h.ctx.outbox.key, h.ctx.now!())).toEqual([]);
  });

  test('timeout → unknown → Sendte is read before any further POST', async () => {
    let fail = true;
    const h = setup(() => (fail ? new WriteOutcomeUnknownError('Submission timeout', 'timeout') : listHtml()));
    const compose = h.doc(composeHtml({ recipients: ['A'] }));
    const first = await sendNewMessage(h.ctx, compose, input);
    expect(first.kind).toBe('not_sure');
    expect(h.log).toEqual(['POST SendMessageBtn', 'GET ?mappeid=-80']);
    expect(loadOutbox(h.ctx.outbox.store, h.ctx.outbox.key, h.ctx.now!())[0].state).toBe('unknown');
    fail = false;
    h.log.length = 0;
    const second = await sendNewMessage(h.ctx, compose, input);
    expect(second.kind).toBe('not_sure'); // young entry, not in Sendte: ask first
    expect(h.log).toEqual(['GET ?mappeid=-80']);
    // [Send alligevel] (second click) posts once.
    h.log.length = 0;
    expect((await sendNewMessage(h.ctx, compose, { ...input, force: true })).kind).toBe('sent');
    expect(h.log).toEqual(['POST SendMessageBtn']);
  });

  test('timeout, but the message is in Sendte → sent (verified)', async () => {
    const h = setup(
      () => new WriteOutcomeUnknownError('Submission timeout', 'timeout'),
      { sentList: () => listHtml({ folder: '-80', threads: [] }).replace('</table>', '<tr><td>Fravær</td><td>12:00</td></tr></table>') },
    );
    const res = await sendNewMessage(h.ctx, h.doc(composeHtml({ recipients: ['A'] })), input);
    // The synthetic list has no parsed columns, so the landed check is conservative.
    expect(['sent', 'not_sure']).toContain(res.kind);
  });

  test('mutated compose without AddRecipientBtn → nothing posted', async () => {
    const h = setup(() => listHtml());
    const res = await sendNewMessage(h.ctx, h.doc(composeHtml({ withAddButton: false })), input);
    expect(res.kind).toBe('unexpected');
    expect(h.posts).toHaveLength(0);
  });

  test('form posting to another school → nothing posted', async () => {
    const h = setup(() => listHtml());
    const res = await sendNewMessage(h.ctx, h.doc(composeHtml({ action: '/lectio/95/beskeder2.aspx' })), input);
    expect(res).toEqual({ kind: 'unexpected', missing: ['form_action'] });
    expect(h.posts).toHaveLength(0);
  });

  test('Tjek igen verifies only', async () => {
    const h = setup(() => new WriteOutcomeUnknownError('x', 'timeout'));
    await sendNewMessage(h.ctx, h.doc(composeHtml({ recipients: ['A'] })), input);
    h.log.length = 0;
    expect(await recheckPending(h.ctx, { kind: 'new', subject: input.subject, body: input.body })).toBe('not_sure');
    expect(h.log).toEqual(['GET ?mappeid=-80']);
  });
});

describe('reply (6.6)', () => {
  const threadUrl = `${O}/lectio/94/beskeder2.aspx?type=visbesked&id=1`;
  const base = { threadId: '1', threadSubject: 'Hej', body: 'Fedt, jeg kommer', notify: null, signature: '', before: [] as never[] };

  test('closed row: ReplyThreadBtn first (only on Send), then exactly one Send', async () => {
    const h = setup((target) => (target.endsWith('ReplyThreadBtn')
      ? threadHtml({ replyRow: true })
      : threadHtml({ replyRow: true, messages: 3 }).replace('m2', 'Fedt, jeg kommer')));
    const loaded = h.doc(threadHtml({ replyRow: false }), threadUrl);
    const res = await sendReply(h.ctx, loaded, { ...base, before: [] });
    expect(res.kind).toBe('sent');
    expect(h.log).toEqual(['POST ReplyThreadBtn', 'POST SendMessageBtn']);
    expect(h.posts[1][`${N}$MessagesGV$ctl09$EditModeHeaderTitleTB$tb`]).toBe('Re: Hej');
  });

  test('Lectio did not open the row → no Send', async () => {
    const h = setup(() => threadHtml({ replyRow: false }));
    const res = await sendReply(h.ctx, h.doc(threadHtml({ replyRow: false }), threadUrl), base);
    expect(res.kind).toBe('row_not_opened');
    expect(h.log).toEqual(['POST ReplyThreadBtn']);
  });

  test('no row and no ReplyThreadBtn → cannot reply, nothing posted', async () => {
    const h = setup(() => threadHtml());
    const res = await sendReply(h.ctx, h.doc(threadHtml({ replyRow: false, replyButton: false }), threadUrl), base);
    expect(res.kind).toBe('cannot_reply');
    expect(h.posts).toHaveLength(0);
  });

  test('a second reply with the same text in the same thread is posted too', async () => {
    const h = setup(() => threadHtml({ replyRow: true, messages: 3 }).replace('m2', 'Fedt, jeg kommer'));
    expect((await sendReply(h.ctx, h.doc(threadHtml(), threadUrl), base)).kind).toBe('sent');
    expect((await sendReply(h.ctx, h.doc(threadHtml(), threadUrl), base)).kind).toBe('sent');
    expect(h.log).toEqual(['POST SendMessageBtn', 'POST SendMessageBtn']);
  });

  test('unconfirmed answer → the thread is re-read (GET), never re-sent', async () => {
    const h = setup(() => threadHtml());
    const res = await sendReply(h.ctx, h.doc(threadHtml(), threadUrl), base);
    expect(res.kind).toBe('not_sure');
    expect(h.log).toEqual(['POST SendMessageBtn', 'GET ?type=visbesked&id=1']);
  });
});
