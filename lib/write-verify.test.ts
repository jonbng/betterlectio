import { describe, expect, test } from 'bun:test';
import { DOMParser, parseHTML } from 'linkedom';
import {
  WriteOutcomeUnknownError,
  commentLanded,
  composeLanded,
  findPostbackError,
  handInLanded,
  handInMatchesName,
  isWriteOutcomeUnknown,
  replyLanded,
  writeSnippet,
  type HandInEntry,
} from './write-verify';
import { runVerifiedWrite } from './dokumenter-actions';
import { absenceReasonMatches } from './fravaer-parse';

function doc(body: string): Document {
  return new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html') as unknown as Document;
}

describe('reply verification ("may have been sent")', () => {
  const before = [{ content: '<p>Hej, hvornår er afleveringen?</p>' }, { content: '<p>ok</p>' }];

  test('a timed-out reply that shows up after re-reading counts as sent', () => {
    const after = [...before, { content: '<p>Tak &amp; god weekend<br>Mvh</p>' }];
    expect(replyLanded(before, after, 'Tak & god weekend\nMvh')).toBe(true);
  });

  test('a reply missing after re-reading is not sent', () => {
    expect(replyLanded(before, before, 'Tak & god weekend')).toBe(false);
  });

  test('repeating an earlier message needs a NEW match', () => {
    expect(replyLanded(before, before, 'ok')).toBe(false);
    expect(replyLanded(before, [...before, { content: 'ok' }], 'ok')).toBe(true);
  });

  test('BB-code and whitespace do not defeat the match', () => {
    const after = [{ content: '<b>Vigtigt:</b>   mødet   er flyttet' }];
    expect(replyLanded([], after, '[b]Vigtigt:[/b] mødet er flyttet')).toBe(true);
  });

  test('snippet is the first non-blank line, capped', () => {
    expect(writeSnippet('\n  [i]Hej[/i]  Lærer ' + 'x'.repeat(80))).toHaveLength(40);
    expect(writeSnippet('\n  [i]Hej[/i]  Lærer')).toBe('hej lærer');
  });
});

describe('new-message verification', () => {
  const start = new Date(2026, 11, 12, 10, 30, 40);

  test('found in Sendte beskeder with a time from today', () => {
    const sent = [
      { subject: 'Spørgsmål til opgaven', dateText: '10:29' },
      { subject: 'Andet', dateText: 'sø 06/12' },
    ];
    expect(composeLanded(sent, 'Spørgsmål til opgaven', start)).toBe(true);
  });

  test('an older thread with the same subject does not count', () => {
    const sent = [
      { subject: 'Fravær', dateText: 'fr 12:07' },
      { subject: 'Fravær', dateText: '08:15' },
      { subject: 'Fravær', dateText: '30/11-2026' },
    ];
    expect(composeLanded(sent, 'Fravær', start)).toBe(false);
  });
});

describe('assignment hand-in verification', () => {
  const old: HandInEntry = {
    timestamp: '01/12-2026 10:00', user: 'Elev', isTeacher: false, comment: '', documentName: 'udkast.pdf',
  };

  test('an OLDER entry with a document is not proof of this upload', () => {
    // Previously "documentName of ANY entry" counted, so a failed re-hand-in looked successful.
    expect(handInLanded([old], [old])).toBe(false);
  });

  test('a new own entry with the document counts', () => {
    const added = { ...old, timestamp: '12/12-2026 10:31', documentName: 'endelig.pdf' };
    expect(handInLanded([old], [old, added])).toBe(true);
    expect(handInMatchesName([old], [old, added], 'endelig.pdf')).toBe(true);
  });

  test('a new teacher return is not the student hand-in', () => {
    const teacher = { ...old, timestamp: '12/12-2026 10:31', user: 'Lærer', isTeacher: true, documentName: 'rettet.pdf' };
    expect(handInLanded([old], [old, teacher])).toBe(false);
  });

  test('comment must be a new entry', () => {
    const withComment = { ...old, documentName: '', comment: 'Se vedhæftet' };
    expect(commentLanded([withComment], [withComment], 'Se vedhæftet')).toBe(false);
    expect(commentLanded([withComment], [withComment, { ...withComment, timestamp: 'nu' }], 'Se vedhæftet')).toBe(true);
  });
});

describe('ASP.NET postback errors', () => {
  test('HTTP 200 with a visible failed validator is a rejection', () => {
    expect(findPostbackError(doc('<span id="x_reasonValidator" style="color:Red;">Vælg en årsag</span>'))).toBe('Vælg en årsag');
  });

  test('hidden (passing) validators are ignored', () => {
    expect(findPostbackError(doc('<span id="x_reasonValidator" style="color:Red;visibility:hidden;">Vælg en årsag</span>'))).toBeNull();
  });

  test('validation summary and Lectio alerts are rejections', () => {
    expect(findPostbackError(doc('<div class="validation-summary-errors">Fejl i formularen</div>'))).toBe('Fejl i formularen');
    expect(findPostbackError(doc('<div data-title="Fejl: Kunne ikke gemmes"><h1>x</h1>Filen er for stor</div>'))).toBeTruthy();
  });

  test('a normal page is not an error', () => {
    expect(findPostbackError(doc('<table><tr><td>Fravær</td></tr></table>'))).toBeNull();
  });
});

describe('absence reason verification', () => {
  test('re-read form must show the saved reason and note', () => {
    expect(absenceReasonMatches({ currentAarsag: '3', currentNote: 'Syg\r\n' }, '3', 'Syg')).toBe(true);
    expect(absenceReasonMatches({ currentAarsag: '', currentNote: '' }, '3', 'Syg')).toBe(false);
  });
});

describe('document actions report the real outcome', () => {
  test('a timed-out submit that re-reads as done is landed', async () => {
    const outcome = await runVerifiedWrite(
      async () => { throw new WriteOutcomeUnknownError('Submit timeout', 'timeout'); },
      async () => true,
    );
    expect(outcome).toBe('landed');
  });

  test('a timed-out submit that cannot be re-read is unknown, never success', async () => {
    const outcome = await runVerifiedWrite(
      async () => { throw new WriteOutcomeUnknownError('Submit timeout', 'timeout'); },
      async () => null,
    );
    expect(outcome).toBe('unknown');
  });

  test('a validation error in the answer is not landed (no verify needed)', async () => {
    let verified = false;
    const outcome = await runVerifiedWrite(
      async () => doc('<div class="validation-summary-errors">Navn mangler</div>'),
      async () => { verified = true; return true; },
    );
    expect(outcome).toBe('not_landed');
    expect(verified).toBe(false);
  });

  test('a clean answer still has to be confirmed by re-reading', async () => {
    // Previously the actions returned true without checking anything.
    const outcome = await runVerifiedWrite(async () => doc('<p>ok</p>'), async () => false);
    expect(outcome).toBe('not_landed');
  });
});

describe('iframe POST timeout', () => {
  test('rejects with "may have been sent", not a plain failure', async () => {
    const { document: fakeDoc } = parseHTML('<html><body></body></html>');
    const realCreate = fakeDoc.createElement.bind(fakeDoc);
    // Never load a response: the submit "hangs" like a slow Lectio.
    fakeDoc.createElement = ((tag: string) => {
      const el = realCreate(tag) as HTMLElement & { submit?: () => void };
      if (tag === 'form') el.submit = () => {};
      return el;
    }) as typeof fakeDoc.createElement;
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { setTimeout, clearTimeout, location: { href: 'https://www.lectio.dk/lectio/94/x.aspx' } },
      configurable: true,
      writable: true,
    });
    try {
      const { postFormViaHiddenIframe } = await import('./iframe-post');
      let caught: unknown;
      try {
        await postFormViaHiddenIframe('https://www.lectio.dk/lectio/94/beskeder2.aspx', { a: 'b' }, 20);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(isWriteOutcomeUnknown(caught)).toBe(true);
    } finally {
      if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
      else delete (globalThis as { document?: unknown }).document;
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
      else delete (globalThis as { window?: unknown }).window;
    }
  });
});
