'use strict';

// Regression test for: shape() returned the string '…' once past its depth
// limit, while every caller does shape(child).join(' '). Any featured reply
// nested more than three levels deep therefore threw
//   TypeError: shape(...).join is not a function
// and the whole diagnostic aborted before printing anything.
//
// shape() only touches childNodes / nodeType / tagName / className, so plain
// objects standing in for nodes are enough to exercise it under Node.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TOOL_PATH = path.join(
  __dirname, '..', 'tools', 'inspect-featured-replies.js',
);
const source = fs.readFileSync(TOOL_PATH, 'utf8');

const startIndex = source.indexOf('function shape(');
assert.notStrictEqual(startIndex, -1, 'shape() must exist in the diagnostic');

let depth = 0;
let index = source.indexOf('{', startIndex);
for (; index < source.length; index += 1) {
  if (source[index] === '{') depth += 1;
  else if (source[index] === '}') {
    depth -= 1;
    if (depth === 0) break;
  }
}

const shape = new Function(`
  const Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  ${source.slice(startIndex, index + 1)}
  return shape;
`)();

const element = (tag, children = [], className = '') => ({
  nodeType: 1, tagName: tag.toUpperCase(), className, childNodes: children,
});
const textNode = (value) => ({ nodeType: 3, nodeValue: value, childNodes: [] });

test('shape() survives nesting deeper than its depth limit', () => {
  // Given: a quote nested six levels deep, as legacy BBS markup often is.
  let tree = element('span', [textNode('搞理论数学的接不了啥项目吧')]);
  for (let level = 0; level < 6; level += 1) {
    tree = element('div', [tree]);
  }

  // When: the skeleton is taken.
  const result = shape(tree);

  // Then: it must not throw, and must still be joinable by the caller.
  assert.ok(Array.isArray(result), 'shape() must always return an array');
  assert.doesNotThrow(
    () => result.join(' '),
    'callers join the result; returning a string here aborts the diagnostic',
  );
});

test('shape() returns an array at the depth cutoff itself', () => {
  // Given: a node inspected at the exact depth where the limit kicks in.

  // When: shape is called past the cutoff.
  const result = shape(element('div', [textNode('x')]), 4);

  // Then: the truncation marker is still wrapped in an array.
  assert.deepStrictEqual(result, ['…']);
});

test('shape() describes a text-and-br body distinctly from a wrapped one', () => {
  // Given: the two markup shapes this diagnostic exists to tell apart.
  const bare = element('div', [
    textNode('【 在 alice 的大作中提到: 】'),
    element('br'),
    textNode(': 引用内容'),
  ]);
  const wrapped = element('div', [
    element('font', [textNode('【 在 alice 的大作中提到: 】')]),
  ]);

  // When: both are described.
  const bareShape = shape(bare).join(' ');
  const wrappedShape = shape(wrapped).join(' ');

  // Then: the report makes the difference obvious at a glance.
  assert.match(bareShape, /#text\(\d+\) br #text\(\d+\)/);
  assert.match(wrappedShape, /font\[/);
  assert.notStrictEqual(bareShape, wrappedShape);
});
