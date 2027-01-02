import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkSlidesProject,
  compileSlide,
  drawnFontFiles,
  FAMILY_PATTERN,
  faceOrigin,
  FIT_FLOOR,
  normalizeDeckIndex,
  parseFontFamily,
  readDeckFace,
  serializeDeckIndex,
  serializeSlide,
  weightSpan,
  type DeckFace,
  type TextNode,
} from '../src/index.ts';

const blob = (letter: string): string => `/_blob/${letter.repeat(32)}`;
const [A, B, C] = [blob('a'), blob('b'), blob('c')];
const LINK = 'https://fonts.googleapis.com/css2?family=Inter&display=swap';

const read = (face: unknown): { face: DeckFace | undefined; notes: string[] } => {
  const notes: string[] = [];
  return { face: readDeckFace(face, (note) => notes.push(note)), notes };
};
const messages = (faces: unknown): string[] =>
  checkSlidesProject(new Map([
    ['deck.json', JSON.stringify({ v: 4, title: 'T', order: ['s1'], faces })],
    ['slides/s1.html', '<section id="s1"><h1>Hi</h1></section>'],
  ])).filter((problem) => problem.file === 'deck.json').map((problem) => `${problem.level}: ${problem.message}`);

describe('files of one family', () => {
  it('keeps every weight and slant, in one spelling, through a save', () => {
    const index = normalizeDeckIndex({ faces: { inter: { family: 'Inter', files: [{ src: A, weight: 400 }, { src: B, weight: 'bold', style: 'oblique 10deg' }, { src: C, weight: '800 300' }] } } });
    assert.deepEqual(index.faces.inter?.files, [
      { src: A, weight: '400' },
      { src: B, weight: '700', style: 'italic' },
      { src: C, weight: '300 800' },
    ]);
    assert.deepEqual(normalizeDeckIndex(JSON.parse(serializeDeckIndex(index))).faces, index.faces);
  });

  it('reads a weight as one number or a range from 1 to 1000', () => {
    assert.deepEqual([400, 649.6, 'normal', 'bold', ' 300 800 ', 0, 2000].map(weightSpan), [[400, 400], [650, 650], [400, 400], [700, 700], [300, 800], [1, 1], [1000, 1000]]);
    assert.deepEqual(['heavy', '', '300  800', '1 2 3', 12345, NaN, null, undefined].map(weightSpan), Array(8).fill(undefined));
  });

  it('uses the first of two files of one weight and slant, and says so', () => {
    const { face, notes } = read({ family: 'Inter', files: [{ src: A, weight: 400, style: 'normal' }, { src: B, weight: '400' }] });
    assert.deepEqual(face, { family: 'Inter', files: [{ src: A, weight: '400' }] });
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /b{32} is a second file of weight 400/);
  });

  it('joins two mentions of one file', () => {
    const files = (one: object, two: object, src?: string) => read({ family: 'Inter', ...(src ? { src } : {}), files: [{ src: A, ...one }, { src: A, ...two }, { src: B, weight: 900 }] }).face?.files?.[0];
    assert.deepEqual(files({ weight: '300' }, { weight: '800' }), { src: A, weight: '300 800' });
    assert.deepEqual(files({ weight: '300', style: 'italic' }, { weight: '300', style: 'italic' }), { src: A, weight: '300', style: 'italic' });
    assert.deepEqual(files({ weight: '300', style: 'italic' }, { weight: '300' }), { src: A, weight: '300' });
    assert.deepEqual(files({ weight: '300' }, {}), { src: A });
    assert.deepEqual(files({ weight: '300' }, { weight: '800' }, A), { src: B, weight: '900' }, 'the main file covers both on its own');
  });

  it('takes a stretch from 50% to 200% only', () => {
    const { face, notes } = read({ family: 'Inter', files: [{ src: A, weight: 400, stretch: '75%' }, { src: B, weight: 400, stretch: '300%' }, { src: C, weight: 700, stretch: 'condensed' }] });
    assert.deepEqual(face?.files, [{ src: A, weight: '400', stretch: '75%' }, { src: B, weight: '400' }, { src: C, weight: '700' }]);
    assert.equal(notes.length, 2);
  });

  it('writes a lone file that states nothing as the face\u2019s own file', () => {
    assert.deepEqual(read({ family: 'Inter', files: [{ src: A }] }).face, { family: 'Inter', src: A });
    assert.deepEqual(read({ family: 'Inter', src: A, files: [{ src: A }] }).face, { family: 'Inter', src: A });
    assert.deepEqual(read({ family: 'Inter', files: [{ src: A, stretch: '75%' }] }).face, { family: 'Inter', files: [{ src: A, stretch: '75%' }] });
  });

  it('reads an upload named without its first slash', () => {
    assert.deepEqual(read({ family: 'Inter', src: A.slice(1) }).face, { family: 'Inter', src: A });
  });
});

describe('what a page declares for a family', () => {
  const drawn = (face: object): string[] => drawnFontFiles({ family: 'Inter', ...face }).map((file) => `${file.src[7]} ${file.weight}${file.style === 'italic' ? 'i' : ''}`);

  it('fills in a weight only for the first file that states none', () => {
    assert.deepEqual(drawn({ src: A }), ['a 100 900']);
    assert.deepEqual(drawn({ files: [{ src: A }, { src: B, weight: '700' }] }), ['a 400', 'b 700']);
    assert.deepEqual(drawn({ files: [{ src: A }, { src: B }] }), ['a 100 900']);
    assert.deepEqual(drawn({ files: [{ src: A }, { src: B, style: 'italic' }] }), ['a 100 900', 'b 100 900i']);
  });

  it('puts the main file first, with what the list states about it', () => {
    assert.deepEqual(drawn({ src: A, files: [{ src: B, weight: '700' }] }), ['a 400', 'b 700']);
    assert.deepEqual(drawn({ src: A, files: [{ src: B, weight: '700' }, { src: A, weight: '300' }] }), ['a 300', 'b 700']);
  });

  it('prefers files to a link, and never falls back from a bad file to the link', () => {
    assert.equal(faceOrigin({ family: 'Inter', href: LINK, src: A }), 'files');
    assert.equal(faceOrigin({ family: 'Inter', href: LINK }), 'link');
    assert.equal(faceOrigin({ family: 'Inter', href: LINK, src: '/fonts/inter.woff2' }), 'files');
    assert.deepEqual(drawn({ href: LINK, src: '/fonts/inter.woff2' }), []);
    assert.equal(faceOrigin({ family: 'Inter', installed: [] }), 'none');
  });
});

describe('a font installed on the author\u2019s computer', () => {
  it('keeps the copies that say what they are', () => {
    const copy = { src: A, weight: '400', style: 'normal', local: 'Futura-Medium', letters: 'abc' };
    const index = normalizeDeckIndex({
      faces: {
        futura: { family: 'Futura', installed: [copy, { ...copy, weight: 400 }, { ...copy, weight: 'bold' }, { ...copy, style: 'oblique' }, { ...copy, src: 'project/ds/x/a.woff2' }, { src: B, weight: '100 900', style: 'italic', local: 'no spaces' }] },
        seravek: { family: 'Seravek', installed: [] },
      },
    });
    assert.deepEqual(index.faces.futura?.installed, [copy, { src: B, weight: '100 900', style: 'italic' }]);
    assert.deepEqual(index.faces.seravek, { family: 'Seravek', installed: [] });
    assert.deepEqual(normalizeDeckIndex(JSON.parse(serializeDeckIndex(index))).faces, index.faces);
    assert.deepEqual(drawnFontFiles(index.faces.futura!), [{ src: A, weight: '400', style: 'normal', local: 'Futura-Medium' }, { src: B, weight: '100 900', style: 'italic' }]);
  });

  it('keeps 32 copies and 20000 letters of each', () => {
    const face = readDeckFace({ family: 'Futura', installed: Array.from({ length: 33 }, (_, at) => ({ src: A, weight: String(at + 1), style: 'normal', letters: 'x'.repeat(20_001) })) });
    assert.equal(face?.installed?.length, 32);
    assert.equal(face?.installed?.[0]?.letters?.length, 20_000);
  });

  it('is read only from a face with no file and no link', () => {
    assert.deepEqual(readDeckFace({ family: 'Futura', src: A, installed: [] }), { family: 'Futura', src: A });
    assert.deepEqual(readDeckFace({ family: 'Futura', href: LINK, installed: [] }), { family: 'Futura', href: LINK });
  });

  it('counts as declared, and needs no file', () => {
    assert.deepEqual(messages({ futura: { family: 'Futura', installed: [] } }), []);
    const { slide, diagnostics } = compileSlide('<section id="s"><h1 style="font-family:Futura, sans-serif">Hi</h1></section>', { id: 's', faces: ['Futura'] });
    assert.equal(slide.children[0]!.style['font-family'], 'Futura, sans-serif');
    assert.deepEqual(diagnostics, []);
  });
});

describe('checking the typefaces', () => {
  it('takes accented Latin names', () => {
    for (const name of ['S\u00F6hne', 'Fran\u00E7aise Neue', 'x'.repeat(40)]) assert.ok(FAMILY_PATTERN.test(name), name);
    for (const name of ['\u00D7Font', '\u00F7Font', '\u017FFont', '1Font', ' Font', 'x'.repeat(41), 'A\u00D7B', '']) assert.ok(!FAMILY_PATTERN.test(name), name);
    assert.deepEqual(messages({ 's\u00F6hne': { family: 'S\u00F6hne', src: A } }), []);
    assert.deepEqual(parseFontFamily('S\u00F6hne, "S\u00F6hne Breit", serif', new Set(['s\u00F6hne', 's\u00F6hne breit'])), { ok: true, value: "'S\u00F6hne', 'S\u00F6hne Breit', serif" });
  });

  it('reports the files as they are written', () => {
    const files = (list: unknown) => messages({ inter: { family: 'Inter', files: list } });
    assert.deepEqual(files([{ src: A, weight: '300 800' }, { src: B, weight: 'bold', style: 'italic' }, { src: C.slice(1), weight: 950 }]), []);
    assert.match(files([{ src: A, weight: 'heavy' }])[0]!, /^error: face "inter" file 1 weight "heavy" must be a number 1 to 1000, or "300 800"/);
    assert.match(files({ src: A })[0]!, /^error: face "inter" has neither/);
    assert.match(files({ src: A })[1]!, /^error: face "inter" files must be an array/);
    assert.match(files([{ src: A }, { weight: 400 }])[0]!, /^error: face "inter" file 2 must name its src/);
    assert.match(files(Array.from({ length: 25 }, () => ({ src: A })))[0]!, /25 files \u2014 at most 24/);
    assert.match(files([{ src: A, weight: 400 }, { src: B, weight: 400 }])[0]!, /^info: face "inter": .* second file of weight 400/);
  });
});

describe('type sizes and families in a slide', () => {
  const size = (value: string) => {
    const { slide, diagnostics } = compileSlide(`<section id="s"><p style="font-size:${value}">Hi</p></section>`, { id: 's', lints: false });
    return [slide.children[0]!.style['font-size'], diagnostics.length];
  };

  it('keeps sizes from 2px to 1000px', () => {
    assert.deepEqual(['4px', '6pt', '1px', '1200px', '2px', '1000px'].map(size), [['4px', 0], ['8px', 1], ['2px', 1], ['1000px', 1], ['2px', 0], ['1000px', 0]]);
    assert.equal(FIT_FLOOR.px, 8);
  });

  it('lets a later inherit undo a family', () => {
    const { slide, diagnostics } = compileSlide('<section id="s"><div style="font-family:\'Courier New\'"><p style="font-family:Georgia;font-family:inherit">a</p></div></section>', { id: 's', lints: false });
    assert.deepEqual(diagnostics, []);
    assert.doesNotMatch(serializeSlide(slide), /Georgia|inherit/);
    const words = compileSlide('<section id="s"><p>a <span data-words style="font-family:Georgia;font-family:unset;font-size:20px">b</span></p></section>', { id: 's', lints: false });
    assert.deepEqual(words.diagnostics, []);
    assert.deepEqual((words.slide.children[0] as TextNode).runs[1]?.marks?.look, { 'font-size': '20px' });
  });

  it('keeps the name of an Office font the deck does not carry', () => {
    assert.deepEqual(parseFontFamily('Aptos, Carlito', new Set(['carlito'])), { ok: true, value: 'Aptos, Carlito' });
    assert.equal((parseFontFamily('Nonesuch, serif', new Set()) as { value: string }).value, 'serif');
  });

  it('keeps platform CJK fallback stacks and CJK-Latin typography properties', () => {
    assert.deepEqual(parseFontFamily("Inter, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif", new Set(['inter'])), {
      ok: true,
      value: "Inter, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    });
    const { slide, diagnostics } = compileSlide(
      '<section id="s"><p style="text-autospace:normal;font-kerning:normal;font-variant-numeric:lining-nums tabular-nums">2026年Q4</p></section>',
      { id: 's', lints: false },
    );
    assert.deepEqual(diagnostics, []);
    const style = (slide.children[0] as TextNode).style;
    assert.equal(style['text-autospace'], 'normal');
    assert.equal(style['font-kerning'], 'normal');
    assert.equal(style['font-variant-numeric'], 'lining-nums tabular-nums');
  });
});
