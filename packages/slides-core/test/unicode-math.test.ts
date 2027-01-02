import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { equationLines, equationPieces, joinEquations, parseUnicodeMath, unicodeMathToMathMl, type MathNode, type Run } from '../src/index.ts';

const id = (text: string): MathNode => ({ kind: 'id', text });
const num = (text: string): MathNode => ({ kind: 'num', text });
const op = (text: string): MathNode => ({ kind: 'op', text });
const math = (text: string, marks: Run['marks'] = {}): Run => ({ text, marks: { ...marks, math: true } });

describe('an equation written on one line', () => {
  it('reads fractions, scripts and roots, without the brackets that only group', () => {
    assert.deepEqual(parseUnicodeMath('(a+b)/2'), { kind: 'frac', num: { kind: 'row', items: [id('a'), op('+'), id('b')] }, den: num('2') });
    assert.deepEqual(parseUnicodeMath('x_1^2'), { kind: 'script', base: id('x'), sub: num('1'), sup: num('2') });
    assert.deepEqual(parseUnicodeMath('\u221a(3&x)'), { kind: 'sqrt', body: id('x'), degree: num('3') });
  });

  it('puts the limits of a sum over and under it, and those of an integral beside it', () => {
    const sum = parseUnicodeMath('\u2211_(i=1)^n x');
    assert.ok(sum.kind === 'nary' && sum.stacked && sum.sub && sum.sup);
    const integral = parseUnicodeMath('\u222b_0^1 x');
    assert.ok(integral.kind === 'nary' && !integral.stacked);
  });

  it('reads the cells of a matrix', () => {
    assert.deepEqual(parseUnicodeMath('\u25a0(a&b@c&d)'), { kind: 'matrix', rows: [[id('a'), id('b')], [id('c'), id('d')]] });
  });

  it('never fails on a source that is not finished', () => {
    for (const source of ['', ' ', '(', ')', '/', '^', '_', 'a/', '\u221a', '\u25a0(', '"half', '\\', 'x^^2', '((((', '&@']) {
      assert.doesNotThrow(() => unicodeMathToMathMl(source), source);
    }
  });
});

describe('an equation drawn', () => {
  it('may wrap after a sign or a space between terms', () => {
    assert.equal(equationPieces('a = b + c').length, 3);
    assert.equal(equationPieces('-x').length, 1);
    assert.equal(unicodeMathToMathMl('a=b').match(/<math /g)?.length, 2);
  });

  it('is larger where it stands alone', () => {
    assert.match(unicodeMathToMathMl('x', true), /^<math displaystyle="true">/);
    assert.match(unicodeMathToMathMl('x'), /^<math displaystyle="false">/);
  });

  it('tells a sign before a term from one between two', () => {
    assert.match(unicodeMathToMathMl('-x'), /<mo stretchy="false" form="prefix">\u2212<\/mo>/);
    const [, second] = unicodeMathToMathMl('a=-b').split('</math>');
    assert.match(second!, /form="prefix">\u2212/);
  });

  it('lets brackets grow only round what is tall', () => {
    assert.match(unicodeMathToMathMl('(x)'), /<mo form="prefix" stretchy="false">\(<\/mo>/);
    assert.match(unicodeMathToMathMl('(a/b)'), /<mo form="prefix" stretchy="true">\(<\/mo>/);
  });

  it('escapes what the source holds', () => {
    assert.doesNotMatch(unicodeMathToMathMl('"<b>&"'), /<b>/);
    assert.match(unicodeMathToMathMl('a<b'), /&lt;/);
  });
});

describe('equations among the runs of a text', () => {
  it('joins the parts of one equation and keeps the spaces at its ends outside', () => {
    assert.deepEqual(joinEquations([{ text: 'so ' }, math(' a'), math('+b ', { b: true })]), [
      { text: 'so ' },
      { text: ' ', marks: {} },
      math('a+b'),
      { text: ' ', marks: {} },
    ]);
  });

  it('keeps equations with different links apart', () => {
    assert.equal(joinEquations([math('a', { href: 'https://a.example' }), math('b')]).length, 2);
  });

  it('knows which lines an equation has to itself', () => {
    const alone = (runs: Run[], at: number, listed?: boolean): boolean[] => equationLines(runs, at, listed).map((line) => line.alone);
    assert.deepEqual(alone([math('a')], 0), [true]);
    assert.deepEqual(alone([math('a')], 0, true), [false]);
    assert.deepEqual(alone([{ text: 'so ' }, math('a\nb')], 1), [false, true]);
    assert.deepEqual(alone([{ text: 'so\n' }, math('a'), { text: '\nthen' }], 1), [true]);
    assert.deepEqual(alone([math('a\nb'), { text: '.' }], 0), [true, false]);
  });
});
