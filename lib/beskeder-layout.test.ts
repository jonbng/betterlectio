import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chatPanes, listPaneWidth, RAIL_WIDTH } from './beskeder-layout';

describe('chatPanes', () => {
  test('600 px: one pane, back arrow in thread and compose', () => {
    assert.deepEqual(chatPanes(600, 'list'), { rail: false, list: true, main: false, folderMenu: true, backToList: false, listWidth: null });
    assert.deepEqual(chatPanes(600, 'thread'), { rail: false, list: false, main: true, folderMenu: true, backToList: true, listWidth: null });
    assert.equal(chatPanes(600, 'compose').backToList, true);
  });

  test('740 px and 900 px: list (300/330 px) + conversation, folders as a dropdown', () => {
    for (const [width, listWidth] of [[740, 300], [900, 330]] as const) {
      const panes = chatPanes(width, 'thread');
      assert.equal(panes.list, true, `${width}`);
      assert.equal(panes.main, true, `${width}`);
      assert.equal(panes.rail, false, `${width}`);
      assert.equal(panes.folderMenu, true, `${width}`);
      assert.equal(panes.backToList, false, `${width}`);
      assert.equal(panes.listWidth, listWidth, `${width}`);
    }
  });

  test('1100 px and 1400 px: rail + list + conversation', () => {
    assert.deepEqual(chatPanes(1100, 'thread'), { rail: true, list: true, main: true, folderMenu: false, backToList: false, listWidth: 380 });
    assert.deepEqual(chatPanes(1400, 'list'), { rail: true, list: true, main: true, folderMenu: false, backToList: false, listWidth: 440 });
  });

  test('1440 px window (≈ 1152 px shell): rail 240, list 420, conversation ≥ 480 px', () => {
    const shell = 1440 - 256 - 32;
    const panes = chatPanes(shell, 'thread');
    assert.equal(panes.rail, true);
    assert.equal(RAIL_WIDTH, 240);
    assert.equal(panes.listWidth, 420);
    assert.ok(shell - RAIL_WIDTH - (panes.listWidth ?? 0) >= 480);
  });

  test('every rail width leaves the conversation ≥ 480 px', () => {
    for (let width = 1100; width <= 1600; width += 10) {
      assert.ok(width - RAIL_WIDTH - listPaneWidth(width) >= 480, `${width}`);
    }
  });

  test('1000 px window (255 px app sidebar): one pane with "← Beskeder"; 1280 px: list + conversation', () => {
    // 1000 − 255 sidebar − 32 gutters ≈ 713 px of shell: one pane, but the header says "← Beskeder".
    assert.equal(chatPanes(713, 'thread').backToList, true);
    // 1280 px window: ≈ 993 px shell → list + conversation.
    const wide = chatPanes(993, 'thread');
    assert.equal(wide.list && wide.main, true);
  });
});
