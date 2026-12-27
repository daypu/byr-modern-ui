'use strict';

// Regression test for: on article page 2+, recovering the real "楼主"
// (original poster) fetched a hash-routed URL (#!article/board/id) whose
// fragment is never sent over HTTP, so the request silently landed on the
// site root instead of page one and the OP became unrecoverable.
// firstArticlePageUrl() must rewrite that hash form into a direct,
// fetchable /article/board/id pathname URL. This test extracts the ACTUAL
// `firstArticlePageUrl`, `resolveThreadPosts`, and `parseTotalCommentCount`
// functions verbatim from byr-modern-ui.user.js — it does not reimplement their
// logic.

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

function loadCommentCountFunctions() {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const body = [
    extractFunctionSource(source, 'parseTotalCommentCount'),
    'return { parseTotalCommentCount };',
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
  test(`firstArticlePageUrl() turns a ${label} into a fetchable page-one URL, keeping other params`, () => {
    const { firstArticlePageUrl } = loadPaginationFunctions();

    // Given: an article URL deep-linked to a non-first page, carrying an
    // unrelated tracking param that must survive the rewrite.
    // When: the UI derives the page-one URL for this same article.
    const result = firstArticlePageUrl(input);
    const url = new URL(result);

    // Then: the result is a direct, HTTP-fetchable page-one URL — the
    // fragment (never sent over HTTP) must not carry the routing info that
    // the hash form relies on. The page marker is gone while the article
    // route and the unrelated param are preserved untouched.
    assert.strictEqual(url.pathname, '/article/testboard/100010', 'must be a direct fetchable article pathname');
    assert.strictEqual(url.hash, '', 'the hash must be empty so the URL is fetchable over HTTP');
    assert.doesNotMatch(`${url.search}${url.hash}`, /[?&]p=\d+/, 'no page number may remain anywhere in the URL');
    assert.match(url.search, /from=list/, 'unrelated param must be preserved in the search query');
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

  // Then: nobody is promoted to thread starter when page-one recovery
  // genuinely fails, and every page-2 reply is preserved unpromoted.
  assert.strictEqual(threadPost, null, 'without a recovered original, no post should be promoted to thread');
  assert.deepStrictEqual(comments, [reply1, reply2], 'all page-2 replies must be preserved unpromoted');
});

// --- parseTotalCommentCount(value) ------------------------------------------
// Regression test for: both visible comment counts (toolbar and "全部评论"
// heading) use current-page comments.length instead of the thread's total
// reply count. parseTotalCommentCount() reads the native article metadata
// label (贴数/文章数) and turns it into a total-comments figure by
// subtracting the original post itself.

const TOTAL_COUNT_CASES = [
  { label: '贴数：23 (full-width colon)', value: '贴数：23', expected: 22 },
  { label: '文章数: 1 (ascii colon, single post thread)', value: '文章数: 1', expected: 0 },
];

for (const { label, value, expected } of TOTAL_COUNT_CASES) {
  test(`parseTotalCommentCount() reads "${label}" as ${expected} total comments`, () => {
    const { parseTotalCommentCount } = loadCommentCountFunctions();

    // Given: native article page text carrying the authoritative post-count
    // label the classic BBS renders (total posts, including the OP itself).
    // When: the modern view parses that label into a total-comments figure.
    const result = parseTotalCommentCount(value);

    // Then: the count is total posts minus the original post itself.
    assert.strictEqual(result, expected, `"${value}" must resolve to ${expected} total comments`);
  });
}

test('parseTotalCommentCount() returns null when no 贴数/文章数 label is present', () => {
  const { parseTotalCommentCount } = loadCommentCountFunctions();

  // Given: page text with no authoritative post-count label at all.
  const value = '文章主题：随便聊聊 发信人：someone';

  // When: the modern view tries to parse a total-comments figure from it.
  const result = parseTotalCommentCount(value);

  // Then: there is nothing to trust, so the caller must fall back itself.
  assert.strictEqual(result, null, 'absent label must yield null, not a guessed number');
});

test('parseTotalCommentCount() ignores unrelated numbers that are not labelled 贴数/文章数', () => {
  const { parseTotalCommentCount } = loadCommentCountFunctions();

  // Given: page text containing numbers next to unrelated labels (a floor
  // marker and a like count), but no genuine 贴数/文章数 label.
  const value = '第 12 楼 赞(5) 踩(0)';

  // When: the modern view tries to parse a total-comments figure from it.
  const result = parseTotalCommentCount(value);

  // Then: none of those unrelated numbers are mistaken for the post count.
  assert.strictEqual(result, null, 'unrelated numbers must never be mistaken for the 贴数/文章数 label');
});

test('first-page recovery drops floor anchors and supports slash-prefixed hash routes', () => {
  const { firstArticlePageUrl } = loadPaginationFunctions();
  for (const url of [
    'https://bbs.byr.cn/article/Job/100?p=2#floor12',
    'https://bbs.byr.cn/#!/article/Job/100?p=3',
    'https://bbs.byr.cn/board/Job?p=4#!article/Job/100?p=2',
  ]) {
    assert.equal(firstArticlePageUrl(url), 'https://bbs.byr.cn/article/Job/100');
  }
});

test('the active hash route owns the page number even if the old URL has a query', () => {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const getPage = new Function('location', extractFunctionSource(source, 'getPageNumber') + '\nreturn getPageNumber();');
  for (const [path, page] of [
    ['/board/Job?p=7#!article/Job/100?p=2', 2],
    ['/board/Job?p=7#!article/Job/100', 1],
    ['/article/Job/100?p=7#floor63', 7],
    ['/article/Job/100?p=9007199254740992', 1],
    ['/article/Job/100?p=-1', 1],
  ]) {
    assert.equal(getPage(new URL(path, 'https://bbs.byr.cn')), page);
  }
});
