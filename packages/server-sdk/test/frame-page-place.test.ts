/**
 * Where a page puts its reader back when it loads again: by what was on the screen, not by a number of pixels
 * (client/page/reading-place.ts).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { el, showPage, type PageElement } from './page-dom.ts';

showPage([]);
const { keptPlace, marksOnScreen, topFor } = await import('../src/frame/client/page/reading-place.ts');

const WORDS = ['The first part is about the harbour.', 'The second part follows the river.', 'The third part climbs the hill.', 'The fourth part looks back at it all.'];
/** Paragraphs of 300 px each from `top`. */
const paragraphs = (words: readonly string[], top = 0): PageElement[] => words.map((text, i) => el('p', { top: top + i * 300, height: 300 }, text));

describe('what is kept of the screen', () => {
  it('is the texts on it, the ones that start on it first', () => {
    showPage(paragraphs(WORDS), { scrollY: 400 });
    const marks = marksOnScreen();
    assert.deepEqual(marks.map(({ tag, nth, of, top }) => ({ tag, nth, of, top })), [
      { tag: 'P', nth: 2, of: 4, top: 200 },
      { tag: 'P', nth: 3, of: 4, top: 500 },
      { tag: 'P', nth: 1, of: 4, top: -100 },
    ]);
    assert.ok(marks.every((mark) => mark.words !== 0));
  });

  it('is not what stays put while the page scrolls, nor what is in a box scrolled itself', () => {
    const header = el('header', { top: 0, height: 80 }, [el('p', { top: 0, height: 80 }, 'A header that is always there')], {}, { position: 'fixed' });
    const list = el('div', { top: 700, height: 300 }, [el('p', { top: 700, height: 300 }, 'An entry far down a long list')]);
    list.scrollTop = 40;
    showPage([header, ...paragraphs(WORDS.slice(0, 2)), list], { scrollY: 400 });
    assert.deepEqual(marksOnScreen().map(({ tag, nth }) => [tag, nth]), [['P', 2]]);
  });

  it('is read back only when it is a place', () => {
    const mark = { words: 5, top: 10, tag: 'P', nth: 0, of: 1 };
    assert.deepEqual(keptPlace({ p: '', y: 40, marks: [mark, { ...mark, top: 'x' }, null] }), { p: '', y: 40, marks: [mark] });
    assert.deepEqual(keptPlace({ p: 'about.html', y: 40, a: [['#x', 3]] }), { p: 'about.html', y: 40 }, 'without marks the pixels are all there is');
    for (const none of [null, 'x', { y: 3 }, { p: '', y: -1 }, { p: '', y: Number.NaN }]) assert.equal(keptPlace(none), null);
  });
});

describe('the place in the next version of the page', () => {
  /** The marks of `WORDS` with the window at 400, in a page that now shows `parts`. */
  const next = (parts: PageElement[]): number | null => {
    showPage(paragraphs(WORDS), { scrollY: 400 });
    const marks = marksOnScreen();
    showPage(parts);
    return topFor(marks);
  };

  it('is by the same words, wherever they are now', () => {
    assert.equal(next(paragraphs(['Something new comes before the rest.', ...WORDS])), 700);
    assert.equal(next(paragraphs([WORDS[2]!, WORDS[0]!])), 0, 'no further up than the top');
  });

  it('is by the next text when the first was taken out', () => {
    assert.equal(next(paragraphs([WORDS[0]!, WORDS[1]!, WORDS[3]!], 1000)), 1100);
  });

  it('is by its number among its kind when the words were edited', () => {
    assert.equal(next(paragraphs(WORDS.map((words) => words.replace('part', 'chapter')), 50)), 450);
  });

  it('is by where it was in the document when there are more of its kind and other words', () => {
    assert.equal(next([...paragraphs(WORDS.map((words) => words.replace('part', 'chapter')), 80), el('p', { top: 1400, height: 100 }, 'One more')]), 480);
  });

  it('does not choose between two texts that read the same', () => {
    const twice = [...paragraphs(WORDS.slice(0, 3)), el('p', { top: 900, height: 300 }, WORDS[2]), el('p', { top: 1200, height: 300 }, WORDS[3])];
    assert.equal(next(twice), 700, 'the fourth part says where');
  });

  it('is by an id before the number, whatever the words are now', () => {
    const named = (id: string, words: string, top: number): PageElement => el('p', { top, height: 300 }, words, { id });
    showPage([named('a', 'Alpha is the first letter', 0), named('b', 'Beta is the second letter', 300), named('c', 'Gamma is the third one', 600)], { scrollY: 200 });
    const marks = marksOnScreen();
    showPage([named('b', 'Now this one is first', 0), named('c', 'And this one second', 300), named('a', 'And this one third', 600)]);
    assert.equal(marks[0]!.path, '#b');
    assert.equal(topFor(marks), 0);
  });

  it('is nowhere when the page shows none of it', () => {
    assert.equal(next([el('h2', { top: 0, height: 60 }, 'All of it is gone')]), null);
    const hidden = paragraphs(WORDS);
    for (const part of hidden) part.box.height = 0;
    assert.equal(next(hidden), null);
  });

  it('is not measured by a header that stays put', () => {
    const header = el('p', { top: 0, height: 60 }, WORDS[2], {}, { position: 'fixed' });
    assert.equal(next([header, ...paragraphs([WORDS[3]!], 900)]), 400);
  });

  it('has the pictures in it load at once', () => {
    showPage([el('p', { top: 500, height: 300 }, ['Words with a picture among them', el('img', { top: 600, height: 0 }, [], { src: 'late.png' })])], { scrollY: 400 });
    const marks = marksOnScreen();
    const picture = el('img', { top: 700, height: 0 }, [], { src: 'late.png' }) as PageElement & { loading?: string };
    showPage([el('p', { top: 600, height: 300 }, ['Words with a picture among them', picture])]);
    assert.equal(topFor(marks), 500);
    assert.equal(picture.loading, 'eager');
  });
});
