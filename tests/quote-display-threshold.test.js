'use strict';

// Long quoted replies should not be faded after only a short paragraph.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');
const source = fs.readFileSync(SOURCE_PATH, 'utf8');

test('long-quote detection waits for a genuinely long quote', () => {
  const threshold = source.match(/const LONG_QUOTE_THRESHOLD = (\d+);/);
  assert.ok(threshold, 'the long-quote threshold must be explicit');
  assert.ok(Number(threshold[1]) >= 300, 'normal quoted paragraphs must stay fully visible');

  const usages = source.match(/\.length > LONG_QUOTE_THRESHOLD/g) || [];
  assert.strictEqual(usages.length, 3, 'element and text quote paths must share the threshold');
});

test('collapsed long quotes keep a generous readable preview', () => {
  const rule = source.match(
    /#\$\{APP_ID\} \.bcv-long-quote \{([\s\S]*?)\}/,
  );
  assert.ok(rule, 'the collapsed long-quote rule must exist');

  const height = rule[1].match(/max-height:\s*(\d+)px/);
  assert.ok(height, 'the collapsed preview must have a stable height');
  assert.ok(Number(height[1]) >= 200, 'the preview must show more than a few lines');
  assert.match(rule[1], /linear-gradient\(#000 8[0-9]%/, 'the fade should start near the bottom');
});
