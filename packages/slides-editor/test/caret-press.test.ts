import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide } from '@openartifactsai/slides-core';
import { holdsAll, lastLineOf, wordsTouching } from '../src/lib/caret-press.ts';
import { isPlaceholder } from '../src/lib/placeholder-text.ts';

const node = (html: string) => compileSlide(`<section id="s">${html}</section>`, { id: 's', lints: false }).slide.children[0]!;

describe('a press in edited text', () => {
  it('finds the word it touches, the one after the caret first', () => {
    assert.deepEqual(wordsTouching('alpha beta', 2), [{ start: 0, end: 5 }]);
    assert.deepEqual(wordsTouching('alpha beta', 5), [{ start: 0, end: 5 }]);
    assert.deepEqual(wordsTouching('alpha beta', 6), [{ start: 6, end: 10 }]);
    assert.deepEqual(wordsTouching('alpha-beta', 6), [{ start: 6, end: 10 }]);
    assert.deepEqual(wordsTouching('a  , b', 2), []);
    assert.deepEqual(wordsTouching('', 0), []);
  });

  it('acts on a selection of all the words only', () => {
    assert.equal(holdsAll('Quarterly plan', ' Quarterly plan\n'), true);
    assert.equal(holdsAll('Quarterly', 'Quarterly plan'), false);
  });
});

describe('the caret in text just opened', () => {
  interface Element { nodeName: string; lastElementChild: Element | null }
  const element = (nodeName: string, lastElementChild: Element | null = null): Element => ({ nodeName, lastElementChild });

  it('goes in the last line, not after it', () => {
    const item = element('LI');
    assert.equal(lastLineOf(element('DIV', element('UL', item))), item);
    const nested = element('LI', element('UL', element('LI', element('B'))));
    assert.equal(lastLineOf(element('OL', nested)), nested.lastElementChild!.lastElementChild);
    const paragraph = element('P', element('BR'));
    assert.equal(lastLineOf(element('DIV', paragraph)), paragraph);
    const plain = element('P', element('A'));
    assert.equal(lastLineOf(plain), plain);
  });
});

describe('placeholder words', () => {
  it('knows a new box, a layout and a marked starter', () => {
    assert.equal(isPlaceholder(node('<p>Text</p>')), true);
    assert.equal(isPlaceholder(node('<h1>Presentation title</h1>')), true);
    assert.equal(isPlaceholder(node('<ul><li>First point</li><li>Second point</li><li>Third point</li></ul>')), true);
    assert.equal(isPlaceholder(node('<p data-starter="Click to add notes">Click to add notes</p>')), true);
  });

  it('is over once the words are someone’s own', () => {
    assert.equal(isPlaceholder(node('<p>Plan</p>')), false);
    assert.equal(isPlaceholder(node('<ul><li>My point</li><li>Second point</li><li>Third point</li></ul>')), false);
  });
});
