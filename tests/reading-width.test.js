'use strict';

// Covers the adjustable reading width.
//
// Three things here are easy to get wrong and impossible to see locally:
//   1. A corrupt stored preference (hand-edited, or left over from an older
//      version that stored "880px") must not reach the DOM as a bogus
//      data-bcv4-width value, which would leave the layout with no width rule.
//   2. The per-mode rules carry an attribute selector, so they outrank the
//      narrow-screen rule unless it carries one too. Getting that backwards
//      means a phone silently obeys the desktop width preference.
//   3. Width used to come from two places -- a hardcoded 1000px container and
//      this variable -- so narrowing one left the other behind. Re-introducing
//      a hardcoded width would bring that back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE_PATH = path.join(__dirname, '..', 'byr-modern-ui.user.js');
const source = fs.readFileSync(SOURCE_PATH, 'utf8');

const modesLiteral = source.match(/const WIDTH_MODES = (\[[^\]]*\]);/);
assert.ok(modesLiteral, 'WIDTH_MODES must exist');

const normalizeStart = source.indexOf('function normalizeWidth(');
assert.notStrictEqual(normalizeStart, -1, 'normalizeWidth must exist');
const normalizeEnd = source.indexOf('}', normalizeStart);

const { WIDTH_MODES, normalizeWidth } = new Function(`
  const WIDTH_MODES = ${modesLiteral[1]};
  ${source.slice(normalizeStart, normalizeEnd + 1)}
  return { WIDTH_MODES, normalizeWidth };
`)();

test('normalizeWidth() falls back for values that are not modes', () => {
  // Given: values a corrupt or outdated preference could hold.
  const rejected = ['880px', '', null, undefined, 0, 'NARROW', 'auto', {}, []];

  // When/Then: each resolves to the default rather than reaching the DOM.
  for (const value of rejected) {
    assert.strictEqual(
      normalizeWidth(value), 'normal',
      `${JSON.stringify(value)} must not be used as a width mode`,
    );
  }
});

test('normalizeWidth() preserves every real mode', () => {
  // Given: the supported modes.

  // When/Then: a stored preference must survive a reload untouched.
  for (const mode of WIDTH_MODES) {
    assert.strictEqual(normalizeWidth(mode), mode);
  }
});

test('cycling the width visits every mode before repeating', () => {
  // Given: the cycle arithmetic used by the toolbar button.
  const seen = [];
  let current = 'normal';

  // When: the button is pressed once per mode.
  for (let press = 0; press < WIDTH_MODES.length; press += 1) {
    current = WIDTH_MODES[(WIDTH_MODES.indexOf(current) + 1) % WIDTH_MODES.length];
    seen.push(current);
  }

  // Then: every mode is reachable and the cycle closes.
  assert.deepStrictEqual([...seen].sort(), [...WIDTH_MODES].sort());
  assert.strictEqual(current, 'normal', 'the cycle must return to its start');
});

test('every non-default width mode has a CSS rule', () => {
  // Given: 'normal' is the value declared on the base rule, so only the
  // others need an override.
  const overrides = WIDTH_MODES.filter((mode) => mode !== 'normal');

  // When/Then: a mode with no rule would render at the default width while
  // the button claims it changed.
  for (const mode of overrides) {
    const pattern = new RegExp(
      `\\[data-bcv4-width="${mode}"\\][\\s\\S]{0,120}?--bcv-reading-width:`,
    );
    assert.match(source, pattern, `width mode "${mode}" has no CSS rule`);
  }
});

test('the narrow-screen rule can still override the width modes', () => {
  // Given: the mobile override inside the max-width media query.
  const mobile = source.match(
    /@media \(max-width: 680px\)[\s\S]*?(html\.\$\{ROOT_CLASS\}[^\s{]*)\s*\{\s*\n\s*--bcv-reading-width: 100%/,
  );
  assert.ok(mobile, 'the mobile reading-width override must exist');

  // When/Then: without an attribute selector it scores lower than the mode
  // rules and loses, leaving phones on the desktop preference.
  assert.match(
    mobile[1], /\[data-bcv4-width\]/,
    'the mobile override needs attribute-level specificity to win',
  );
});

test('the app container takes its width from the reading variable', () => {
  // Given: the container rule.
  const container = source.match(
    /#\$\{APP_ID\} \{\s*\n\s*width: ([^;]+);/,
  );
  assert.ok(container, 'the app container must set a width');

  // When/Then: a hardcoded value here would not follow the width control,
  // which is exactly the split that made narrowing look broken before.
  assert.match(
    container[1], /var\(--bcv-reading-width\)/,
    'the container width must follow --bcv-reading-width',
  );
  assert.doesNotMatch(
    container[1], /\d{3,4}px/,
    'a hardcoded pixel width reintroduces a second source of truth',
  );
});
