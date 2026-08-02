'use strict';

// tools/inspect-featured-replies.js mirrors three pieces of logic from
// byr-modern-ui.user.js so it can report what those pieces actually do
// against the live DOM. If the mirror drifts, the diagnostic reports a
// result the real script never produced, which is worse than no diagnostic
// at all. This test pins the mirror to the original.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(ROOT, 'byr-modern-ui.user.js'), 'utf8');
const tool = fs.readFileSync(
  path.join(ROOT, 'tools', 'inspect-featured-replies.js'), 'utf8',
);

function extractFunction(source, name, label) {
  const startIndex = source.indexOf(`function ${name}(`);
  assert.notStrictEqual(startIndex, -1, `${name} must exist in ${label}`);

  let depth = 0;
  let index = source.indexOf('{', startIndex);

  for (; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }

  // Compare logic only. Indentation differs because the two copies sit at
  // different nesting levels, and failing over a blank line or a reworded
  // comment would make this test noise -- and noisy tests get ignored.
  return source
    .slice(startIndex, index + 1)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .join('\n');
}

function extractPattern(source, label) {
  const match = source.match(/const QUOTE_ATTRIBUTION_PATTERN\s*=\s*([\s\S]*?);/);
  assert.ok(match, `QUOTE_ATTRIBUTION_PATTERN must exist in ${label}`);
  return match[1].replace(/\s+/g, '');
}

test('the diagnostic mirrors findQuoteRegion verbatim', () => {
  // Given: the quote-range finder in the userscript and in the diagnostic.
  const original = extractFunction(script, 'findQuoteRegion', 'the userscript');
  const mirrored = extractFunction(tool, 'findQuoteRegion', 'the diagnostic');

  // When/Then: they must be character-identical once indentation is ignored.
  assert.strictEqual(
    mirrored, original,
    'tools/inspect-featured-replies.js has drifted from findQuoteRegion; '
    + 'its report would no longer describe what the userscript does',
  );
});

test('the diagnostic mirrors the attribution pattern verbatim', () => {
  // Given: the attribution regex in both files.
  const original = extractPattern(script, 'the userscript');
  const mirrored = extractPattern(tool, 'the diagnostic');

  // When/Then: an out-of-date copy would report the wrong match result.
  assert.strictEqual(
    mirrored, original,
    'QUOTE_ATTRIBUTION_PATTERN in the diagnostic no longer matches the userscript',
  );
});

test('the diagnostic mirrors the block-tag set used to rebuild text', () => {
  // Given: buildTextMap decides where newlines go based on this tag set, and
  // the reconstructed text is exactly what findQuoteRegion is fed.
  const originalTags = script
    .slice(script.indexOf('function buildTextMap('))
    .match(/new Set\(\[([\s\S]*?)\]\)/)[1]
    .match(/'[A-Z0-9]+'/g);

  const mirroredTags = tool
    .match(/const BLOCK_TAGS = new Set\(\[([\s\S]*?)\]\)/)[1]
    .match(/'[A-Z0-9]+'/g);

  // When/Then: a different tag set means different newlines, which silently
  // changes which lines count as quoted.
  assert.deepStrictEqual(
    mirroredTags, originalTags,
    'BLOCK_TAGS in the diagnostic differs from buildTextMap; the rebuilt '
    + 'text would break at different places than the userscript sees',
  );
});
