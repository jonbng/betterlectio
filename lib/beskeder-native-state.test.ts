import { describe, expect, test } from 'bun:test';
import { DOMParser } from 'linkedom';
import { beskederNativeDecision } from './beskeder-native-state';
import { composeHtml, threadHtml, listHtml } from './beskeder-test-pages';

const B = 'https://www.lectio.dk/lectio/94/beskeder2.aspx';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html') as unknown as Document;
}
const none = () => false;
const only = (key: string) => (k: string) => k === key;

describe('beskederNativeDecision', () => {
  test('a good compose form mounts the redesign', () => {
    expect(beskederNativeDecision(parse(composeHtml()), `${B}?type=nybesked`, '94', 'compose', none)).toBeNull();
  });
  test('compose stays native while Send is killed, also on a postback answer with recipients', () => {
    expect(beskederNativeDecision(parse(composeHtml()), `${B}?type=nybesked`, '94', 'compose', only('beskeder-send')))
      .toEqual({ kind: 'killed', key: 'beskeder-send' });
    expect(beskederNativeDecision(parse(composeHtml({ recipients: ['Lærer A'] })), B, '94', 'compose', only('beskeder-send')))
      .toEqual({ kind: 'killed', key: 'beskeder-send' });
  });
  test('compose stays native when the form fails the sanity check', () => {
    const decision = beskederNativeDecision(parse(composeHtml({ withAddButton: false })), `${B}?type=nybesked`, '94', 'compose', none);
    expect(decision).toEqual({ kind: 'form', reason: 'form_check_compose:AddRecipientBtn' });
    expect(beskederNativeDecision(parse(composeHtml({ writingRows: 0 })), B, '94', 'compose', none)?.kind).toBe('form');
  });
  test('a closed thread is read in the redesign even with Svar killed', () => {
    const doc = parse(threadHtml({ replyRow: false }));
    expect(beskederNativeDecision(doc, `${B}?type=visbesked&id=1`, '94', 'thread', only('beskeder-reply'))).toBeNull();
    expect(beskederNativeDecision(doc, `${B}?type=visbesked&id=1`, '94', 'thread', none)).toBeNull();
  });
  test('an open writing row (answer to native Besvar) stays native when Svar is killed or the form is off', () => {
    const url = `${B}?type=visbesked&id=1`;
    expect(beskederNativeDecision(parse(threadHtml()), url, '94', 'thread', none)).toBeNull();
    expect(beskederNativeDecision(parse(threadHtml()), url, '94', 'thread', only('beskeder-reply')))
      .toEqual({ kind: 'killed', key: 'beskeder-reply' });
    const otherSchool = parse(threadHtml({ action: 'https://www.lectio.dk/lectio/95/beskeder2.aspx' }));
    expect(beskederNativeDecision(otherSchool, url, '94', 'thread', none)).toEqual({ kind: 'form', reason: 'form_check_reply:form_action' });
  });
  test('the list is never decided here; a throwing kill check counts as not killed', () => {
    expect(beskederNativeDecision(parse(listHtml()), B, '94', 'list', () => true)).toBeNull();
    const boom = () => { throw new Error('x'); };
    expect(beskederNativeDecision(parse(composeHtml()), `${B}?type=nybesked`, '94', 'compose', boom)).toBeNull();
  });
});
