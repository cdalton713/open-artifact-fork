import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, parseDeckIndex, type DeckFace, type Slide } from '@openartifactsai/slides-core';
import { usedFamilies } from '../src/lib/font-use.ts';
import { facesLeftOut } from '../src/lib/font-words.ts';
import { copiedFaces, pastedFaces, readCopiedFaces, takeOnFaces, type PastedFontSources } from '../src/lib/pasted-fonts.ts';
import { configureDeck, useDeck } from '../src/state/deck.ts';

const google = (query: string): string => `https://fonts.googleapis.com/css2?family=${query}&display=swap`;
const BLOB = `/_blob/${'1'.repeat(32)}`;
const PAIR = 'https://fonts.googleapis.com/css2?family=Fraunces:wght@400;700&family=Archivo+Narrow:ital,wght@0,500;1,500&display=swap';

const carried = (...faces: DeckFace[]): Record<string, DeckFace> => Object.fromEntries(faces.map((face, index) => [`f${index}`, face]));

describe('the fonts a copy names', () => {
  const faces = carried(
    { family: 'Fraunces', href: PAIR },
    { family: 'Futura', installed: [{ src: BLOB, weight: '400', style: 'normal' }] },
    { family: 'House Sans', src: BLOB },
    { family: 'House Serif', src: BLOB, href: google('House+Serif') },
    { family: 'Didot', installed: [] },
  );

  it('are links as they stand and installed fonts by name, never files', () => {
    assert.deepEqual(copiedFaces(faces, new Set(['fraunces', 'futura', 'house sans', 'house serif'])), [
      { family: 'Fraunces', href: PAIR },
      { family: 'Futura', installed: [] },
    ]);
  });

  it('are only those the copied content is set in', () => {
    assert.deepEqual(copiedFaces(faces, new Set(['didot', 'arial'])), [{ family: 'Didot', installed: [] }]);
    assert.deepEqual(copiedFaces(faces, new Set()), []);
  });

  it('are read back from any clipboard, leaving out what is no font', () => {
    assert.deepEqual(readCopiedFaces([{ family: 'Fraunces', href: PAIR }, null, 'Lora', { href: PAIR }, { family: 'a{b}' }, { family: 'Didot', installed: [] }]), [
      { family: 'Fraunces', href: PAIR },
      { family: 'Didot', installed: [] },
    ]);
    assert.deepEqual(readCopiedFaces(undefined), []);
    assert.deepEqual(readCopiedFaces({ family: 'Lora' }), []);
  });
});

describe('the fonts a deck takes on with a paste', () => {
  const found = (families: string[], sources: Partial<PastedFontSources> = {}): DeckFace[] =>
    pastedFaces(families, { faces: {}, systems: [], copied: [], installedHere: () => false, ...sources });

  it('are linked on their own, whatever else the copied link names', () => {
    const copied = [{ family: 'Archivo Narrow', href: PAIR }];
    assert.deepEqual(found(['archivo narrow'], { copied }), [{ family: 'Archivo Narrow', href: google('Archivo+Narrow:ital,wght@0,500;1,500') }]);
  });

  it('do not come from a link that names other fonts, or lies elsewhere', () => {
    assert.deepEqual(found(['didot'], { copied: [{ family: 'Didot', href: PAIR }] }), []);
    assert.deepEqual(found(['didot'], { copied: [{ family: 'Didot', href: 'https://fonts.example.com/css2?family=Didot' }] }), []);
  });

  it('are the files of a design system before the copied link', () => {
    const systems = [{ family: 'Fraunces', src: '_ds/house/fraunces.woff2' }];
    assert.deepEqual(found(['fraunces'], { systems, copied: [{ family: 'Fraunces', href: PAIR }] }), systems);
  });

  it('are the copied link before the font of the menu, and that one when nothing was copied', () => {
    assert.deepEqual(found(['lora'], { copied: [{ family: 'Lora', href: google('Lora:wght@500') }] }), [{ family: 'Lora', href: google('Lora:wght@500') }]);
    assert.deepEqual(found(['lora']), [{ family: 'Lora', href: google('Lora:wght@400;500;600;700') }]);
  });

  it('are an installed font only where it is installed too', () => {
    const copied = [{ family: 'Futura', installed: [] }];
    assert.deepEqual(found(['futura'], { copied }), []);
    assert.deepEqual(found(['futura'], { copied, installedHere: (family) => family === 'Futura' }), copied);
    assert.deepEqual(found(['futura'], { installedHere: () => true }), []);
  });

  it('are none the deck has already, nor one that needs no face', () => {
    assert.deepEqual(found(['fraunces', 'arial', 'sans-serif'], { faces: carried({ family: 'Fraunces', src: BLOB }), copied: [{ family: 'Fraunces', href: PAIR }] }), []);
  });

  it('leave a second font nobody has out of the text', () => {
    const read = (fonts: DeckFace[]): string => {
      const slide = compileSlide('<section id="a"><p style="font-family: Lora, \'Noto Nowhere\', serif">A</p></section>', { id: 'a', faces: fonts.map((font) => font.family) }).slide!;
      return slide.children[0]!.style['font-family']!;
    };
    assert.equal(read(found(['lora', 'noto nowhere', 'serif'])), 'Lora, serif');
  });
});

describe('a paste into the deck', () => {
  const many = (count: number, prefix = 'Font'): DeckFace[] => Array.from({ length: count }, (_, i) => ({ family: `${prefix} ${i}`, href: google(`${prefix}+${i}`) }));

  it('makes room among the fonts nothing is set in', () => {
    const faces = carried(...many(32));
    const used = new Set([...many(31).map((face) => face.family.toLowerCase()), 'lora']);
    const next = takeOnFaces(faces, [{ family: 'Lora', href: google('Lora') }], used);
    assert.deepEqual(next.leftOut, []);
    assert.equal(Object.keys(next.faces).length, 32);
    assert.ok(Object.values(next.faces).some((face) => face.family === 'Lora'));
    assert.ok(!Object.values(next.faces).some((face) => face.family === 'Font 31'));
  });

  it('leaves out the fonts there is no room for, and takes on the others', () => {
    const faces = carried(...many(31));
    const used = new Set([...many(31), ...many(3, 'Extra')].map((face) => face.family.toLowerCase()));
    const next = takeOnFaces(faces, many(3, 'Extra'), used);
    assert.deepEqual(next.leftOut, ['Extra 1', 'Extra 2']);
    assert.equal(Object.keys(next.faces).length, 32);
  });

  it('takes on no font that did not end up on a slide', () => {
    const faces = carried(...many(2));
    assert.equal(takeOnFaces(faces, many(1, 'Extra'), new Set(['font 0'])).faces, faces);
  });

  it('says which fonts were left out and how far to bring the deck down', () => {
    assert.equal(facesLeftOut(['Lora']), 'A presentation carries up to 32 typefaces, so Lora was left out. Ask the agent to bring it down to 31 typefaces, then paste again.');
    assert.equal(
      facesLeftOut(['Lora', 'Caveat', 'Futura']),
      'A presentation carries up to 32 typefaces, so Lora, Caveat, & Futura were left out. Ask the agent to bring it down to 29 typefaces, then paste again.',
    );
  });

  it('brings the text and its font in one step, taken back and done again together', () => {
    const deck = JSON.stringify({ openArtifacts: 'slides', v: 1, order: ['a'] });
    configureDeck(parseDeckIndex(deck).index, null, ['a']);
    useDeck.getState().load({ title: 'Deck', readOnly: false, index: { text: deck, hash: 'h' }, slides: { a: { text: '<section id="a"></section>', hash: 'h-a' } } });
    const pasted: Slide = compileSlide('<section id="a"><p style="font-family: Fraunces, serif">A</p></section>', { id: 'a', faces: ['Fraunces'] }).slide!;
    const { index } = useDeck.getState();
    const { faces } = takeOnFaces(index.faces, pastedFaces(['fraunces'], { faces: index.faces, systems: [], copied: [{ family: 'Fraunces', href: PAIR }], installedHere: () => false }), usedFamilies([pasted]));
    useDeck.getState().apply('Paste', { slides: { a: pasted }, index: { ...index, faces } });
    const now = () => [Object.values(useDeck.getState().index.faces).map((face) => face.href), useDeck.getState().slides.a!.slide.children[0]?.style['font-family']];
    const together = [[google('Fraunces:wght@400;700')], 'Fraunces, serif'];
    assert.deepEqual(now(), together);
    useDeck.getState().undoStep();
    assert.deepEqual(now(), [[], undefined]);
    useDeck.getState().redoStep();
    assert.deepEqual(now(), together);
  });
});
