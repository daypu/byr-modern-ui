'use strict';

// Regression test for: paginated article threads lose their real "楼主"
// (original poster). mountView() currently does `const first = parsed[0]`
// unconditionally, so on page 2+ the first *reply* on that page gets
// rendered as the thread starter instead of the actual original post.
// This test extracts the ACTUAL `firstArticlePageUrl` and `resolveThreadPosts`
// functions verbatim from byr-modern-ui.js — it does not reimplement their
// logic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.js');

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

function loadPaginationFunctions() {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const body = [
    extractFunctionSource(source, 'firstArticlePageUrl'),
    extractFunctionSource(source, 'resolveThreadPosts'),
    'return { firstArticlePageUrl, resolveThreadPosts };',
  ].join('\n');
  // eslint-disable-next-line no-new-func -- sandboxed eval of the real source, no reimplementation
  return new Function(body)();
}

function makePost(fingerprint, floor) {
  return { fingerprint, floor };
}

// --- firstArticlePageUrl(urlLike) ------------------------------------------

const URL_CASES = [
  {
    label: 'normal query ?p=2',
    input: 'https://bbs.byr.cn/article/testboard/100010?p=2&from=list',
  },
  {
    label: 'hash query ?p=3',
    input: 'https://bbs.byr.cn/#!article/testboard/100010?p=3&from=list',
  },
];

for (const { label, input } of URL_CASES) {
  test(`firstArticlePageUrl() turns a ${label} into a page-one URL, keeping other params`, () => {
    const { firstArticlePageUrl } = loadPaginationFunctions();

    // Given: an article URL deep-linked to a non-first page, carrying an
    // unrelated tracking param that must survive the rewrite.
    // When: the UI derives the page-one URL for this same article.
    const result = firstArticlePageUrl(input);
    const url = new URL(result);

    // Then: the page marker is gone (page one carries no ?p=) while the
    // article route and the unrelated param are preserved untouched.
    assert.match(url.href, /testboard\/100010/, 'article route must be unchanged');
    assert.doesNotMatch(`${url.search}${url.hash}`, /[?&]p=\d+/, 'no page number may remain anywhere in the URL');
    assert.match(`${url.search}${url.hash}`, /from=list/, 'unrelated param must be preserved');
  });
}

// --- resolveThreadPosts(posts, pageNumber, recoveredOriginal) --------------

test('page 1 uses the first post as the thread and slices the rest as comments', () => {
  const { resolveThreadPosts } = loadPaginationFunctions();

  // Given: three parsed posts straight from page one, no recovery needed.
  const op = makePost('op-fp', '楼主');
  const reply1 = makePost('r1-fp', '2 楼');
  const reply2 = makePost('r2-fp', '3 楼');
  const posts = [op, reply1, reply2];

  // When: the thread is resolved for page 1 with no recovered original.
  const { threadPost, comments } = resolveThreadPosts(posts, 1, null);

  // Then: the first post is the thread; every remaining post is a comment.
  assert.strictEqual(threadPost, op, 'page 1 thread must be the first post');
  assert.deepStrictEqual(comments, [reply1, reply2], 'page 1 comments must be every post after the first');
});

test('page 2 with a fetched original uses it as the thread and keeps every page-2 reply', () => {
  const { resolveThreadPosts } = loadPaginationFunctions();

  // Given: page-2 replies (neither duplicates the real OP) plus an original
  // post recovered by separately fetching page one.
  const recoveredOriginal = makePost('op-fp', '楼主');
  const reply1 = makePost('r11-fp', '11 楼');
  const reply2 = makePost('r12-fp', '12 楼');
  const posts = [reply1, reply2];

  // When: the thread is resolved for page 2 with that recovered original.
  const { threadPost, comments } = resolveThreadPosts(posts, 2, recoveredOriginal);

  // Then: the recovered original becomes the thread and both page-2 replies
  // remain — page 2's own first entry is never mistaken for the OP.
  assert.strictEqual(threadPost, recoveredOriginal, 'page 2 thread must be the recovered original');
  assert.deepStrictEqual(comments, [reply1, reply2], 'every page-2 reply must be kept as a comment');
});

test('page 2 where the original is duplicated removes only that duplicate by fingerprint', () => {
  const { resolveThreadPosts } = loadPaginationFunctions();

  // Given: page 2 happens to re-render the OP (same fingerprint as the
  // recovered original) ahead of its own genuine reply.
  const recoveredOriginal = makePost('op-fp', '楼主');
  const duplicateOfOriginal = makePost('op-fp', '楼主');
  const reply1 = makePost('r11-fp', '11 楼');
  const posts = [duplicateOfOriginal, reply1];

  // When: the thread is resolved for page 2 with the recovered original.
  const { threadPost, comments } = resolveThreadPosts(posts, 2, recoveredOriginal);

  // Then: only the duplicate is dropped from comments; the genuine reply stays.
  assert.strictEqual(threadPost, recoveredOriginal, 'page 2 thread must be the recovered original');
  assert.deepStrictEqual(comments, [reply1], 'the duplicated original must be removed, the real reply kept');
});

test('page 2 with no recovered original promotes nobody and keeps all replies', () => {
  const { resolveThreadPosts } = loadPaginationFunctions();

  // Given: page-2 replies but the separate page-one fetch that would have
  // recovered the real OP failed (or was never attempted).
  const reply1 = makePost('r11-fp', '11 楼');
  const reply2 = makePost('r12-fp', '12 楼');
  const posts = [reply1, reply2];

  // When: the thread is resolved for page 2 with no recovered original.
  const { threadPost, comments } = resolveThreadPosts(posts, 2, null);

  // Then: nobody is promoted to thread starter — this is the exact bug
  // mountView has today via `const first = parsed[0]` — and every
  // page-2 reply is preserved unpromoted.
  assert.strictEqual(threadPost, null, 'without a recovered original, no post should be promoted to thread');
  assert.deepStrictEqual(comments, [reply1, reply2], 'all page-2 replies must be preserved unpromoted');
});
