import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  isPlainListDom,
  postbackIsRecent,
  readMessagesDomState,
  shouldRedirectMessagesToNewest,
  type MessagesDomState,
} from './beskeder-navigation';

const LIST: MessagesDomState = { hasListTree: true, hasThreadHeader: false, hasComposeControls: false };
const NOW = 1_800_000_000_000;
const ctx = (dom: MessagesDomState = LIST, lastPostbackAt: number | null = null) => ({ dom, lastPostbackAt, now: NOW });

function doc(body: string): Document {
  return new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html') as unknown as Document;
}

describe('shouldRedirectMessagesToNewest', () => {
  test('redirects only the bare messages landing page with a plain list', () => {
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true, ctx()), true);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/Beskeder2.aspx', '?', true, ctx()), true);
  });

  test('preserves Lectio message states', () => {
    for (const search of ['?type=visbesked&id=83499380720', '?mappeid=-70', '?type=nybesked', '?type=nybesked&sendids=S1']) {
      assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', search, true, ctx()), false, search);
    }
  });

  test('respects the setting and page path', () => {
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', false, ctx()), false);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/forside.aspx', '', true, ctx()), false);
  });

  test('never redirects a postback answer that is a thread or compose page', () => {
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true,
      ctx({ ...LIST, hasThreadHeader: true })), false);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true,
      ctx({ ...LIST, hasComposeControls: true })), false);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true,
      ctx({ hasListTree: false, hasThreadHeader: false, hasComposeControls: false })), false);
  });

  test('never redirects within 10 s of our own postback', () => {
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true, ctx(LIST, NOW - 2_000)), false);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true, ctx(LIST, NOW - 9_999)), false);
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true, ctx(LIST, NOW - 10_000)), true);
  });

  test('stays put without DOM evidence', () => {
    assert.equal(shouldRedirectMessagesToNewest('/lectio/94/beskeder2.aspx', '', true), false);
  });
});

describe('message DOM signals', () => {
  test('reads list, thread and compose markers by id suffix', () => {
    const list = readMessagesDomState(doc('<div id="s_m_Content_Content_ListGridSelectionTree"></div>'));
    assert.equal(isPlainListDom(list), true);
    const thread = readMessagesDomState(doc(`
      <div id="s_m_Content_Content_ListGridSelectionTree"></div>
      <div id="s_m_Content_Content_MessageThreadCtrl_messageThreadHeaderDiv"></div>`));
    assert.equal(thread.hasThreadHeader, true);
    assert.equal(isPlainListDom(thread), false);
    const compose = readMessagesDomState(doc(`
      <div id="s_m_Content_Content_ListGridSelectionTree"></div>
      <input id="s_m_Content_Content_MessageThreadCtrl_addRecipientDD_inp">`));
    assert.equal(compose.hasComposeControls, true);
    assert.equal(isPlainListDom(compose), false);
  });

  test('postback marker window', () => {
    assert.equal(postbackIsRecent(null, NOW), false);
    assert.equal(postbackIsRecent(NOW - 500, NOW), true);
    assert.equal(postbackIsRecent(NOW + 500, NOW), false); // clock skew: ignore future markers
    assert.equal(postbackIsRecent(NOW - 60_000, NOW), false);
  });
});
