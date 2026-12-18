import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chatPanes } from './beskeder-layout';

describe('chatPanes', () => {
  test('600 px: one pane, back arrow in thread and compose', () => {
    assert.deepEqual(chatPanes(600, 'list'), { rail: false, list: true, main: false, folderMenu: true, backToList: false, listWidth: null });
    assert.deepEqual(chatPanes(600, 'thread'), { rail: false, list: false, main: true, folderMenu: true, backToList: true, listWidth: null });
    assert.equal(chatPanes(600, 'compose').backToList, true);
  });

  test('740 px and 900 px: list (300 px) + conversation, folders as a dropdown', () => {
    for (const width of [740, 900]) {
      const panes = chatPanes(width, 'thread');
      assert.equal(panes.list, true, `${width}`);
      assert.equal(panes.main, true, `${width}`);
      assert.equal(panes.rail, false, `${width}`);
      assert.equal(panes.folderMenu, true, `${width}`);
      assert.equal(panes.backToList, false, `${width}`);
      assert.equal(panes.listWidth, 300, `${width}`);
    }
  });

  test('1100 px and 1400 px: rail + list + conversation', () => {
    assert.deepEqual(chatPanes(1100, 'thread'), { rail: true, list: true, main: true, folderMenu: false, backToList: false, listWidth: 340 });
    assert.deepEqual(chatPanes(1400, 'list'), { rail: true, list: true, main: true, folderMenu: false, backToList: false, listWidth: 372 });
  });

  test('1000 px window (255 px app sidebar): one pane with "← Beskeder"; 1280 px: list + conversation', () => {
    // 1000 − 255 sidebar − 32 gutters ≈ 713 px of shell: one pane, but the header says "← Beskeder".
    assert.equal(chatPanes(713, 'thread').backToList, true);
    // 1280 px window: ≈ 993 px shell → list + conversation.
    const wide = chatPanes(993, 'thread');
    assert.equal(wide.list && wide.main, true);
  });
});
