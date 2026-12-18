import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  COMPOSE_NEW_FLAG,
  COMPOSE_TO_KEY,
  composeUrl,
  consumeComposeNewFlag,
  consumeComposeSource,
  folderUrl,
  goToFolder,
  startNewMessage,
} from './beskeder-compose-nav';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  keys() { return [...this.map.keys()]; }
}

let storage: MemoryStorage;
let location: { origin: string; href: string };
const hadWindow = 'window' in globalThis;
const originalWindow = (globalThis as { window?: unknown }).window;

beforeEach(() => {
  storage = new MemoryStorage();
  location = { origin: 'https://www.lectio.dk', href: 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=1' };
  Object.defineProperty(globalThis, 'window', {
    value: { sessionStorage: storage, location },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  if (hadWindow) Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true });
  else delete (globalThis as { window?: unknown }).window;
});

describe('compose URLs', () => {
  test('Ny besked is a GET of Lectio\'s own ?type=nybesked link', () => {
    assert.equal(composeUrl('https://www.lectio.dk', '94'), 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked');
    assert.equal(composeUrl('https://www.lectio.dk', '94', 'S123'), 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked&sendids=S123');
  });

  test('ignores sendids that are not plain Lectio context ids', () => {
    assert.equal(composeUrl('https://www.lectio.dk', '94', 'S1&mappeid=-60'), 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked');
    assert.equal(composeUrl('https://www.lectio.dk', '94', ''), 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked');
  });

  test('folder URL is a GET of ?mappeid=', () => {
    assert.equal(folderUrl('https://www.lectio.dk', '94', '-80'), 'https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-80');
  });
});

describe('startNewMessage', () => {
  for (const source of ['list', 'thread', 'rail', 'compose', 'palette'] as const) {
    test(`from ${source}: navigates to ?type=nybesked, never a postback or a hand-over flag`, () => {
      startNewMessage('94', source);
      assert.equal(location.href, 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked');
      assert.equal(storage.getItem(COMPOSE_NEW_FLAG), null);
      assert.equal(storage.getItem(COMPOSE_TO_KEY), null);
      assert.equal(consumeComposeSource('?type=nybesked'), source);
      assert.equal(consumeComposeSource('?type=nybesked'), null, 'source is read once');
    });
  }

  test('profile "Skriv besked" passes the context id to Lectio as sendids', () => {
    startNewMessage('94', 'profile', 'T4711');
    assert.equal(location.href, 'https://www.lectio.dk/lectio/94/beskeder2.aspx?type=nybesked&sendids=T4711');
    assert.equal(storage.getItem(COMPOSE_TO_KEY), null);
  });

  test('a Lectio link with sendids counts as sendids, a reload as nothing', () => {
    assert.equal(consumeComposeSource('?type=nybesked&sendids=S1'), 'sendids');
    assert.equal(consumeComposeSource('?type=nybesked'), null);
  });

  test('the legacy flag is only cleared, never honoured', () => {
    storage.setItem(COMPOSE_NEW_FLAG, String(Date.now()));
    storage.setItem(COMPOSE_TO_KEY, JSON.stringify({ contextId: 'S1', name: 'x' }));
    assert.equal(consumeComposeNewFlag(), false);
    assert.equal(storage.getItem(COMPOSE_NEW_FLAG), null);
    assert.equal(storage.getItem(COMPOSE_TO_KEY), null);
  });
});

describe('goToFolder', () => {
  test('thread/compose folder switch is a GET of ?mappeid=', () => {
    goToFolder('94', '-80');
    assert.equal(location.href, 'https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-80');
  });
});
