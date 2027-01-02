import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describedPicture, lineMarkerType, readsAlone } from '../src/services/export/slide-reading.ts';
import type { ListNode, SlideNode, TextNode } from '@openartifactsai/slides-core';

const image = (fields: object) => ({ kind: 'image', src: 'photo.png', ...fields }) as Extract<SlideNode, { kind: 'image' }>;
const drawing = (fields: object) => ({ kind: 'svg', markup: '<svg/>', ...fields }) as Extract<SlideNode, { kind: 'svg' }>;

describe('what a picture shows', () => {
  it('is its description', () => {
    assert.deepEqual(describedPicture(image({ alt: 'A lighthouse' }), { picture: true, words: false }), { alt: 'A lighthouse' });
    assert.deepEqual(describedPicture(drawing({ alt: 'A lighthouse' }), { picture: false, words: false }), { alt: 'A lighthouse' });
  });

  it('is said to be missing for a picture nobody described', () => {
    assert.deepEqual(describedPicture(image({}), { picture: true, words: false }), { alt: '' });
    assert.equal(describedPicture(image({}), { picture: false, words: false }), null);
  });

  it('is nothing for a picture that is there for its looks', () => {
    assert.equal(describedPicture(image({ alt: '' }), { picture: true, words: false }), null);
  });

  it('is the words of a drawing that has some', () => {
    assert.equal(describedPicture(drawing({ alt: 'Two boxes' }), { picture: false, words: true }), undefined);
  });
});

describe('the marker a line of words shows', () => {
  const words: TextNode = { kind: 'text', tag: 'p', runs: [{ text: 'One\nTwo' }], style: {}, lineLooks: [null, { type: 'decimal' }] };
  const list: ListNode = { kind: 'list', tag: 'ul', items: [{ runs: [{ text: 'Item' }] }], style: {} };

  it('is the one its look names, in a text and in the label of a shape', () => {
    assert.equal(lineMarkerType(words, 0), undefined);
    assert.equal(lineMarkerType(words, 1), 'decimal');
    assert.equal(lineMarkerType({ kind: 'shape', shape: 'rect', label: words, style: {} }, 1), 'decimal');
  });

  it('is found by its block in a text box', () => {
    const box: SlideNode = { kind: 'textbox', blocks: [list, words], style: {} };
    assert.equal(lineMarkerType(box, 1, 1), 'decimal');
    assert.equal(lineMarkerType(box, 0, 1), undefined);
  });

  it('is left to the items of a list', () => {
    assert.equal(lineMarkerType(list, 0), undefined);
    assert.equal(lineMarkerType(undefined, 0), undefined);
  });
});

describe('the labels of a described chart', () => {
  it('are read when the description leaves them out', () => {
    assert.equal(readsAlone('North', 'Revenue by region', false), true);
    assert.equal(readsAlone('North', 'Revenue in the North', false), false);
    assert.equal(readsAlone('42', 'Revenue by region', true), true);
  });

  it('are not found inside a longer number', () => {
    assert.equal(readsAlone('24', 'Revenue 2024', true), true);
    assert.equal(readsAlone('24', 'Revenue 1,24', true), true);
    assert.equal(readsAlone('24', 'Revenue 24.5', true), true);
    assert.equal(readsAlone('24', '2024: 24 sites', true), false);
    assert.equal(readsAlone('24', 'It reached 24.', true), false);
  });

  it('leave out the numbers of the scale', () => {
    assert.equal(readsAlone('100', 'Revenue by region', false), false);
    assert.equal(readsAlone('Q1', 'Revenue by region', false), false);
  });

  it('count as mentioned when they were cut short', () => {
    assert.equal(readsAlone('North Amer\u2026', 'Revenue in North America', false), false);
  });
});
