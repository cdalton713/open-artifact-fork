import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, textSubject, type SlideNode } from '@openartifactsai/slides-core';
import { allMarked, canSitLower, fitChoices, markText, placeDown, readoutName, runDown, shownSize, sideNames } from '../src/lib/text-controls.ts';

const nodesOf = (body: string): SlideNode[] => compileSlide(`<section id="s">${body}</section>`, { faces: new Set(), lints: false }).slide.children;
const at = 'position:absolute; left:10px; top:10px; width:400px; height:300px';
const PLAIN = `<p style="${at}">Plain</p>`;
const COLUMNS = `<p style="${at}; column-count:2">Columns</p>`;
const DOWN = `<p style="${at}; writing-mode:vertical-rl">Down</p>`;

describe('text controls', () => {
  it('names a control with what it shows', () => {
    assert.equal(readoutName('Zoom', '100%', true), '100%, Zoom');
    assert.equal(readoutName('Alignment', 'Left'), 'Alignment: Left');
    assert.equal(readoutName('Font', 'Font'), 'Font');
    assert.equal(readoutName('Font', ''), 'Font');
  });

  it('calls the sides top, middle and bottom when every text runs down', () => {
    assert.equal(runDown(nodesOf(DOWN)), true);
    assert.equal(runDown(nodesOf(DOWN + PLAIN)), false);
    assert.equal(runDown([]), false);
    assert.deepEqual(Object.values(sideNames(true)), ['Top', 'Middle', 'Bottom', 'Justify']);
    assert.deepEqual(Object.values(sideNames(false)), ['Left', 'Center', 'Right', 'Justify']);
  });

  it('does not offer to shrink text in columns or in lines that run down', () => {
    assert.deepEqual(fitChoices(nodesOf(PLAIN)), { modes: ['shrink', 'none', 'grow'], value: 'shrink' });
    assert.deepEqual(fitChoices(nodesOf(COLUMNS)), { modes: ['none', 'grow'], value: 'none' });
    assert.deepEqual(fitChoices(nodesOf(DOWN)), { modes: ['none', 'grow'], value: 'none' });
    assert.deepEqual(fitChoices(nodesOf(COLUMNS + PLAIN)), { modes: ['shrink', 'none', 'grow'], value: null });
    assert.deepEqual(fitChoices(nodesOf(COLUMNS.replace('<p', '<p data-fit="grow"'))), { modes: ['none', 'grow'], value: 'grow' });
  });

  it('places upright text up and down only in a box with a height', () => {
    const AUTO = PLAIN.replace('; height:300px', '');
    const SET = AUTO.replace('width', 'align-content:center; width');
    assert.equal(canSitLower(nodesOf(PLAIN)), true);
    assert.equal(canSitLower(nodesOf(AUTO)), false);
    assert.equal(canSitLower(nodesOf(PLAIN + AUTO)), false);
    assert.equal(canSitLower(nodesOf(PLAIN + SET)), true);
    assert.equal(canSitLower(nodesOf(PLAIN + DOWN)), false);
    assert.equal(canSitLower(nodesOf(`<x-shape style="${at}">Words</x-shape>`).map(textSubject)), false);
    assert.equal(canSitLower([]), false);
    assert.equal(placeDown(nodesOf(PLAIN + AUTO)), null);
    assert.equal(placeDown(nodesOf(SET)), 'center');
    assert.equal(placeDown(nodesOf(PLAIN + SET)), 'mixed');
  });

  it('shows a size to one decimal', () => {
    assert.equal(shownSize(40), '40');
    assert.equal(shownSize(18.6667), '18.7');
  });
});

describe('a mark over several texts', () => {
  const TABLE = `<table style="${at}"><tr><td><b>One</b></td><td>Two</td></tr></table>`;
  const texts = (body: string) => nodesOf(body).map((node) => ({ node }));
  const after = (body: string, mark: 'b' | 'sup'): boolean[] => {
    const all = texts(body);
    const on = !allMarked(all, mark);
    return all.map((text) => allMarked([{ node: markText(text, mark, on) }], mark));
  };

  it('goes on all of them until all of them have it', () => {
    assert.deepEqual(after('<p>Plain</p><p><b>Bold</b></p>', 'b'), [true, true]);
    assert.deepEqual(after('<p><b>Bold</b></p><p><b>Bold</b></p>', 'b'), [false, false]);
    assert.deepEqual(after('<p>Plain</p><p>x<sup>2</sup></p>', 'sup'), [true, true]);
  });

  it('gives a text without words no say', () => {
    assert.equal(allMarked(texts('<p><b>Bold</b></p><p></p>'), 'b'), true);
    assert.equal(allMarked(texts('<p></p>'), 'b'), false);
    assert.equal(allMarked([], 'b'), false);
  });

  it('leaves a text that already has it as it is', () => {
    const [text] = texts('<p><b>Bold</b></p>');
    assert.equal(markText(text!, 'b', true), text!.node);
  });

  it('reads and marks the picked cells of a table', () => {
    const [table] = nodesOf(TABLE);
    const first = { node: table!, scope: { cell: [0, 0] as const } };
    const second = { node: table!, scope: { cell: [0, 1] as const } };
    assert.equal(allMarked([first], 'b'), true);
    assert.equal(allMarked([second], 'b'), false);
    assert.equal(allMarked([{ node: table! }], 'b'), false);
    assert.equal(allMarked([{ node: markText(second, 'b', true) }], 'b'), true);
  });

  it('raises the picked cells only', () => {
    const [table] = nodesOf(TABLE);
    const first = { cell: [0, 0] as const };
    const second = { cell: [0, 1] as const };
    const raised = markText({ node: table!, scope: first }, 'sup', true);
    assert.deepEqual([first, second].map((scope) => allMarked([{ node: raised, scope }], 'sup')), [true, false]);
    assert.equal(allMarked([{ node: raised, scope: first }], 'b'), true);
    const lowered = markText({ node: raised, scope: first }, 'sub', true);
    assert.deepEqual([allMarked([{ node: lowered, scope: first }], 'sup'), allMarked([{ node: lowered, scope: first }], 'sub')], [false, true]);
    assert.deepEqual(markText({ node: raised, scope: first }, 'sup', false), table);
  });

  it('raises a text and a table picked with it together', () => {
    assert.deepEqual(after('<p>x<sup>2</sup></p>' + TABLE, 'sup'), [true, true]);
    assert.deepEqual(after('<p><sup>2</sup></p>' + TABLE.replace(/<td>(.*?)<\/td>/g, '<td><sup>$1</sup></td>'), 'sup'), [false, false]);
  });
});
