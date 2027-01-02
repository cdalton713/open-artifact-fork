import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ListNode, Run, StyleMap, TableCell, TextBoxNode } from '@openartifactsai/slides-core';
import {
  boxBlocks,
  cellBoxStyle,
  cellLines,
  cellLineStyle,
  cellReadsRtl,
  cellSide,
  drawnLines,
  inlineMarkerStyle,
  isNumbered,
  listItemStyle,
  paragraphLineStyle,
  underItemStyle,
} from '../src/lib/text-lines.ts';

const words = (text: string): Run[] => [{ text }];
const cell = (text: string, more: Partial<TableCell> = {}): TableCell => ({ tag: 'td', style: {}, runs: words(text), ...more });

describe('the lines of a paragraph', () => {
  it('gives each its look, its marker and the space above it', () => {
    const lines = drawnLines(words('One\nTwo\n\nThree'), {
      lineLooks: [{ type: 'lower-roman' }, { type: 'lower-roman', shift: 0 }, null, { type: 'lower-roman' }],
      lineSpaces: [0, 24],
    });
    assert.deepEqual(lines.map((line) => line.marker), [
      { type: 'lower-roman', number: 1 },
      { type: 'lower-roman', number: 2 },
      undefined,
      { type: 'lower-roman', number: 3 },
    ]);
    assert.deepEqual(lines.map((line) => line.space), [undefined, 24, 24, 24]);
  });

  it('writes the look as logical margins and scales the space with the text', () => {
    const [, line] = drawnLines(words('One\nTwo'), { lineLooks: [null, { align: 'end', shift: 40, end: 0, first: 12, line: 1.4 }], lineSpaces: [24] });
    assert.deepEqual(paragraphLineStyle(line!, 1, {}), {
      display: 'block',
      textAlign: 'end',
      marginInlineStart: '40px',
      marginInlineEnd: '0px',
      textIndent: '12px',
      lineHeight: '1.4',
      marginTop: 'calc(24px * var(--open-artifacts-fit, 1))',
    });
  });

  it('indents only the first line, unless the paragraph indents each', () => {
    const lines = drawnLines(words('One\nTwo'), { lineSpaces: [8] });
    assert.equal(paragraphLineStyle(lines[0]!, 0, { 'text-indent': '32px' }).textIndent, undefined);
    assert.equal(paragraphLineStyle(lines[1]!, 1, { 'text-indent': '32px' }).textIndent, 0);
    assert.equal(paragraphLineStyle(lines[1]!, 1, { 'text-indent': '32px each-line' }).textIndent, undefined);
  });

  it('sizes a marker by the words beside it', () => {
    assert.deepEqual(inlineMarkerStyle({ type: 'disc', color: '#ff0000', font: { size: 0.5, gap: 2, face: 'Georgia' } }), {
      display: 'inline-block',
      minWidth: '2em',
      paddingInlineEnd: undefined,
      textIndent: 0,
      color: '#ff0000',
      fontSize: '0.5em',
      fontFamily: '"Georgia", sans-serif',
    });
  });

  it('counts on from one paragraph of a text box to the next', () => {
    const paragraph = (text: string): TextBoxNode['blocks'][number] => ({ kind: 'text', tag: 'p', style: {}, runs: words(text) });
    const box: TextBoxNode = {
      kind: 'textbox',
      style: {},
      lineLooks: [{ type: 'decimal' }, { type: 'decimal' }, null, { type: 'decimal' }, null, { type: 'decimal' }],
      blocks: [paragraph('One'), paragraph('Two\n\nThree'), paragraph('Plain'), paragraph('Anew')],
    };
    const numbers = boxBlocks(box).map(({ block }) => (block.kind === 'text' ? drawnLines(block.runs, block).map((line) => line.marker?.number) : []));
    assert.deepEqual(numbers, [[1], [2, undefined, 3], [undefined], [1]]);
  });

  it('shares the looks of a text box out among its blocks', () => {
    const box: TextBoxNode = {
      kind: 'textbox',
      style: {},
      lineLooks: [null, { align: 'center' }, { shift: 40 }],
      lineSpaces: [0, 10, 20],
      blocks: [
        { kind: 'text', tag: 'p', style: {}, runs: words('One\nTwo') },
        { kind: 'list', tag: 'ul', style: {}, items: [{ runs: words('A') }, { runs: words('B') }] },
      ],
    };
    const [first, second] = boxBlocks(box);
    assert.deepEqual([first!.space, first!.block.lineLooks, first!.block.lineSpaces], [undefined, [null, { align: 'center' }], [0, 10]]);
    assert.deepEqual([second!.space, second!.block.lineLooks, second!.block.lineSpaces], [20, [{ shift: 40 }], [20, 20]]);
  });
});

describe('the items of a list', () => {
  it('draws the marker, its place and its font from the look', () => {
    assert.deepEqual(listItemStyle({ type: 'decimal-paren', inside: true, color: '#00ff00', font: { size: 0.75 } }, 12), {
      '--open-artifacts-marker-size': '0.75em',
      '--open-artifacts-marker-gap': 'initial',
      '--open-artifacts-marker-face': 'initial',
      '--open-artifacts-marker': '#00ff00',
      paddingTop: 'calc(12px * var(--open-artifacts-fit, 1))',
      listStyleType: 'decimal-paren',
      listStylePosition: 'inside',
    });
    assert.deepEqual(listItemStyle(undefined, undefined), {});
  });

  it('puts a list under such an item back where it would stand', () => {
    const list: ListNode = { kind: 'list', tag: 'ul', style: {}, items: [], levels: { 1: { 'line-height': '1.6' } } };
    const look = { align: 'center', shift: 40, end: 8, line: 2, inside: true } as const;
    assert.deepEqual(underItemStyle(look, list, 0, { 'text-align': 'right', 'line-height': '1.3' }), {
      textAlign: 'right', marginInlineStart: '-40px', marginInlineEnd: '-8px', lineHeight: '1.3', listStylePosition: 'outside',
    });
    assert.equal(underItemStyle(look, list, 1, {}).lineHeight, '1.6');
    assert.equal(underItemStyle(look, list, 0, {}).textAlign, 'start');
    assert.deepEqual(underItemStyle(undefined, list, 0, {}), {});
  });
});

describe('the lines of a table cell', () => {
  it('lets words flow unless the cell is a list or its lines have a look', () => {
    assert.equal(cellLines(cell('One\nTwo'), {}), undefined);
    assert.equal(cellLines(cell('One\nTwo'), { 'list-style-type': 'none' }), undefined);
    assert.equal(cellLines(cell('One\nTwo', { lineSpaces: [4] }), {})!.length, 2);
  });

  it('numbers the lines of a list and leaves out the break at the end', () => {
    const lines = cellLines(cell('One\nTwo\n'), { 'list-style-type': 'decimal' })!;
    assert.deepEqual(lines.map((line) => line.marker?.number), [1, 2]);
    assert.equal(isNumbered(lines), true);
    assert.equal(isNumbered(cellLines(cell('One'), { 'list-style-type': 'disc' })!), false);
  });

  it('keeps the marker of the blank line under the caret', () => {
    assert.deepEqual(cellLines(cell('One\n'), { 'list-style-type': 'decimal' }, 1)!.map((line) => line.marker?.number), [1, 2]);
  });

  it('stands a marker beside its words on every side', () => {
    const [line] = cellLines(cell('One', { lineLooks: [{ shift: 40, end: 10 }] }), { 'list-style-type': 'disc' })!;
    const at = (side: ReturnType<typeof cellSide>, rtl = false) => {
      const { width, maxWidth, marginInlineStart, marginInlineEnd, insetInlineStart } = cellLineStyle(line!, side, rtl);
      return [width, maxWidth, marginInlineStart, marginInlineEnd, insetInlineStart];
    };
    const room = 'calc(100% - 50px)';
    assert.deepEqual(at('left'), ['fit-content', room, '40px', 'auto', undefined]);
    assert.deepEqual(at('center'), ['fit-content', room, 'auto', 'auto', '15px']);
    assert.deepEqual(at('right'), ['fit-content', room, 'auto', '10px', undefined]);
    assert.deepEqual(at('right', true), ['fit-content', room, '40px', 'auto', undefined]);
    assert.deepEqual(at('justify'), ['fit-content', room, '40px', '10px', undefined]);
  });

  it('colors a marker like the first words of its line', () => {
    const lines = cellLines({ ...cell(''), runs: [{ text: ' ' }, { text: 'Red', marks: { color: '#ff0000' } }] }, { 'list-style-type': 'disc' })!;
    assert.equal((cellLineStyle(lines[0]!, 'left', false) as Record<string, unknown>)['--open-artifacts-marker'], '#ff0000');
  });

  it('keeps room for the markers on the side the words start from', () => {
    assert.deepEqual(cellBoxStyle({ 'list-style-type': 'disc' }, false), { padding: '0.35em 0.6em 0.35em calc(0.6em + 1.2em)' });
    assert.deepEqual(cellBoxStyle({ 'list-style-type': 'disc' }, true), { textAlign: 'right', padding: '0.35em calc(0.6em + 1.2em) 0.35em 0.6em' });
    assert.deepEqual(cellBoxStyle({ 'list-style-type': 'disc', padding: '4px 12px', 'text-indent': '24px hanging each-line' }, false), { padding: '4px 12px 4px calc(12px + 24px)' });
    assert.deepEqual(cellBoxStyle({ padding: '4px', 'text-indent': '24px hanging each-line' }, false), { padding: '4px', textIndent: '24px hanging each-line' });
  });

  it('reads a list by its first letter, and other cells with the slide', () => {
    const list = { 'list-style-type': 'disc' };
    const reads = (text: string, style: StyleMap = list, rtl = false): boolean => cellReadsRtl(cell(text), style, rtl);
    assert.deepEqual([reads('\u05e9\u05dc\u05d5\u05dd'), reads('1. \u0645\u0631\u062d\u0628\u0627 Hello'), reads('Hello \u05e9\u05dc\u05d5\u05dd'), reads('')], [true, true, false, false]);
    assert.deepEqual([reads('\u05e9\u05dc\u05d5\u05dd', {}), reads('Hello', list, true)], [false, true]);
  });

  it('reads the side of a cell from its direction', () => {
    assert.deepEqual([cellSide(undefined, false), cellSide(undefined, true), cellSide('end', false), cellSide('end', true), cellSide('center', true)], ['left', 'right', 'right', 'left', 'center']);
  });
});
