import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fitOf, type TextNode } from '../src/index.ts';

const box = (more: Partial<TextNode>, style: Record<string, string> = {}): TextNode => ({
  kind: 'text',
  tag: 'p',
  runs: [{ text: 'Words' }],
  style: { position: 'absolute', left: '0px', top: '0px', width: '600px', height: '200px', ...style },
  ...more,
});

describe('how a box\u2019s text is fitted', () => {
  it('shrinks text unless the box says otherwise', () => {
    assert.equal(fitOf(box({})), 'shrink');
    assert.equal(fitOf(box({ fit: 'none' })), 'none');
    assert.equal(fitOf(box({ fit: 'grow' })), 'grow');
    assert.equal(fitOf(box({}, { 'column-count': '1' })), 'shrink');
    assert.equal(fitOf(box({}, { 'writing-mode': 'horizontal-tb' })), 'shrink');
  });

  it('keeps the size of text in columns or vertical lines, which only grows its box when asked', () => {
    const columns = { count: 2, gap: 40 };
    assert.equal(fitOf(box({ columns })), 'none');
    assert.equal(fitOf(box({ columns, fit: 'grow' })), 'grow');
    assert.equal(fitOf({ kind: 'list', tag: 'ul', items: [], style: {}, columns }), 'none');
    assert.equal(fitOf({ kind: 'textbox', blocks: [], style: {}, columns }), 'none');
    assert.equal(fitOf(box({}, { 'column-count': '3' })), 'none');
    assert.equal(fitOf(box({}, { 'writing-mode': 'vertical-rl' })), 'none');
    assert.equal(fitOf(box({ fit: 'grow' }, { 'writing-mode': 'vertical-lr' })), 'grow');
  });
});
