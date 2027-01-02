import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formulaText } from '../src/services/export/formula-text.ts';

const reads = (cases: readonly (readonly [source: string, text: string])[]): void => {
  for (const [source, text] of cases) assert.equal(formulaText(source), text, source);
};

describe('an equation as a line of text', () => {
  it('writes a fraction with a slash and brackets what has several terms', () => {
    reads([
      ['a/b', 'a/b'],
      ['(a+b)/c', '(a + b)/c'],
      ['(-b\u00b1\u221a(b^2-4ac))/(2a)', '(\u2212b \u00b1 \u221a(b\u00b2 \u2212 4ac))/(2a)'],
      ['x^2/y', 'x\u00b2/y'],
    ]);
  });

  it('keeps a number before a fraction apart from it', () => {
    reads([
      ['2 1/2', '2 1/2'],
      ['-1/2', '\u22121/2'],
      ['a/b c', 'a/b c'],
    ]);
  });

  it('writes roots with their sign, and other degrees raised or in front', () => {
    reads([
      ['\u221a(x+1)', '\u221a(x + 1)'],
      ['\u221a(3&x)', '\u221bx'],
      ['\u221cx', '\u221cx'],
      ['\u221a(5&x)', '\u2075\u221ax'],
      ['\u221a(n+1&x)', '\u221a(n + 1&x)'],
    ]);
  });

  it('uses the small digits only where every script of the term has them', () => {
    reads([
      ['x_1^2', 'x\u2081\u00b2'],
      ['10^(-3)', '10\u207b\u00b3'],
      ['x^n', 'x\u207f'],
      ['x_i^2', 'x_i^2'],
      ['x_max y', 'x_max y'],
      ['\u2211_(i=1)^n x_i', '\u2211_(i=1)^n x_i'],
      ['x^', 'x^()'],
    ]);
  });

  it('separates the cells and rows of a matrix', () => {
    reads([
      ['\u25a0(a&b@c&d)', 'a, b; c, d'],
      ['\u25a0(1&=2@3,&4)', '1 =2; 3, 4'],
    ]);
  });

  it('keeps an accent on its letter', () => {
    reads([['x\u0302+1', 'x\u0302 + 1']]);
  });

  it('puts spaces around a bar between two terms, not around the bars of one', () => {
    reads([
      ['P(A|B)=0.5', 'P(A | B) = 0.5'],
      ['{x|x>0}', '{x | x > 0}'],
      ['|x|+1', '|x| + 1'],
      ['\u221a|x|', '\u221a|x|'],
    ]);
  });

  it('puts spaces around operators and words, not around signs and symbols', () => {
    reads([
      ['a=-b', 'a = \u2212b'],
      ['\u2202f/\u2202x', '(\u2202f)/(\u2202x)'],
      ['n!', 'n!'],
      ['a,b', 'a, b'],
      ['1,234,567', '1,234,567'],
      ['2sin x', '2sin x'],
      ['sin^2 x+cos^2 x=1', 'sin\u00b2 x + cos\u00b2 x = 1'],
    ]);
  });
});
