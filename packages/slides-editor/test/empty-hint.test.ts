import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compileSlide, type TextBoxNode, type TextNode } from '@openartifactsai/slides-core';
import { emptyHint } from '../src/render/empty-hint.ts';

const first = (html: string) => compileSlide(`<section id="a">${html}</section>`, { id: 'a', lints: false }).slide.children[0] as TextNode | TextBoxNode;
const boxed = (...tags: ('h1' | 'p')[]): TextBoxNode => ({ kind: 'textbox', style: {}, blocks: tags.map((tag) => ({ kind: 'text', tag, style: {}, runs: [] })) });

describe('the hint of an empty text', () => {
  it('always names a title and names other text under the pointer', () => {
    assert.deepEqual(emptyHint(first('<h1></h1>')), { words: 'Title', onHover: false });
    assert.deepEqual(emptyHint(first('<h3></h3>')), { words: 'Title', onHover: false });
    assert.deepEqual(emptyHint(first('<p style="width:400px;height:80px"></p>')), { words: 'Text', onHover: true });
    assert.deepEqual(emptyHint(boxed('h1', 'p')), { words: 'Title', onHover: false });
    assert.deepEqual(emptyHint(boxed('p')), { words: 'Text', onHover: true });
  });

  it('is gone once there are words', () => {
    assert.equal(emptyHint(first('<h1>Hi</h1>')), null);
    const box = boxed('p', 'p');
    (box.blocks[1] as TextNode).runs = [{ text: 'Hi' }];
    assert.equal(emptyHint(box), null);
  });
});
