'use strict';

// The native BYR stylesheet paints several surfaces outside the selectors that
// originally received the dark theme. Keep the actual DOM ownership here so a
// future theme refactor cannot regress to black text on black or white panels.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');
const source = fs.readFileSync(SOURCE_PATH, 'utf8');

test('dark theme owns the native left navigation surface and links', () => {
  // Given: BYR renders the board navigation under #menu > #xlist, outside #main.
  // When/Then: both theme attributes must cover its surface and its anchors.
  assert.match(source, /data-bmui-theme="dark"\][^{}]*#menu/);
  assert.match(source, /data-bmui-theme="dark"\][^{}]*#xlist/);
  assert.match(source, /#menu #xlist a[\s\S]*?color:\s*var\(--bmui-text-2\)\s*!important/);
});

test('dark theme owns native board-list, m-table and article surfaces', () => {
  // Given: the stock stylesheet puts white backgrounds on these table cells.
  // When/Then: the override must explicitly recolour cells, not only ancestors.
  for (const selector of ['#main .board-list td', '#main .m-table td', '#main .article td', '#main .a-wrap .a-body td']) {
    assert.match(
      source,
      new RegExp(`${selector.replace(/[.#]/g, '\\$&')}[\\s\\S]*?background-color:\\s*var\\(--bmui-surface\\)\\s*!important`),
      `${selector} must receive a dark surface`,
    );
  }
});

test('dark theme owns the modern comment module background', () => {
  // Given: the generated comments module sits inside the native white content shell.
  // When/Then: its root and repeated surfaces must be explicitly dark.
  assert.match(source, /#\$\{ARTICLE_APP_ID\}[\s\S]*?background-color:\s*var\(--bmui-bg\)\s*!important/);
  assert.match(source, /#\$\{ARTICLE_APP_ID\} \.bcv-comments[\s\S]*?background-color:\s*var\(--bmui-surface\)\s*!important/);
});
