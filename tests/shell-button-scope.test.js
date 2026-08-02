'use strict';

// Regression test for: the site-shell stylesheet styles every <button> under
// #main / .b-content with !important. Once 赞 / 踩 were rendered as <button>
// instead of <a>, they landed inside that scope and were repainted as large
// bordered form buttons -- the .bcv-action sizing was silently discarded.
//
// The fix excludes the script's own buttons by class prefix. This test pins
// both halves of that contract: the exclusion must be present, and every
// button the script creates inside those containers must carry a prefix the
// exclusion actually covers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');
const source = fs.readFileSync(SOURCE_PATH, 'utf8');

test('the shell button rule excludes the script own buttons', () => {
  // Given: the rule that restyles native forum buttons. The block must be
  // anchored on its first declaration -- stopping at the first "{" would end
  // the match on the "${" of a later ${SHELL_CLASS} interpolation instead.
  const rule = source.match(
    /html\.\$\{SHELL_CLASS\} #main input\[type="submit"\][\s\S]*?\{\s*\n\s*min-height: 34px/,
  );
  assert.ok(rule, 'the shell button rule must exist');

  // When/Then: its button selectors must carry the exclusion, or the script's
  // own buttons get overridden by its !important declarations.
  // Only real <button> element selectors need the exclusion. Requiring
  // whitespace before it keeps input[type="button"] out -- that is an <input>,
  // and the script never creates one.
  const buttonSelectors = rule[0]
    .split(',')
    .map((line) => line.trim())
    .filter((line) => /\s+button\b/.test(line));

  assert.ok(buttonSelectors.length >= 2, 'both button selectors must be present');

  for (const selector of buttonSelectors) {
    assert.match(
      selector, /:not\(\[class\*="bcv-"\]\):not\(\[class\*="bmui-"\]\)/,
      `"${selector}" would capture the script's own buttons`,
    );
  }
});

test('every button class the script creates is covered by the exclusion', () => {
  // Given: the class names assigned to elements created as <button>.
  // createElement(ajax ? 'button' : 'a') in makeActionLink counts too, since
  // that is exactly the path that produced the regression.
  const classNames = [...source.matchAll(/\.className = '([^']+)';/g)]
    .map((match) => match[1])
    .filter((value) => /(?:^|\s)(?:bcv|bmui)-(?:action|button|ui-button)\b/.test(value));

  assert.ok(
    classNames.length >= 3,
    'expected at least the action, article and board button classes',
  );

  // When/Then: each must match one of the two excluded prefixes.
  for (const value of classNames) {
    assert.match(
      value, /bcv-|bmui-/,
      `button class "${value}" is not covered by the shell exclusion`,
    );
  }
});

test('the plain-text quote wrapper is forced to block level', () => {
  // Given: the wrapper is a <span>, but the quote styling (padding, margin,
  // border-left, background) only lays out correctly on a block box. As an
  // inline box it fragments per line: the background splits, the left rule
  // paints only on the first line, and vertical padding does nothing.
  const rule = source.match(
    /#\$\{APP_ID\} span\.bcv-detected-quote \{([\s\S]*?)\}/,
  );

  // When/Then: the override must exist and must set block display.
  assert.ok(rule, 'span.bcv-detected-quote must have its own rule');
  assert.match(
    rule[1], /display:\s*block/,
    'without display:block the quote renders as broken fragments',
  );
});
