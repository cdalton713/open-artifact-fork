import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type ListNode } from '@openartifactsai/slides-core';
import { itemsToHtml } from '../src/lib/richtext.ts';

const listOf = (html: string): ListNode => {
  const { slide } = compileSlide(`<section id="a">${html}</section>`, { id: 'a', lints: false });
  return slide.children[0] as ListNode;
};
const items = (html: string): string[] => itemsToHtml(listOf(html)).match(/<li.*?<\/li>/g)!;

describe('a list being typed into', () => {
  it('shows each nested item with the kind of its own list', () => {
    const [one, bullet, number, two] = items('<ol><li>One<ul><li>Bullet</li></ul><ol><li>Number</li></ol></li><li>Two</li></ol>');
    assert.match(one!, /^<li value="1"/);
    assert.match(bullet!, /data-level="1" data-kind="ul"/);
    assert.doesNotMatch(bullet!, / value=/);
    assert.match(number!, /data-level="1" data-kind="ol" value="1"/);
    assert.match(two!, /^<li value="2"/);
  });

  it('keeps the look of a line on its item', () => {
    const [one, two] = items('<ul data-lines="align:center | color:#ff0000"><li>One</li><li>Two</li></ul>');
    assert.match(one!, /text-align:\s*center/);
    assert.match(two!, /--open-artifacts-marker:\s*#ff0000/);
    assert.doesNotMatch(two!, /text-align/);
  });

  it('sets the markers of each level in the font its list names, unless a line has its own', () => {
    const [one, inner, two] = items('<ul data-marker-font="1.5,,Georgia" data-lines=" | | font:0.5"><li>One<ul><li>Inner</li></ul></li><li>Two</li></ul>');
    assert.match(one!, /data-open-artifacts-marker-font.*--open-artifacts-marker-size:1\.5em;--open-artifacts-marker-gap:initial;--open-artifacts-marker-face:&quot;Georgia/);
    assert.doesNotMatch(inner!, /marker-font|marker-size/);
    assert.match(two!, /--open-artifacts-marker-size:0\.5em/);
    assert.doesNotMatch(two!, /Georgia/);
  });
});
