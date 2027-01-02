import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeckFace } from '@openartifactsai/slides-core';
import { carryFaces, familyVariants, variantChoices, variantKey, withSecondFont } from '../src/lib/fonts.ts';
import { linkedCuts, singleFamilyLink } from '../src/lib/google-links.ts';
import { fontFaceRule, syncDeckFonts, travellingFaceRule } from '../src/render/fonts.ts';

const blob = (digit: string): string => `/_blob/${digit.repeat(32)}`;
const link = (family: string, axes = ''): DeckFace => ({ family, href: `https://fonts.googleapis.com/css2?family=${family.replaceAll(' ', '+')}${axes}&display=swap` });
const keys = (stack: string, faces: Record<string, DeckFace> = {}): string[] => familyVariants(stack, faces).map(variantKey);

describe('the weights a font offers', () => {
  const brand = (...files: NonNullable<DeckFace['files']>): Record<string, DeckFace> => ({ brand: { family: 'Brand', files } });

  it('lists the deck\u2019s own files, and a variable one by the hundreds', () => {
    assert.deepEqual(keys('Brand, serif', brand({ src: blob('a'), weight: '400' }, { src: blob('b'), weight: '700' }, { src: blob('c'), weight: '400', style: 'italic' })).sort(), ['400', '400i', '700']);
    assert.deepEqual(keys('brand', brand({ src: blob('a'), weight: '300 800' })), ['300', '400', '500', '600', '700', '800']);
  });

  it('adds a bold drawn from the rest when every file is light', () => {
    assert.deepEqual(keys('Brand', brand({ src: blob('a'), weight: '300' }, { src: blob('b'), weight: '400' })), ['300', '400', '700']);
  });

  it('puts the current weight among them', () => {
    const faces = brand({ src: blob('a'), weight: '400' }, { src: blob('b'), weight: '700' });
    assert.deepEqual(variantChoices('Brand', { weight: 650, italic: false }, faces).map(variantKey), ['400', '700']);
    assert.deepEqual(variantChoices('Brand', { weight: 560, italic: true }, faces).map(variantKey), ['400', '600i', '700']);
  });

  it('goes by the deck\u2019s files before the catalog, and by the cuts a link names', () => {
    assert.deepEqual(keys('Inter', { inter: { family: 'Inter', src: blob('a'), files: [{ src: blob('a'), weight: '400' }, { src: blob('b'), weight: '900' }] } }), ['400', '900']);
    assert.deepEqual(keys('Lora', { lora: link('Lora', ':ital,wght@0,400;0,700;1,400') }).sort(), ['400', '400i', '700']);
  });

  it('lists what stands in for an Office font the deck does not carry', () => {
    const four = ['400', '400i', '700', '700i'];
    assert.deepEqual(keys('Aptos, Carlito'), four);
    assert.deepEqual(keys('Aptos'), four);
    assert.deepEqual(keys('Aptos, Lora', { lora: link('Lora', ':wght@400;700') }), ['400', '700']);
    assert.deepEqual(keys('Aptos, Carlito', { aptos: { family: 'aptos', files: [{ src: blob('a'), weight: '600' }] } }), ['600']);
  });
});

describe('a new first font', () => {
  const faces = { noto: link('Noto Sans SC'), lora: link('Lora') };

  it('keeps the deck font that stands second', () => {
    assert.equal(withSecondFont('Lora, serif', 'Inter, "Noto Sans SC", sans-serif', faces), "Lora, 'Noto Sans SC', serif");
  });

  it('drops the second when it is the new one, a generic or none of the deck\u2019s', () => {
    assert.equal(withSecondFont("'Noto Sans SC', sans-serif", 'Inter, "Noto Sans SC", sans-serif', faces), "'Noto Sans SC', sans-serif");
    assert.equal(withSecondFont('Lora, serif', 'Inter, sans-serif', faces), 'Lora, serif');
    assert.equal(withSecondFont('Lora, serif', 'Inter, SimHei, sans-serif', faces), 'Lora, serif');
    assert.equal(withSecondFont('', 'Inter, "Noto Sans SC"', faces), '');
  });
});

describe('room for another font', () => {
  const used = Array.from({ length: 27 }, (_, i) => link(`Used ${String.fromCharCode(65 + i)}`));
  const files = ['One', 'Two', 'Three'].map((name, i): DeckFace => ({ family: `File ${name}`, src: blob(String(i)) }));
  const spare = [link('Spare One'), link('Spare Two')];
  const deck = Object.fromEntries([...files, ...used, ...spare].map((face) => [face.family.toLowerCase().replaceAll(' ', '-'), face]));
  const usedNames = new Set(used.map((face) => face.family.toLowerCase()));

  it('drops only as many unused fonts as it needs, links before files', () => {
    const one = carryFaces(deck, [link('Lora')], usedNames)!;
    assert.deepEqual(Object.keys(deck).filter((key) => !(key in one)), ['spare-one']);
    assert.equal(Object.keys(one).length, 32);
    const three = carryFaces(deck, [link('Lora'), link('Inter'), link('Caveat')], usedNames)!;
    assert.deepEqual(Object.keys(deck).filter((key) => !(key in three)).sort(), ['file-one', 'spare-one', 'spare-two']);
  });

  it('drops an installed font nothing was stored of with the links', () => {
    const faces: Record<string, DeckFace> = { kept: { family: 'Kept', installed: [{ src: blob('a'), weight: '400', style: 'normal' }] }, mine: { family: 'Mine', installed: [] } };
    assert.deepEqual(Object.keys(carryFaces(faces, [link('Lora')], new Set(), 2)!), ['kept', 'lora']);
  });

  it('drops nothing while there is room, and gives up when every font is used', () => {
    const { 'spare-one': _one, ...room } = deck;
    assert.deepEqual(Object.keys(carryFaces(room, [link('Lora')], usedNames)!), [...Object.keys(room), 'lora']);
    assert.equal(carryFaces(deck, [link('Lora')], new Set(Object.values(deck).map((face) => face.family.toLowerCase()))), null);
  });

  it('leaves a family the deck has as it is', () => {
    assert.equal(carryFaces(deck, [{ family: 'FILE ONE', src: blob('f') }], usedNames), deck);
  });
});

describe('Google Fonts links', () => {
  const two = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Playfair+Display:ital,wght@0,400..900;1,400&display=swap';

  it('reads the cuts of one family', () => {
    assert.deepEqual(linkedCuts(two, 'playfair display'), [{ span: [400, 900], italic: false }, { span: [400, 400], italic: true }]);
    assert.deepEqual(linkedCuts(two, 'Lora'), []);
  });

  it('writes a link to one family alone', () => {
    assert.equal(singleFamilyLink(two, 'Inter'), 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap');
    assert.equal(singleFamilyLink(two, 'PLAYFAIR DISPLAY'), 'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400..900;1,400&display=swap');
    assert.equal(singleFamilyLink(two, 'Lora'), null);
  });
});

describe('font rules', () => {
  const copy = { src: blob('a'), weight: '500', style: 'normal' as const, local: 'Futura-Medium' };
  const face: DeckFace = { family: 'Futura', installed: [copy] };

  it('draws a reader\u2019s own copy of an installed font before the one sent along', () => {
    assert.equal(fontFaceRule(face, 'x.woff2', copy), '@font-face{font-family:"Futura";src:local("Futura-Medium"),url("x.woff2");font-weight:500;font-style:normal;font-display:swap}');
  });

  it('are the files of a face that names a link too, else the link', () => {
    const elements: { tag: string; href?: string; textContent?: string }[] = [];
    const page: Document = Object.assign(Object.create(null), {
      createElement: (tag: string) => ({ tag, setAttribute: () => {} }),
      head: { querySelectorAll: () => [], appendChild: (element: { tag: string }) => elements.push(element) },
    });
    const { href } = link('Lora');
    syncDeckFonts({ both: { family: 'Lora', href: href!, src: blob('a') }, linked: { family: 'Inter', href: href! } }, (src) => `x${src}`, page);
    assert.deepEqual(elements.map((element) => [element.tag, element.href ?? element.textContent]), [
      ['style', `@font-face{font-family:"Lora";src:url("x${blob('a')}");font-weight:100 900;font-display:swap}`],
      ['link', href],
    ]);
  });

  it('draws the file itself in a page that travels', () => {
    assert.equal(travellingFaceRule(face, 'x.woff2', copy), '@font-face{font-family:"Futura";src:url("x.woff2");font-weight:500;font-display:swap}');
    assert.match(travellingFaceRule(face, 'x.woff2', { ...copy, style: 'italic' }), /font-style:italic/);
  });
});
