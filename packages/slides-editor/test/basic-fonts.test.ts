import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spaceToAdd, basicStack, fontsToMatch, shownLetters, spacingCss, spacingWithin, type LineWidth } from '../src/services/export/basic-fonts.ts';
import { pptxFont } from '../src/services/export/css.ts';

/** A page in which every letter of a font is equally wide. */
const letters = (widths: Record<string, number>): LineWidth => (font, text) => (font in widths ? widths[font]! * [...text].length : undefined);
const words = (text: string, own = 'own', basic = 'basic') => ({ text, own, basic });
const plain = { size: 40, spacing: 0 };

describe('space between the letters of a basic font', () => {
  it('makes up the width the text had', () => {
    assert.equal(spaceToAdd([words('Quarterly')], plain, letters({ own: 10, basic: 9 })), 1);
    assert.equal(spaceToAdd([words('Quarterly')], plain, letters({ own: 10, basic: 9.33 })), 0.6);
  });

  it('is a twentieth of the font size at most, and 32 px with what the text has', () => {
    assert.equal(spaceToAdd([words('Quarterly')], plain, letters({ own: 12, basic: 9 })), 2);
    assert.equal(spaceToAdd([words('Quarterly')], { size: 40, spacing: 31 }, letters({ own: 12, basic: 9 })), 1);
    assert.equal(spaceToAdd([words('Quarterly')], { size: 40, spacing: 32 }, letters({ own: 12, basic: 9 })), undefined);
  });

  it('is never negative, and none below a tenth of a px', () => {
    assert.equal(spaceToAdd([words('Quarterly')], plain, letters({ own: 9, basic: 10 })), undefined);
    assert.equal(spaceToAdd([words('Quarterly')], plain, letters({ own: 9.09, basic: 9 })), undefined);
  });

  it('weighs every part of a text by its letters and leaves out line breaks', () => {
    const widthOf = letters({ own: 10, basic: 9, 'own bold': 12, 'basic bold': 9 });
    assert.equal(spaceToAdd([words('abc\n'), words('d', 'own bold', 'basic bold')], plain, widthOf), 1.5);
    assert.equal(spaceToAdd([words('\n')], plain, widthOf), undefined);
    assert.equal(spaceToAdd([words('ab\u{1f44d}')], plain, widthOf), 1);
  });

  it('is not added to joined scripts or where a width is unknown', () => {
    const widthOf = letters({ own: 10, basic: 9 });
    for (const text of ['\u0645\u0631\u062d\u0628\u0627', '\u0928\u092e\u0938\u094d\u0924\u0947', '\u09ac\u09be\u0982\u09b2\u09be', '\u0a2a\u0a70\u0a1c\u0a3e\u0a2c\u0a40', 'Menu \u0645\u0631\u062d\u0628\u0627']) assert.equal(spaceToAdd([words(text)], plain, widthOf), undefined, text);
    assert.equal(spaceToAdd([words('\u4f60\u597d')], plain, widthOf), 1);
    assert.equal(spaceToAdd([words('abc', 'gone')], plain, widthOf), undefined);
  });

  it('is taken back until no line is added', () => {
    const asked: number[] = [];
    const from = (limit: number) => (spacing: number): number => {
      asked.push(spacing);
      return spacing > limit ? 3 : 2;
    };
    assert.equal(spacingWithin(2, 2, from(1.3)), 1.3);
    assert.equal(spacingWithin(2, 2, from(0)), 0);
    assert.equal(spacingWithin(2, 2, from(5)), 2);
    assert.ok(asked.every((spacing) => spacing > 0 && spacing <= 2));
  });

  it('shrinks with the text of its box while the spacing of the text stays', () => {
    assert.equal(spacingCss('3px', 1.2), 'calc(3px + 1.2px * var(--open-artifacts-fit, 1))');
    assert.equal(spacingCss('-0.02em', 1), 'calc(-0.02em + 1px * var(--open-artifacts-fit, 1))');
  });
});

describe('the fonts of a file in basic fonts', () => {
  it('writes a stack that names the same basic font when it is read back', () => {
    for (const [stack, wanted] of [
      ['Inter, sans-serif', 'Arial'],
      ['"Playfair Display", serif', 'Georgia'],
      ['"JetBrains Mono", monospace', 'Courier New'],
      ['system-ui, sans-serif', 'Arial'],
    ] as const) {
      assert.equal(pptxFont(stack, 'basic'), wanted);
      assert.equal(pptxFont(basicStack(stack), 'basic'), wanted);
    }
    assert.equal(basicStack('Lora, serif'), '"Georgia", serif');
  });

  it('measures against a font of the text, or what stands in for an Office font', () => {
    assert.deepEqual(fontsToMatch('Inter, Roboto, sans-serif'), ['Inter']);
    assert.deepEqual(fontsToMatch('"Yu Gothic", "Noto Sans JP", sans-serif'), ['Yu Gothic', 'Noto Sans JP']);
    assert.deepEqual(fontsToMatch('system-ui, sans-serif'), []);
    assert.deepEqual(fontsToMatch('Arial, sans-serif'), []);
    assert.deepEqual(fontsToMatch('Georgia, serif'), []);
  });

  it('measures the letters as they are shown', () => {
    assert.equal(shownLetters('Net sales', 'uppercase'), 'NET SALES');
    assert.equal(shownLetters('Net Sales', 'lowercase'), 'net sales');
    assert.equal(shownLetters('net sales, don\u2019t', 'capitalize'), 'Net Sales, Don\u2019t');
    assert.equal(shownLetters('Net sales', 'none'), 'Net sales');
  });
});
