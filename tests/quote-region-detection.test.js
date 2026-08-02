'use strict';

// Regression test for: quoted text inside the 精彩回复 section never received
// the quote highlight, because enhanceQuotes() only tagged <font>/<pre>/
// <blockquote> ELEMENTS and that section renders quotes as bare text plus
// <br>. The fix locates the quote by text instead, which means an off-by-one
// in the range calculation would swallow the author's own words into the
// quote block (or leave the quote unstyled). That range calculation is
// findQuoteRegion, extracted here VERBATIM from byr-modern-ui.user.js — this
// test does not reimplement its logic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');
const source = fs.readFileSync(SOURCE_PATH, 'utf8');

function extractBlock(startMarker) {
  const startIndex = source.indexOf(startMarker);
  assert.notStrictEqual(
    startIndex, -1,
    `${startMarker} must exist in byr-modern-ui.user.js`,
  );

  let depth = 0;
  let index = source.indexOf('{', startIndex);

  for (; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }

  return source.slice(startIndex, index + 1);
}

const patternLine = source.match(
  /const QUOTE_ATTRIBUTION_PATTERN\s*=\s*([\s\S]*?);/,
);
assert.ok(patternLine, 'QUOTE_ATTRIBUTION_PATTERN must exist');

const findQuoteRegion = new Function(`
  const QUOTE_ATTRIBUTION_PATTERN = ${patternLine[1]};
  ${extractBlock('function findQuoteRegion(')}
  return findQuoteRegion;
`)();

// The exact shape reported from a 精彩回复 card.
const REPORTED = '【 在 IWhisper#710 的大作中提到: 】\n: 搞理论数学的接不了啥项目吧';

test('findQuoteRegion() covers the attribution and its quoted lines', () => {
  // Given: a quote exactly as it appears in a featured reply.

  // When: the quote region is located.
  const region = findQuoteRegion(REPORTED);

  // Then: it spans the whole quote and nothing else.
  assert.ok(region, 'the reported quote must be detected');
  assert.strictEqual(REPORTED.slice(region.start, region.end), REPORTED);
});

test('findQuoteRegion() stops before the replier own words', () => {
  // Given: a quote followed by the author's actual reply.
  const text = `${REPORTED}\n\n数学系的横向确实少，但纵向经费不看这个。`;

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: the reply text stays outside the quote.
  assert.strictEqual(text.slice(region.start, region.end), REPORTED);
  assert.ok(
    !text.slice(region.start, region.end).includes('数学系的横向'),
    'the author\'s own reply must never be absorbed into the quote',
  );
});

test('findQuoteRegion() keeps every consecutive quoted line', () => {
  // Given: a multi-line quote, including a blank quoted line.
  const quote = [
    '【 在 alice 的大作中提到: 】',
    ': 第一行',
    '：第二行用的是全角冒号',
    ':',
    ': 第四行',
  ].join('\n');
  const text = `${quote}\n我的回复`;

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: all four quoted lines are inside, the reply is not.
  assert.strictEqual(text.slice(region.start, region.end), quote);
});

test('findQuoteRegion() detects a quote that follows leading text', () => {
  // Given: a reply that says something before quoting.
  const lead = '同意楼上。\n';
  const text = `${lead}${REPORTED}`;

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: the region starts at the attribution, not at the message start.
  assert.strictEqual(region.start, lead.length);
  assert.strictEqual(text.slice(region.start, region.end), REPORTED);
});

test('findQuoteRegion() returns null when there is no quote', () => {
  // Given: an ordinary reply with a colon in it.
  const text = '推荐这本书: 《具体数学》，讲得很清楚。';

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: nothing is treated as a quote.
  assert.strictEqual(region, null, 'plain replies must not be marked as quotes');
});

test('findQuoteRegion() ignores an attribution-like line without the brackets', () => {
  // Given: prose that merely mentions the phrase.
  const text = '他在群里的大作中提到过这个思路\n: 但没展开';

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: it is not a quote, because the 【】 markers are absent.
  assert.strictEqual(region, null, 'the 【】 markers are what make it a quote');
});

test('findQuoteRegion() handles an attribution with no quoted lines after it', () => {
  // Given: an attribution left on its own.
  const text = '【 在 bob 的大作中提到: 】\n没有引用行，直接开始说话。';

  // When: the quote region is located.
  const region = findQuoteRegion(text);

  // Then: only the attribution itself is covered.
  assert.strictEqual(
    text.slice(region.start, region.end),
    '【 在 bob 的大作中提到: 】',
  );
});
