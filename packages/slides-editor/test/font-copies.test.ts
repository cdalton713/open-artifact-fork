import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { StoredFontFace } from '@openartifactsai/editor-kit';
import { parseDeckIndex, type DeckFace } from '@openartifactsai/slides-core';
import { guardFontCopies, plainestCopies, rewriteInstalledFace, withCopies } from '../src/services/installed-face.ts';
import { lacksCopies, missingFamilies } from '../src/lib/missing-fonts.ts';
import { configureDeck, useDeck } from '../src/state/deck.ts';

const blob = (n: number): string => `/_blob/${String(n).repeat(32)}`;
const indexText = (faces: Record<string, DeckFace> = {}): string => JSON.stringify({ v: 5, title: 'Deck', order: ['a'], faces });

function load(faces?: Record<string, DeckFace>): void {
  configureDeck(parseDeckIndex(indexText(faces)).index, null, ['a']);
  useDeck.getState().load({ title: 'Deck', readOnly: false, index: { text: indexText(faces), hash: 'h' }, slides: { a: { text: '<section id="a"><h1>A</h1></section>', hash: 'h-a' } } });
}

const faces = (): Record<string, DeckFace> => useDeck.getState().index.faces;
const COPY = { src: blob(1), weight: '400', style: 'normal' as const };
const pickFutura = (): void => {
  const { index } = useDeck.getState();
  useDeck.getState().apply('Font', { index: { ...index, faces: { ...index.faces, futura: { family: 'Futura', installed: [] } } } });
};

describe('copies of an installed font that arrive after the choice', () => {
  beforeEach(() => load());

  it('join the entry without a step of their own', () => {
    pickFutura();
    const { revision } = useDeck.getState();
    assert.equal(rewriteInstalledFace('futura', (face) => withCopies(face, [COPY])), true);
    assert.deepEqual(faces()['futura'], { family: 'Futura', installed: [COPY] });
    assert.equal(useDeck.getState().undo.length, 1);
    assert.ok(useDeck.getState().revision > revision);
  });

  it('go with an undone choice and come back when it is done again', () => {
    pickFutura();
    rewriteInstalledFace('Futura', (face) => withCopies(face, [COPY]));
    useDeck.getState().undoStep();
    assert.equal(faces()['futura'], undefined);
    useDeck.getState().redoStep();
    assert.deepEqual(faces()['futura']!.installed, [COPY]);
  });

  it('reach a choice undone before they arrived', () => {
    pickFutura();
    useDeck.getState().undoStep();
    rewriteInstalledFace('Futura', (face) => withCopies(face, [COPY]));
    assert.equal(faces()['futura'], undefined);
    useDeck.getState().redoStep();
    assert.deepEqual(faces()['futura']!.installed, [COPY]);
  });

  it('are not written to a deck that cannot be edited', () => {
    pickFutura();
    useDeck.setState({ readOnly: true });
    assert.equal(rewriteInstalledFace('Futura', (face) => withCopies(face, [COPY])), false);
    assert.deepEqual(faces()['futura']!.installed, []);
  });

  it('take the place of older ones of the same weight and slant', () => {
    const old = [{ ...COPY, src: blob(2), letters: 'abc' }, { src: blob(3), weight: '700', style: 'normal' as const }];
    assert.deepEqual(withCopies({ family: 'Futura', installed: old }, [COPY]).installed, [COPY, old[1]]);
  });

  it('are one for each weight and slant, of the plainest width', () => {
    const stored = (local: string, weight: string, style: 'normal' | 'italic' = 'normal'): StoredFontFace => ({ family: 'Futura', src: `/${local}`, mime: 'font/ttf', local, weight, style });
    const copies = plainestCopies([stored('Futura-CondensedMedium', '500'), stored('Futura-Medium', '500'), stored('Futura-MediumItalic', '500', 'italic'), stored('Futura-Bold', '700')]);
    assert.deepEqual(copies.map((copy) => [copy.local, copy.weight, copy.style]), [['Futura-Medium', '500', 'normal'], ['Futura-MediumItalic', '500', 'italic'], ['Futura-Bold', '700', 'normal']]);
  });

  it('are put back when a version written elsewhere lost them', async () => {
    load({ futura: { family: 'Futura', installed: [COPY] } });
    const stop = guardFontCopies();
    useDeck.getState().remoteIndex(indexText({ futura: { family: 'Futura', installed: [] } }), 'h2');
    await Promise.resolve();
    assert.deepEqual(faces()['futura']!.installed, [COPY]);
    stop();
  });
});

describe('what is known of the deck\u2019s installed fonts', () => {
  const deck = {
    a: { family: 'Futura', installed: [] },
    b: { family: 'Optima', installed: [COPY] },
    c: { family: 'Didot', installed: [{ ...COPY, letters: 'abc' }] },
    d: { family: 'Lora', href: 'https://fonts.googleapis.com/css2?family=Lora' },
  };

  it('says which ones others do not see', () => {
    assert.deepEqual(Object.values(deck).filter((face) => lacksCopies(deck, face.family)).map((face) => face.family), ['Futura']);
  });

  it('says which ones are missing here: not installed, and without a copy of every letter', () => {
    assert.deepEqual([...missingFamilies(deck, () => false)], ['futura', 'didot']);
    assert.deepEqual([...missingFamilies(deck, (family) => family === 'Futura')], ['didot']);
  });
});
