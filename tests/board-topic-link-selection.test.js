'use strict';

// Regression test for: board topic card selects an article METADATA link
// (a post time like "18:04:23" or a post date like "2026-07-13") instead of
// the real article title link inside the same row.
// This test evaluates the ACTUAL `text`, `articleHref`, and `topicAnchorIn`
// functions extracted verbatim from byr-modern-ui.user.js — it does not
// reimplement their filter/sort logic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');

function extractFunctionSource(source, functionName) {
  const signature = new RegExp(`function\\s+${functionName}\\s*\\([^)]*\\)\\s*\\{`);
  const match = signature.exec(source);
  assert.ok(match, `expected to find function ${functionName}(...) in ${SOURCE_PATH}`);

  let depth = 0;
  let end = -1;
  for (let i = match.index; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end !== -1, `expected to find closing brace for ${functionName}`);
  return source.slice(match.index, end);
}

function loadBoardFunctions() {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const body = [
    extractFunctionSource(source, 'text'),
    extractFunctionSource(source, 'articleHref'),
    extractFunctionSource(source, 'topicAnchorIn'),
    'return { text, articleHref, topicAnchorIn };',
  ].join('\n');
  // eslint-disable-next-line no-new-func -- sandboxed eval of the real source, no reimplementation
  return new Function(body)();
}

// Minimal DOM stand-ins covering only the subset of the DOM API that
// topicAnchorIn() touches (querySelectorAll + getAttribute + textContent).
// These carry no selection logic of their own.
class FakeAnchor {
  constructor(href, textContent) {
    this.href = href;
    this.textContent = textContent;
  }

  getAttribute(name) {
    return name === 'href' ? this.href : null;
  }
}

class FakeRow {
  constructor(anchors) {
    this.anchors = anchors;
  }

  querySelectorAll(selector) {
    assert.strictEqual(selector, 'a[href]', 'topicAnchorIn is expected to query a[href] only');
    return this.anchors;
  }
}

// Table: each row is a metadata link whose text is longer than the real
// title and currently wins the length-descending sort in topicAnchorIn().
const METADATA_CASES = [
  { label: 'time "18:04:23"', href: '/article/test-board/100001?last=1', metaText: '18:04:23' },
  { label: 'date "2026-07-13"', href: '/article/test-board/100002?posted=1', metaText: '2026-07-13' },
];

for (const { label, href, metaText } of METADATA_CASES) {
  test(`board row selects the real title over a ${label} metadata link`, () => {
    const { text, topicAnchorIn } = loadBoardFunctions();

    // Given: a board row (makeTopicCard()-style) with a real short title
    // link plus a competing article metadata link showing this case's label.
    const titleAnchor = new FakeAnchor('/article/test-board/100001', 'Notice');
    const metaAnchor = new FakeAnchor(href, metaText);
    const row = new FakeRow([titleAnchor, metaAnchor]);

    // When: the board UI resolves which anchor represents the topic link.
    const selected = topicAnchorIn(row);

    // Then: the real title link must be chosen, not the metadata link.
    assert.strictEqual(
      text(selected),
      'Notice',
      `topicAnchorIn should prefer the real title over the ${label} metadata link`
    );
  });
}

test('board row with only metadata article links returns null so the observer can retry', () => {
  const { topicAnchorIn } = loadBoardFunctions();

  // Given: a board row where every article link is pure metadata (no title yet).
  const timeAnchor = new FakeAnchor('/article/test-board/100003?last=1', '18:04:23');
  const dateAnchor = new FakeAnchor('/article/test-board/100003?posted=1', '2026-07-13');
  const row = new FakeRow([timeAnchor, dateAnchor]);

  // When: the board UI resolves which anchor represents the topic link.
  const selected = topicAnchorIn(row);

  // Then: no anchor qualifies, so the row is skipped until a title link exists.
  assert.strictEqual(selected, null, 'topicAnchorIn should return null when only metadata links exist');
});
