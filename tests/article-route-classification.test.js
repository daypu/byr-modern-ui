'use strict';

// Regression test for: getActions() clones reply/post/edit/delete links that
// navigate to compose subroutes of an article (e.g. .../article/board/id/reply,
// or the hash form .../#!article/board/id/edit). isArticleRoute() used to match
// any "/article/" path, so visiting those compose subroutes wrongly activated
// the modern article renderer and its up-to-8s preload overlay. Classic BBS
// routers may also place the action immediately after "/article/" instead of
// after board/id (e.g. .../article/reply/board/id), so both the action-last
// and action-first shapes must be excluded, in both pathname and hash forms.
// This test extracts the ACTUAL `isArticleRoute` function verbatim from
// byr-modern-ui.user.js — it does not reimplement its routing logic.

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

function isArticleRouteFor(urlLike) {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const body = [
    extractFunctionSource(source, 'isArticleRoute'),
    'return isArticleRoute();',
  ].join('\n');
  const url = new URL(urlLike);
  // eslint-disable-next-line no-new-func -- sandboxed eval of the real source, no reimplementation
  return new Function('location', body)({ pathname: url.pathname, hash: url.hash });
}

// --- genuine article views: isArticleRoute() must return true --------------

const ARTICLE_URL_CASES = [
  { label: 'normal article URL', url: 'https://bbs.byr.cn/article/testboard/100010' },
  { label: 'normal article URL with pagination query', url: 'https://bbs.byr.cn/article/testboard/100010?p=2' },
  { label: 'hash article URL', url: 'https://bbs.byr.cn/#!article/testboard/100010' },
  { label: 'hash article URL with pagination query', url: 'https://bbs.byr.cn/#!article/testboard/100010?p=2' },
];

for (const { label, url } of ARTICLE_URL_CASES) {
  test(`isArticleRoute() returns true for a ${label}`, () => {
    // Given: a real article detail page URL (pathname or hash-routed form).
    // When: the UI classifies the current route.
    const result = isArticleRouteFor(url);

    // Then: the route is recognized as a genuine article view.
    assert.strictEqual(result, true, `${label} must be classified as an article route`);
  });
}

// --- compose subroutes: isArticleRoute() must return false -----------------
// Table-driven across both route shapes (action-last, action-first) and both
// URL forms (normal pathname, hash-routed), for every compose action.

const COMPOSE_ACTIONS = ['reply', 'post', 'edit', 'delete'];

const ROUTE_SHAPES = [
  {
    shape: 'action-last',
    segments: (action) => `testboard/100010/${action}`,
  },
  {
    shape: 'action-first',
    segments: (action) => `${action}/testboard/100010`,
  },
];

const URL_FORMS = [
  { form: 'normal-path', build: (segments) => `https://bbs.byr.cn/article/${segments}` },
  { form: 'hash', build: (segments) => `https://bbs.byr.cn/#!article/${segments}` },
];

const COMPOSE_SUBROUTE_CASES = COMPOSE_ACTIONS.flatMap((action) =>
  ROUTE_SHAPES.flatMap(({ shape, segments }) =>
    URL_FORMS.map(({ form, build }) => ({
      action,
      shape,
      form,
      url: build(segments(action)),
    }))
  )
);

for (const { action, shape, form, url } of COMPOSE_SUBROUTE_CASES) {
  test(`isArticleRoute() returns false for a ${form} ${shape} "${action}" compose subroute`, () => {
    // Given: a compose link cloned by getActions() pointing at the article's
    // own reply/post/edit/delete subroute, with the action segment either
    // after board/id (action-last) or right after "article/" (action-first).
    // When: the UI classifies this compose subroute.
    const result = isArticleRouteFor(url);

    // Then: it must NOT be treated as an article route, so the preload
    // overlay and modern renderer stay inactive.
    assert.strictEqual(result, false, `${form} ${shape} /${action} subroute must not be an article route`);
  });
}

test('isArticleRoute() returns false for non-article routes', () => {
  // Given: a board listing URL, unrelated to any article.
  const url = 'https://bbs.byr.cn/board/testboard';

  // When: the UI classifies this route.
  const result = isArticleRouteFor(url);

  // Then: it is not an article route.
  assert.strictEqual(result, false, 'board routes must not be classified as article routes');
});

// The vote endpoints live under /article/ but answer with JSON, not a page.
// Treating them as article routes paints the site background over the JSON
// viewer, which in dark mode renders as black text on a near-black page and
// reads as a hung, blank tab.
for (const [endpoint, description] of [
  ['https://bbs.byr.cn/article/Talking/ajax_voteup/6454015.json', 'upvote endpoint'],
  ['https://bbs.byr.cn/article/Talking/ajax_votedown/6454015.json', 'downvote endpoint'],
]) {
  test(`isArticleRoute() returns false for the ${description}`, () => {
    // Given: a vote API URL that happens to sit under /article/.

    // When: the UI classifies this route.
    const result = isArticleRouteFor(endpoint);

    // Then: it is not treated as a readable article page.
    assert.strictEqual(result, false, `${endpoint} returns JSON and must not be decorated`);
  });
}

test('a board hash takes precedence over the previous article pathname', () => {
  assert.equal(isArticleRouteFor('https://bbs.byr.cn/article/Talking/123?p=2#!board/Talking'), false);
});

test('the new frontend never activates the classic article renderer', () => {
  assert.equal(isArticleRouteFor('https://bbs.byr.cn/n/article/Talking/123'), false);
  assert.equal(isArticleRouteFor('https://bbs.byr.cn/n/#!article/Talking/123'), false);
});
