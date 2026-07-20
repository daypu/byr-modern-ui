'use strict';

// Regression tests for article-page chrome handling and pager math:
// 1. boardHomeUrl() builds the board-index URL for the toolbar home link.
// 2. isArticleChromeText() detects the native share/count/pager/jump strip
//    that must be hidden when the modern view mounts.
// 3. resolvePagerLast() derives the last page ONLY from real page numbers.
//    The old body-text heuristic concatenated adjacent pager anchors
//    (<a>1</a><a>2</a> -> "12") and invented a phantom page 12.
// These tests extract the ACTUAL functions verbatim from byr-modern-ui.user.js —
// they do not reimplement their logic.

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

function loadFunction(functionName) {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const body = [
    extractFunctionSource(source, functionName),
    `return ${functionName};`,
  ].join('\n');
  // eslint-disable-next-line no-new-func -- sandboxed eval of the real source, no reimplementation
  return new Function(body)();
}

// --- boardHomeUrl(urlLike) --------------------------------------------------

const HOME_URL_CASES = [
  {
    label: 'hash article route keeps SPA navigation',
    input: 'https://bbs.byr.cn/#!article/Job/2241323?p=16',
    expected: 'https://bbs.byr.cn/#!board/Job',
  },
  {
    label: 'path article route uses the direct board path',
    input: 'https://bbs.byr.cn/article/Job/2241323?p=2',
    expected: 'https://bbs.byr.cn/board/Job',
  },
];

for (const { label, input, expected } of HOME_URL_CASES) {
  test(`boardHomeUrl() ${label}`, () => {
    const boardHomeUrl = loadFunction('boardHomeUrl');

    // Given: an article URL deep inside a paginated thread.
    // When: the toolbar derives the board-index destination.
    const result = boardHomeUrl(input);

    // Then: the link points at page one of the same board.
    assert.strictEqual(result, expected);
  });
}

test('boardHomeUrl() returns empty for non-article routes', () => {
  const boardHomeUrl = loadFunction('boardHomeUrl');

  // Given: a board index URL that has no article segment.
  // When: the toolbar asks for a home destination.
  const result = boardHomeUrl('https://bbs.byr.cn/board/Job');

  // Then: there is no home link to render.
  assert.strictEqual(result, '', 'non-article routes must yield an empty URL');
});

// --- isArticleChromeText(value) ---------------------------------------------

const CHROME_TEXT_CASES = [
  { label: 'share strip', value: '分享到: 微博 人人 豆瓣', expected: true },
  { label: 'count plus pager with concatenated anchors', value: '贴数:13 分页:<<12', expected: true },
  { label: 'jump button', value: '跳', expected: true },
  { label: 'pager-only strip', value: '分页: 1 2 3', expected: true },
  { label: 'native quick-reply header', value: '快捷回复', expected: false },
  { label: 'floor marker', value: '第 12 楼', expected: false },
  { label: 'ordinary post prose', value: '今天路过分享到一个好消息，大家快来看看', expected: false },
  { label: 'overlong text mentioning 分页', value: `分页：${'很长的正文内容 '.repeat(30)}`, expected: false },
];

for (const { label, value, expected } of CHROME_TEXT_CASES) {
  test(`isArticleChromeText() marks ${label} as ${expected ? 'chrome' : 'content'}`, () => {
    const isArticleChromeText = loadFunction('isArticleChromeText');

    // Given: text content taken from a candidate native container.
    // When: the modern view decides whether to hide it as page chrome.
    const result = isArticleChromeText(value);

    // Then: only the share/count/pager/jump strip qualifies.
    assert.strictEqual(result, expected, `"${value.slice(0, 40)}" must be ${expected}`);
  });
}

// --- resolvePagerLast(pageNumbers, current) ---------------------------------

test('resolvePagerLast() uses only real anchor-derived page numbers', () => {
  const resolvePagerLast = loadFunction('resolvePagerLast');

  // Given: a 2-page thread whose native pager links yield pages [1, 2].
  // The retired text heuristic would have also fed a bogus 12 from the
  // concatenated "<a>1</a><a>2</a>" textContent.
  // When: the pager derives its last page.
  const result = resolvePagerLast([1, 2], 2);

  // Then: the last page is 2 — no phantom page 12 exists anywhere.
  assert.strictEqual(result, 2, 'a 2-page thread must end at page 2');
});

test('resolvePagerLast() falls back to the current page when nothing is known', () => {
  const resolvePagerLast = loadFunction('resolvePagerLast');

  // Given: no page numbers could be collected from the document.
  // When: the pager derives its last page while standing on page 5.
  const result = resolvePagerLast([], 5);

  // Then: the current page is the only trustworthy answer.
  assert.strictEqual(result, 5, 'empty input must fall back to the current page');
});

test('resolvePagerLast() ignores non-integer and out-of-range values', () => {
  const resolvePagerLast = loadFunction('resolvePagerLast');

  // Given: a noisy candidate list with fractions and negatives mixed in.
  // When: the pager derives its last page.
  const result = resolvePagerLast([2, 0.5, -3, 7], 1);

  // Then: only valid page numbers count, so the last page is 7.
  assert.strictEqual(result, 7, 'junk values must never become page numbers');
});
