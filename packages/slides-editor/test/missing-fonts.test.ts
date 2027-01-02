import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { compileSlide, nodeAt, nodeText, parseDeckIndex, replaceOnSlide, type DeckFace, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { keptForFont } from '../src/lib/font-words.ts';
import { replaceFont, placeAt } from '../src/lib/font-put.ts';
import { missingAt, slideWithoutMissing, withoutMissing } from '../src/lib/missing-fonts.ts';
import { useInstalledFonts } from '../src/services/installed-fonts.ts';
import { askBeforeReplacing, askForMissingFont, drawableHere, drawableLabel, drawableSlide, dropFontQuestion, openTextEdit, useMissingFont } from '../src/services/missing-font.ts';
import { configureDeck, useDeck } from '../src/state/deck.ts';
import { useView } from '../src/state/view.ts';

const FACES: Record<string, DeckFace> = {
  futura: { family: 'Futura', installed: [] },
  didot: { family: 'Didot', installed: [] },
  gill: { family: 'Gill Sans', installed: [{ src: `/_blob/${'1'.repeat(32)}`, weight: '400', style: 'normal' }] },
  inter: { family: 'Inter', href: 'https://fonts.googleapis.com/css2?family=Inter&display=swap' },
};
const DECLARED = new Set(Object.values(FACES).map((face) => face.family.toLowerCase()));
const MISSING = new Set(['futura', 'didot']);

const read = (body: string, style = ''): Slide => compileSlide(`<section id="a"${style ? ` style="${style}"` : ''}>${body}</section>`, { id: 'a', faces: DECLARED }).slide!;

const LETTER = 'font-family: Futura, serif';

describe('text set in a font this computer lacks', () => {
  const at = (body: string, path: NodePath = [0], style = '') => missingAt(read(body, style), path, MISSING);

  it('is found by its own font, with the kind of letters it falls back to', () => {
    assert.deepEqual(at(`<p style="${LETTER}">A</p>`), { family: 'Futura', generic: 'serif' });
    assert.deepEqual(at('<p style="font-family: Didot">A</p>'), { family: 'Didot', generic: 'sans-serif' });
  });

  it('is found by the font of the slide around it', () => {
    assert.deepEqual(at('<p>A</p>', [0], 'font-family: Futura, monospace'), { family: 'Futura', generic: 'monospace' });
    assert.equal(at('<p style="font-family: Inter, sans-serif">A</p>', [0], 'font-family: Futura, monospace'), null);
  });

  it('is found by single words of it, and a table by any of its cells', () => {
    assert.equal(at(`<p>A <span data-words style="${LETTER}">B</span></p>`)?.family, 'Futura');
    assert.equal(at(`<table><tr><td>A</td><td><span data-words style="${LETTER}">B</span></td></tr></table>`)?.family, 'Futura');
  });

  it('is not one whose second font is missing, nor an element without words', () => {
    assert.equal(at('<p style="font-family: Inter, Futura, sans-serif">A</p>'), null);
    assert.equal(at('<div style="display:flex"><p>A</p></div>', [0], LETTER), null);
    assert.equal(missingAt(read(`<p style="${LETTER}">A</p>`), [0], new Set()), null);
  });
});

describe('what is added while a font is missing', () => {
  it('takes the kind of letters in place of the font', () => {
    const slide = read(`<p style="${LETTER}">A <span data-words style="font-family: Didot, monospace">B</span></p>`);
    const next = withoutMissing(slide.children[0]!, undefined, MISSING);
    assert.equal(next.style['font-family'], 'serif');
    assert.equal(next.kind === 'text' && next.runs[1]!.marks?.look?.['font-family'], 'monospace');
  });

  it('is the same element when nothing in it is missing', () => {
    const slide = read('<p style="font-family: Inter, Futura, sans-serif">A</p>');
    assert.equal(withoutMissing(slide.children[0]!, 'Inter, sans-serif', MISSING), slide.children[0]);
    assert.equal(slideWithoutMissing(slide, MISSING), slide);
  });

  it('does not take over the missing font of the slide', () => {
    const slide = read('<p>A</p><p style="font-family: Inter, sans-serif">B</p>');
    const [plain, own] = slide.children.map((node) => withoutMissing(node, 'Futura, serif', MISSING));
    assert.equal(plain!.style['font-family'], 'serif');
    assert.equal(own, slide.children[1]);
  });

  it('changes a whole slide, its own font included', () => {
    const next = slideWithoutMissing(read(`<p style="font-family: Didot, serif">A</p>`, 'font-family: Futura, sans-serif'), MISSING);
    assert.equal(next.style['font-family'], 'sans-serif');
    assert.equal(next.children[0]!.style['font-family'], 'serif');
  });
});

describe('replacing a missing font', () => {
  it('leaves the parts in other fonts alone', () => {
    const slide = read(`<p style="${LETTER}">A <span data-words style="font-family: Inter, sans-serif">B</span> <span data-words style="font-family: Futura, serif">C</span></p>`);
    const next = replaceFont(slide, placeAt('a', slide, [0]), 'Futura', 'Georgia, serif', FACES);
    const node = next.children[0]!;
    assert.equal(node.style['font-family'], 'Georgia, serif');
    assert.deepEqual(
      node.kind === 'text' && node.runs.filter((run) => run.text.trim()).map((run) => run.marks?.look?.['font-family']),
      [undefined, 'Inter, sans-serif', 'Georgia, serif'],
    );
  });
});

describe('find and replace', () => {
  it('leaves the words in a missing font', () => {
    const [kept, other] = [read(`<p style="${LETTER}">cat</p>`), read('<p style="font-family: Inter, sans-serif">cat</p>')].map((slide) =>
      replaceOnSlide(slide, 'cat', 'dog', {}, undefined, (on, path) => missingAt(on, path, MISSING) !== null),
    );
    assert.deepEqual([kept!.changed, kept!.left, nodeText(kept!.slide.children[0]!)], [0, 1, 'cat']);
    assert.deepEqual([other!.changed, other!.left, nodeText(other!.slide.children[0]!)], [1, 0, 'dog']);
  });

  it('says how many it left, and why', () => {
    assert.equal(keptForFont(1, 0), '1 match wasn\u2019t changed because of its font. Edit the text to pick another.');
    assert.equal(keptForFont(3, 0), '3 matches weren\u2019t changed because of their font. Edit the text to pick another.');
    assert.equal(keptForFont(1, 1), '1 match can\u2019t be changed here. 1 match wasn\u2019t changed because of its font. Edit the text to pick another.');
    assert.equal(keptForFont(2, 4), '4 matches can\u2019t be changed here. 2 matches weren\u2019t changed because of their font. Edit the text to pick another.');
  });
});

describe('editing such text', () => {
  const SOURCE = `<section id="a" style="font-family: Inter, sans-serif"><p style="${LETTER}">Words</p><p>Plain</p><table><tr><td>A</td></tr></table><div style="display:flex"><p style="${LETTER}">In a box</p><img src="/_blob/${'2'.repeat(32)}" alt=""></div></section>`;
  const index = JSON.stringify({ v: 5, title: 'Deck', order: ['a', 'b'], faces: FACES });
  const slide = (): Slide => useDeck.getState().slides['a']!.slide;
  const setFont = (path: NodePath, css: string): void => {
    const changed = replaceFont(slide(), placeAt('a', slide(), path), 'Futura', css, FACES);
    useDeck.getState().apply('Font', { slides: { a: changed } });
  };
  const asked = () => useMissingFont.getState().question;

  beforeEach(() => {
    configureDeck(parseDeckIndex(index).index, null, ['a', 'b']);
    useDeck.getState().load({ title: 'Deck', readOnly: false, index: { text: index, hash: 'h' }, slides: { a: { text: SOURCE, hash: 'h-a' }, b: { text: '<section id="b"><p>B</p></section>', hash: 'h-b' } } });
    useView.setState({ current: 'a', selection: [[0]], textEdit: null });
    useInstalledFonts.setState({ access: 'granted', listed: true, families: ['Didot'] });
    dropFontQuestion();
  });

  it('asks instead, and edits once the font was replaced', () => {
    let ready = 0;
    openTextEdit({ slideId: 'a', path: [0] }, () => (ready += 1));
    assert.deepEqual([asked()?.family, asked()?.generic, useView.getState().textEdit, ready], ['Futura', 'serif', null, 0]);
    setFont([0], 'Georgia, serif');
    asked()!.resume();
    assert.deepEqual([useView.getState().textEdit, ready], [{ slideId: 'a', path: [0] }, 1]);
  });

  it('edits text in a font that is there right away', () => {
    openTextEdit({ slideId: 'a', path: [1] });
    assert.equal(asked(), null);
    assert.deepEqual(useView.getState().textEdit, { slideId: 'a', path: [1] });
  });

  it('asks nothing before it is known which fonts are installed', () => {
    useInstalledFonts.setState({ access: 'unknown', families: [] });
    openTextEdit({ slideId: 'a', path: [0] });
    assert.equal(asked(), null);
  });

  it('does not edit while the font is still missing, or once the words or the selection changed', () => {
    const edits = (change: () => void): boolean => {
      openTextEdit({ slideId: 'a', path: [0] });
      const question = asked()!;
      change();
      question.resume();
      const { textEdit } = useView.getState();
      useView.setState({ textEdit: null });
      return textEdit !== null;
    };
    assert.equal(edits(() => {}), false);
    assert.equal(edits(() => useView.setState({ selection: [[1]] })), false);
    useView.setState({ selection: [[0]] });
    assert.equal(
      edits(() => {
        const next = replaceOnSlide(slide(), 'Words', 'Others', {}).slide;
        useDeck.getState().apply('Text', { slides: { a: next } });
        setFont([0], 'Georgia, serif');
      }),
      false,
    );
  });

  it('asks about the next missing font of the same text', () => {
    useInstalledFonts.setState({ families: [] });
    const two = read(`<p style="${LETTER}">A <span data-words style="font-family: Didot, serif">B</span></p>`);
    useDeck.getState().apply('Text', { slides: { a: two } });
    openTextEdit({ slideId: 'a', path: [0] });
    setFont([0], 'Georgia, serif');
    asked()!.resume();
    assert.equal(asked()!.family, 'Didot');
    assert.equal(useView.getState().textEdit, null);
  });

  it('asks before one text takes the place of it, and goes on after', () => {
    const pasted = read('<p>New</p>').children;
    let runs = 0;
    assert.equal(askBeforeReplacing([[0]], pasted, () => (runs += 1)), true);
    assert.equal(runs, 0);
    setFont([0], 'Georgia, serif');
    asked()!.resume();
    assert.equal(runs, 1);
    assert.equal(askBeforeReplacing([[0]], pasted, () => (runs += 1)), false);
  });

  it('does not go on replacing once another element is selected', () => {
    let runs = 0;
    askBeforeReplacing([[0]], read('<p>New</p>').children, () => (runs += 1));
    setFont([0], 'Georgia, serif');
    useView.setState({ selection: [[1]] });
    asked()!.resume();
    assert.equal(runs, 0);
  });

  it('asks about the one text in a selected box, not when a table or several elements come', () => {
    useView.setState({ selection: [[3]] });
    const never = (): void => assert.fail();
    const [text, table] = [read('<p>New</p>').children, read('<table><tr><td>A</td></tr></table>').children];
    assert.equal(askBeforeReplacing([[3]], table, never), false);
    assert.equal(askBeforeReplacing([[0]], [...text, ...text], never), false);
    assert.equal(askBeforeReplacing([[3]], text, never), true);
    assert.deepEqual(asked()!.path, [3, 0]);
  });

  it('gives new text, slides and labels a font that is there', () => {
    const around = { ...slide(), style: { ...slide().style, 'font-family': 'Futura, serif' } };
    assert.equal(drawableHere(read('<p>New</p>').children, around)[0]!.style['font-family'], 'serif');
    assert.equal(drawableSlide(around).style['font-family'], 'serif');
    assert.equal(drawableLabel(null, around, [0]), null);
    assert.equal(askForMissingFont([1], () => {}), false);
    assert.ok(nodeAt(slide(), [1]));
  });
});
