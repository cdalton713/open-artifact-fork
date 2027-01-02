import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeckFace } from '@openartifactsai/slides-core';
import { faceWithFiles, regularFirst } from '../src/lib/added-faces.ts';
import { currentOption, fontOptions, optionStack, typedOption, type FontMenuContext, type FontOption } from '../src/lib/font-options.ts';
import { FACE_LIMIT_REASON, fontRefusal, fontsAdded, refusalOf } from '../src/lib/font-words.ts';
import { addedFamily, deckCanName, menuFamilies, noFontMatches, typedFamily } from '../src/lib/installed-names.ts';
import { letterKind } from '../src/lib/letterforms.ts';

const HERE = 'In this presentation';
const ALL = 'All fonts';
const menu = (part: Partial<FontMenuContext> = {}, stack: string | null = null): FontOption[] =>
  fontOptions(stack, 'Style default', { faces: {}, systems: [], installed: [], used: new Set(), room: true, unshared: () => false, ...part });
const labels = (options: readonly FontOption[], group: string): string[] => options.filter((option) => option.group === group).map((option) => option.label);
const find = (options: readonly FontOption[], group: string, label: string): FontOption => options.find((option) => option.group === group && option.label === label)!;

describe('what the Font menu lists', () => {
  it('starts with the inherited font, then the presentation, the design systems and every font', () => {
    const options = menu({
      faces: { inter: { family: 'Inter', href: 'https://fonts.googleapis.com/css2?family=Inter' } },
      systems: [{ title: 'Acme', families: [{ family: 'Acme Sans', face: { family: 'Acme Sans', src: '/_blob/a' } }, { family: 'Lora', face: null }] }],
    });
    assert.deepEqual([...new Set(options.map((option) => option.group))], ['', HERE, 'Acme', ALL]);
    assert.deepEqual(labels(options, ''), ['Style default']);
    assert.deepEqual(labels(options, HERE), ['Inter', 'Sans-serif', 'Serif', 'Monospace']);
    assert.deepEqual(labels(options, 'Acme'), ['Acme Sans', 'Lora']);
    assert.deepEqual(labels(options, ALL).slice(0, 4), ['Arial', 'Bebas Neue', 'Caveat', 'Courier New']);
    assert.ok(labels(options, ALL).includes('Helvetica') && labels(options, ALL).includes('Inter'));
    assert.equal(new Set(options.map((option) => option.value)).size, options.length);
  });

  it('lists an installed font once, in the spelling the deck uses', () => {
    const options = menu({
      faces: { 'brandon grotesque': { family: 'Brandon Grotesque', installed: [] } },
      systems: [{ title: 'Acme', families: [{ family: 'Futura', face: null }] }],
      installed: ['arial', 'BRANDON GROTESQUE', 'Futura', 'Optima'],
    });
    const everything = labels(options, ALL);
    assert.deepEqual(everything.filter((label) => /arial|brandon|futura|optima/i.test(label)), ['Arial', 'Brandon Grotesque', 'Optima']);
    assert.deepEqual(find(options, 'Acme', 'Futura').face, { family: 'Futura', installed: [] });
    assert.deepEqual(find(options, ALL, 'Optima').face, { family: 'Optima', installed: [] });
  });

  it('keeps what the deck cannot take in sight, with the reason', () => {
    const options = menu({
      room: false,
      faces: { inter: { family: 'Inter', href: 'x' } },
      systems: [{ title: 'Acme', families: [{ family: 'Nowhere', face: null }, { family: 'Acme Sans', face: { family: 'Acme Sans', src: '/_blob/a' } }] }],
      installed: ['Optima'],
    });
    assert.equal(find(options, ALL, 'Optima').title, FACE_LIMIT_REASON);
    assert.equal(find(options, ALL, 'Lora').disabled, true);
    assert.equal(find(options, 'Acme', 'Acme Sans').title, FACE_LIMIT_REASON);
    assert.match(find(options, 'Acme', 'Nowhere').title!, /^This font isn\u2019t in the presentation yet/);
    for (const label of ['Inter', 'Arial', 'Helvetica']) assert.equal(find(options, ALL, label).disabled, undefined);
  });

  it('puts fonts the deck uses without carrying them under the presentation', () => {
    const options = menu({ used: new Set(['georgia', 'optima']), installed: ['Optima'] }, 'Gone, serif');
    assert.deepEqual(labels(options, HERE), ['Gone', 'Sans-serif', 'Serif', 'Monospace', 'Georgia', 'Optima']);
    assert.equal(currentOption(options, 'Gone, serif')!.label, 'Gone');
  });

  it('tells design systems of one name apart', () => {
    const one = { title: 'Acme', families: [{ family: 'Lora', face: null }] };
    assert.deepEqual([...new Set(menu({ systems: [one, one, { ...one, title: ALL }] }).map((option) => option.group))].slice(2), ['Acme', 'Acme 2', 'All fonts 2', ALL]);
  });

  it('marks a font only people who have it see, and offers the design system\u2019s file for it', () => {
    const faces = { futura: { family: 'Futura', installed: [] } };
    const file = { family: 'Futura', src: '/_blob/a' };
    const options = menu({ faces, unshared: (family) => family === 'Futura', systems: [{ title: 'Acme', families: [{ family: 'Futura', face: file }] }] });
    assert.equal(find(options, HERE, 'Futura').unshared, true);
    assert.equal(find(options, HERE, 'Futura').face, undefined);
    assert.equal(find(options, 'Acme', 'Futura').face, file);
  });

  it('finds the line of a stored font', () => {
    const options = menu({ faces: { inter: { family: 'Inter', href: 'x' } } });
    assert.equal(currentOption(options, null)!.label, 'Style default');
    assert.equal(currentOption(options, 'inter, sans-serif')!.group, HERE);
    assert.equal(currentOption(options, 'Helvetica, Arial, sans-serif')!.label, 'Helvetica');
    assert.equal(currentOption(options, 'monospace')!.label, 'Monospace');
  });

  it('writes the fallback the text has, the one known, or the one measured', () => {
    const options = menu({ installed: ['Courier Prime'] });
    const measured = (): 'monospace' => 'monospace';
    assert.equal(optionStack(find(options, ALL, 'Lora'), 'Arial, sans-serif', measured), 'Lora, serif');
    assert.equal(optionStack(find(options, ALL, 'Lora'), "lora, 'Noto Sans SC', cursive", measured), "lora, 'Noto Sans SC', cursive");
    assert.equal(optionStack(find(options, ALL, 'Courier Prime'), null, measured), "'Courier Prime', monospace");
    assert.equal(optionStack(find(options, HERE, 'Serif'), null, measured), 'serif');
    assert.equal(optionStack(typedOption('Courier Prime', true), null, measured), "'Courier Prime', monospace");
  });
});

describe('a font found by its name', () => {
  const context = { listed: false, known: [], installed: () => true };

  it('is offered from three letters on, when it is installed and the list does not have it', () => {
    assert.equal(typedFamily('Optima', context), 'Optima');
    assert.equal(typedFamily('Op', context), null);
    assert.equal(typedFamily('Optima', { ...context, listed: true }), null);
    assert.equal(typedFamily('Optima', { ...context, installed: () => false }), null);
  });

  it('gets capitals when typed in small letters, or the spelling already found', () => {
    assert.equal(typedFamily('brandon grotesque', context), 'Brandon Grotesque');
    assert.equal(typedFamily('PP mori', context), 'PP mori');
    assert.equal(typedFamily('sf pro text', { ...context, known: ['SF Pro Text'] }), 'SF Pro Text');
  });

  it('says how to find one unless every font is listed', () => {
    assert.equal(noFontMatches(false), 'No matches. To find an installed font, type its full name.');
    assert.equal(noFontMatches(true), 'No matches');
  });
});

describe('names a deck can use', () => {
  it('leaves out system, picture and generic fonts', () => {
    assert.deepEqual(menuFamilies(['.SF NS', 'Optima', 'Font Awesome 6', 'Apple Color Emoji', '2x4', 'Serif', 'S\u00f6hne']), ['Optima', 'S\u00f6hne']);
    assert.equal(deckCanName('x'.repeat(41)), false);
  });

  it('makes one from a font file\u2019s', () => {
    assert.equal(addedFamily('Acme & Sons (Bold)'), 'Acme Sons Bold');
    assert.equal(addedFamily('2 Fast 2 Read'), 'Fast 2 Read');
    assert.equal(addedFamily('\u601d\u6e90\u9ed1\u4f53'), null);
    assert.equal(addedFamily('A'.repeat(60)), 'A'.repeat(40));
  });
});

describe('files added to a typeface', () => {
  const file = (src: string, weight = '400', style = 'normal') => ({ src, weight, style });

  it('makes the upright one nearest regular the main one, and lists italics last', () => {
    const face = faceWithFiles(undefined, 'Acme', [file('i', '400', 'italic'), file('b', '700'), file('m', '500')]);
    assert.deepEqual(face, { family: 'Acme', src: 'm', files: [{ src: 'm', weight: '500' }, { src: 'b', weight: '700' }, { src: 'i', style: 'italic' }] });
    assert.deepEqual(faceWithFiles(undefined, 'Acme', [file('r')]), { family: 'Acme', src: 'r' });
  });

  it('are judged by the one nearest regular', () => {
    assert.deepEqual(regularFirst([file('i', '400', 'italic'), file('b', '700'), file('l', '300')]).map((one) => one.src), ['l', 'b', 'i']);
    assert.deepEqual(regularFirst([file('r'), file('v', '100 900')]).map((one) => one.src), ['v', 'r']);
  });

  it('tell the kind of their letters by an i, an M and the foot of an H', () => {
    assert.equal(letterKind({ narrow: 60, wide: 60, foot: 40, stem: 10 }), 'monospace');
    assert.equal(letterKind({ narrow: 30, wide: 90, foot: 40, stem: 20 }), 'serif');
    assert.equal(letterKind({ narrow: 30, wide: 90, foot: 26, stem: 20 }), 'sans-serif');
  });

  it('replaces the file of the same weight and slant, and all of a slant with a variable one', () => {
    const held = faceWithFiles(undefined, 'Acme', [file('r'), file('b', '700'), file('i', '400', 'italic')]);
    assert.deepEqual(faceWithFiles(held, 'acme', [file('b2', '700')]).files?.map((one) => one.src), ['b2', 'i']);
    assert.deepEqual(faceWithFiles(held, 'acme', [file('v', '100 900')]).files?.map((one) => one.src), ['v', 'i']);
    assert.equal(faceWithFiles(held, 'acme', [file('v', '100 900')]).family, 'Acme');
  });

  it('turns copies of an installed font into files beside the ones added', () => {
    const held: DeckFace = { family: 'Futura', installed: [{ src: 'r', weight: '400', style: 'normal' }, { src: 'b', weight: '700', style: 'normal' }] };
    assert.deepEqual(faceWithFiles(held, 'Futura', [file('b2', '700')]), { family: 'Futura', src: 'r', files: [{ src: 'b2', weight: '700' }] });
  });

  it('leaves a Google font as it is until a regular upright file comes', () => {
    const held: DeckFace = { family: 'Lora', href: 'https://fonts.googleapis.com/css2?family=Lora' };
    assert.equal(faceWithFiles(held, 'Lora', [file('b', '700')]), held);
    assert.equal(faceWithFiles(held, 'Lora', [file('i', '400', 'italic')]), held);
    assert.deepEqual(faceWithFiles(held, 'Lora', [file('r')]), { family: 'Lora', src: 'r' });
  });
});

describe('what adding fonts says', () => {
  it('gives the reason all files share, else that they failed', () => {
    assert.equal(refusalOf([null, null]), null);
    assert.equal(refusalOf(['too-large', 'too-large']), 'too-large');
    assert.equal(refusalOf(['too-large', 'name']), 'failed');
    assert.equal(refusalOf([null, 'name']), 'failed');
  });

  it('names the reason, for one file and for several', () => {
    assert.equal(fontRefusal('not-a-font', 1), 'One file can\u2019t be used. Add a .ttf, .otf, .woff, or .woff2 font.');
    assert.equal(fontRefusal('too-large', 2), '2 font files are over the 32 MB limit. Try their .woff2 versions, which are smaller.');
    assert.equal(fontRefusal('name', 1), 'One font\u2019s name can\u2019t be used here. Try another font.');
    assert.equal(fontRefusal('failed', 3), '3 font files couldn\u2019t be added. Try again, or try other files.');
    assert.deepEqual([fontsAdded(1), fontsAdded(2)], ['1 font added to the Font menu.', '2 fonts added to the Font menu.']);
  });
});
