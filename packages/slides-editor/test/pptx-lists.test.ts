import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LineLook, TableCell } from '@openartifactsai/slides-core';
import { cellLines, type DrawnLine } from '../src/lib/text-lines.ts';
import { textBodyXml, type Paragraph } from '../src/services/export/ooxml.ts';
import { cellLineIndent, cellMarkers, countPlaces, listMarker } from '../src/services/export/pptx-lists.ts';

const linesOf = (text: string, list: string, lineLooks?: Array<LineLook | null>): DrawnLine[] => {
  const cell: TableCell = { tag: 'td', runs: [{ text }], style: {}, ...(lineLooks ? { lineLooks } : {}) };
  return cellLines(cell, { 'list-style-type': list })!;
};
const said = (lines: readonly DrawnLine[]) => cellMarkers(lines).map(({ bullet, prefix }) => (bullet?.type === 'number' ? bullet.start : bullet?.type === 'char' ? bullet.char : prefix));

describe('list markers in PowerPoint', () => {
  it('count natively in each of the ways Office knows', () => {
    const schemes: Record<string, string> = {
      decimal: 'arabicPeriod',
      'decimal-paren': 'arabicParenR',
      'decimal-parens': 'arabicParenBoth',
      'decimal-plain': 'arabicPlain',
      'lower-alpha': 'alphaLcPeriod',
      'lower-alpha-paren': 'alphaLcParenR',
      'lower-alpha-parens': 'alphaLcParenBoth',
      'upper-alpha-paren': 'alphaUcParenR',
      'lower-latin': 'alphaLcPeriod',
      'upper-latin': 'alphaUcPeriod',
      'lower-roman': 'romanLcPeriod',
      'lower-roman-parens': 'romanLcParenBoth',
      'upper-roman-paren': 'romanUcParenR',
      'circled-decimal': 'circleNumDbPlain',
      'filled-circled-decimal': 'circleNumWdBlackPlain',
    };
    for (const [type, scheme] of Object.entries(schemes)) assert.deepEqual(listMarker(type, false, 3, false, 0), { bullet: { type: 'number', scheme, start: 3 } }, type);
  });

  it('are typed where the circles of Office end', () => {
    const circles = Array.from({ length: 5 }, (_, i) => listMarker('circled-decimal', false, 8, false, i));
    assert.deepEqual(circles.map(({ bullet }) => bullet?.type), ['number', 'number', 'number', undefined, undefined]);
    assert.deepEqual(circles.slice(3), [{ prefix: '\u246a\t', hanging: true }, { prefix: '\u246b\t', hanging: true }]);
  });

  it('name the first number of their stretch, and start another at a stated number or another marker', () => {
    const markers = (types: string[], first: number, values: Record<number, number> = {}, descending = false) => {
      const places = countPlaces(types.map((type, i) => ({ type, value: values[i] })), first, descending);
      return places.map(({ start, index, again }, i) => {
        const { bullet, prefix } = listMarker(types[i] || 'decimal', false, start, descending, index, again);
        return bullet?.type === 'number' ? bullet.start : prefix ?? 'bullet';
      });
    };
    assert.deepEqual(markers(['', '', ''], 4), [4, 4, 4]);
    assert.deepEqual(markers(['', '', '', ''], 1, { 2: 7 }), [1, 1, 7, 7]);
    assert.deepEqual(markers(['', '', 'lower-alpha', 'lower-alpha', ''], 4), [4, 4, 6, 6, 8]);
    assert.deepEqual(markers(['', 'disc', '', ''], 1), [1, 'bullet', 3, 3]);
    assert.deepEqual(markers(['', '', '', ''], 1, { 2: 1 }), [1, 1, '1.\t', '2.\t']);
    assert.deepEqual(markers(['', '', ''], 3, {}, true), ['3.\t', '2.\t', '1.\t']);
    assert.deepEqual(markers(['', 'upper-alpha'], 3, {}, true), ['3.\t', 'B.\t']);
  });

  it('leave a marker of the person\u2019s own words alone', () => {
    assert.equal(listMarker('"latin "', false, 1, false, 0).prefix, 'latin ');
  });
});

describe('the lists of a cell in PowerPoint', () => {
  it('carry on past an empty line and a deeper level', () => {
    const lines = linesOf('One\n\nTwo\nInner\nThree', 'none', [{ type: 'decimal' }, null, { type: 'decimal' }, { type: 'lower-alpha', shift: 40 }, { type: 'decimal' }]);
    assert.deepEqual(said(lines), [1, undefined, 2, 1, 3]);
  });

  it('leave a plain count to Office, and type a number said twice', () => {
    assert.deepEqual(said(linesOf('One\nTwo\nThree', 'decimal')), [1, 1, 1]);
    assert.deepEqual(said(linesOf('One\nTwo', 'decimal', [{ start: 4 }, { start: 4 }])), [4, '4.\t']);
  });

  it('type a marker that stands inside the words', () => {
    assert.deepEqual(said(linesOf('One\nTwo', 'decimal', [{ inside: true }, null])), ['1. ', 2]);
  });

  it('hang by the room of the cell', () => {
    const [plain] = linesOf('One', 'disc');
    assert.deepEqual(cellLineIndent(plain!, { room: 24, em: 20, list: true }), { marginLeft: 24, hanging: 24, marginRight: undefined });
    const [moved] = linesOf('One', 'disc', [{ shift: 40, end: 10 }]);
    assert.deepEqual(cellLineIndent(moved!, { room: 24, em: 20, list: true }), { marginLeft: 64, hanging: 24, marginRight: 10 });
    const words: DrawnLine = { runs: [{ text: 'One' }], look: { first: 30 } };
    assert.deepEqual(cellLineIndent(words, { room: 0, em: 20, list: false }), { marginLeft: undefined, hanging: -30, marginRight: undefined });
  });
});

describe('a paragraph in PowerPoint', () => {
  const written = (paragraph: Partial<Paragraph>): string =>
    /<a:pPr.*?<\/a:pPr>/.exec(textBodyXml({ inset: { l: 0, t: 0, r: 0, b: 0 }, paragraphs: [{ runs: [], endSize: 32, ...paragraph }] }, { link: () => 'rId1', jump: () => 'rId2' }, 'a:txBody'))![0];

  it('takes room on either side, and a first line of its own', () => {
    assert.match(written({ marginLeft: 20, hanging: 10, marginRight: 4 }), /^<a:pPr marL="127000" marR="25400" indent="-63500">/);
    assert.match(written({ hanging: -10 }), /^<a:pPr indent="63500">/);
  });

  it('draws the marker at its own size', () => {
    assert.match(written({ bullet: { type: 'char', char: '\u2022', sizePct: 50 } }), /<a:buSzPct val="50000"\/><a:buFont /);
    assert.match(written({ bullet: { type: 'char', char: '\u2022', sizePct: 900 } }), /<a:buSzPct val="400000"\/>/);
  });
});
