import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addedFamilies,
  faceFromFileName,
  faceFromFontTables,
  fontFaceRule,
  fontMime,
  readAddedFonts,
  readFontFaceRule,
  sharedRefusal,
  withAddedFaces,
  withFontFaces,
  writeAddedFonts,
  type AddedFace,
} from '../src/lib/font-files.ts';

const bytes = (text: string) => new Uint8Array([...text].map((letter) => letter.charCodeAt(0)));

/** A minimal font: a `name` table with family 1 and, when given, an OS/2 weight. */
function tinyFont(family: string, weight?: number): ArrayBuffer {
  const name = new Uint8Array(family.length * 2);
  [...family].forEach((letter, index) => { name[index * 2 + 1] = letter.charCodeAt(0); });
  const tables = weight === undefined ? 1 : 2;
  const nameTable = 6 + 12 + name.length;
  const os2Table = 8;
  const headerSize = 12 + tables * 16;
  const buffer = new ArrayBuffer(headerSize + nameTable + (weight === undefined ? 0 : os2Table));
  const view = new DataView(buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables);
  const nameAt = headerSize;
  view.setUint32(12, 0x6e616d65);
  view.setUint32(20, nameAt);
  view.setUint16(nameAt + 2, 1);
  view.setUint16(nameAt + 4, 18);
  view.setUint16(nameAt + 6, 3);
  view.setUint16(nameAt + 10, 0x409);
  view.setUint16(nameAt + 12, 1);
  view.setUint16(nameAt + 14, name.length);
  view.setUint16(nameAt + 16, 0);
  new Uint8Array(buffer, nameAt + 18).set(name);
  if (weight !== undefined) {
    const at = nameAt + nameTable;
    view.setUint32(28, 0x4f532f32);
    view.setUint32(36, at);
    view.setUint16(at + 4, weight);
    view.setUint16(at + 6, 1);
  }
  return buffer;
}

describe('added font files', () => {
  it('tells a font from its first bytes', () => {
    assert.equal(fontMime(bytes('wOF2')), 'font/woff2');
    assert.equal(fontMime(bytes('wOFF')), 'font/woff');
    assert.equal(fontMime(bytes('OTTO')), 'font/otf');
    assert.equal(fontMime(new Uint8Array([0, 1, 0, 0])), 'font/ttf');
    assert.equal(fontMime(bytes('%PDF')), null);
  });

  it('reads the face from a file name', () => {
    assert.deepEqual(faceFromFileName('Inter-SemiBoldItalic.woff2', []), { family: 'Inter', style: 'italic', weight: '600' });
    assert.deepEqual(faceFromFileName('PlayfairDisplay-Regular.ttf', []), { family: 'Playfair Display', style: 'normal', weight: '400' });
    assert.deepEqual(faceFromFileName('Recursive_VariableFont_wght.ttf', []), { family: 'Recursive', style: 'normal', weight: '100 900' });
    assert.deepEqual(faceFromFileName('source_sans-700.woff', ['Source Sans']), { family: 'Source Sans', style: 'normal', weight: '700' });
    assert.deepEqual(faceFromFileName('IBMPlexMono-ExtraBoldItalic.ttf', []), { family: 'IBM Plex Mono', style: 'italic', weight: '800' });
    assert.deepEqual(faceFromFileName('Inter-VariableFont_opsz,wght.ttf', []), { family: 'Inter', style: 'normal', weight: '100 900' });
    assert.deepEqual(faceFromFileName('noto-serif-ExtraLight.otf', []), { family: 'Noto Serif', style: 'normal', weight: '200' });
    assert.deepEqual(faceFromFileName('Lora.woff2', []), { family: 'Lora', style: 'normal', weight: '400' });
  });

  it('reads the family and weight a font names for itself', () => {
    assert.deepEqual(faceFromFontTables(tinyFont('Brand Sans', 700)), { family: 'Brand Sans', weight: '700' });
    assert.deepEqual(faceFromFontTables(tinyFont('Brand Sans')), { family: 'Brand Sans', weight: '400' });
  });

  it('writes and reads back the same rule', () => {
    const face: AddedFace = { family: 'Brand Sans', style: 'normal', weight: '400', src: '/_blob/abc', format: 'woff2', local: 'BrandSans-Regular' };
    const rule = fontFaceRule(face);
    assert.equal(rule, '@font-face{font-family:"Brand Sans";font-style:normal;font-weight:400;font-display:swap;src:local("BrandSans-Regular"),url("/_blob/abc") format("woff2")}');
    assert.deepEqual(readFontFaceRule(rule), face);
    assert.equal(readFontFaceRule('@font-face{font-family:"x;y"}'), null);
    assert.equal(readFontFaceRule(rule.replace('font-display:swap', 'font-display:block')), null, 'only rules written here');
    assert.equal(readFontFaceRule(rule.replace('local("BrandSans-Regular")', 'local("Brand Sans")')), null, 'a local name is a PostScript name');
    assert.equal(readFontFaceRule(rule.replace('font-weight:400', 'font-weight:bold')), null);
    const { local: _local, ...fileOnly } = face;
    assert.deepEqual(readFontFaceRule(rule.replace('local("BrandSans-Regular"),', '')), fileOnly);
  });

  it('keeps one face per family, style and weight', () => {
    const a: AddedFace = { family: 'Brand', style: 'normal', weight: '400', src: '/a', format: 'woff2' };
    const b: AddedFace = { ...a, src: '/b' };
    const c: AddedFace = { ...a, weight: '700', src: '/c' };
    const list = withAddedFaces([a, c], [b]);
    assert.deepEqual(list.map((face) => face.src), ['/c', '/b']);
    assert.deepEqual(readAddedFonts(writeAddedFonts(list)), list);
    assert.deepEqual(addedFamilies([a, c, { ...a, family: 'brand' }]), ['Brand']);
  });

  it('puts the rules in the artboard head once, moving no element', () => {
    const rule = '@font-face{font-family:"Brand";font-style:normal;font-weight:400;font-display:swap;src:url("/a") format("woff2")}';
    const template = '\n<helmet><style>body{margin:0}</style></helmet>\n<p>Hi</p>\n';
    const once = withFontFaces(template, [rule]);
    assert.equal(once, `\n<helmet><style>\n${rule}\nbody{margin:0}</style></helmet>\n<p>Hi</p>\n`);
    assert.equal(withFontFaces(once, [rule]), once);
    assert.equal(withFontFaces('\n<p>Hi</p>\n', [rule]), `\n<p>Hi</p>\n<helmet><style>\n${rule}\n</style></helmet>\n`);
  });

  it('says one reason for several refused files', () => {
    assert.equal(sharedRefusal([]), undefined);
    assert.equal(sharedRefusal(['too-large', 'too-large']), 'too-large');
    assert.equal(sharedRefusal(['too-large', 'not-a-font']), 'failed');
  });
});

describe('choosing an added font', () => {
  it('sets the font and adds its rules in one edit, keeping every address', async () => {
    const { applyOp, addressOf } = await import('../src/lib/ops.ts');
    const { parseDcDocument, parseTemplate } = await import('@openartifactsai/dc');
    const modelOf = (text: string) => parseTemplate(parseDcDocument(text).template!.text);
    const rule = '@font-face{font-family:"Brand";font-style:normal;font-weight:400;font-display:swap;src:url("/a") format("woff2")}';
    const source = '<x-dc>\n<helmet><style>body{margin:0}</style></helmet>\n<p>Hi</p>\n</x-dc>';
    const before = modelOf(source);
    const p = before.elements.find((element) => element.tag === 'p')!;
    const address = addressOf(before, p);
    const result = applyOp(source, { kind: 'style', targets: [address], patch: { 'font-family': 'Brand, sans-serif' }, fontFaces: [rule] });
    assert.ok(result);
    assert.ok(result.source.includes(rule));
    assert.match(result.source, /<p style="font-family:\s*Brand, sans-serif;?">Hi<\/p>/);
    const after = modelOf(result.source);
    assert.equal(after.elements[address.tid]!.tag, 'p');
    const bare = applyOp(source, { kind: 'style', targets: [address], patch: {}, fontFaces: [rule] });
    assert.ok(bare?.source.includes(rule));
    const scripted = '<x-dc>\n<p>Hi</p>\n</x-dc>\n<script type="text/x-dc" data-dc-script>\nconst s = "</x-dc>";\n</script>\n';
    const scriptedModel = modelOf(scripted);
    const withScript = applyOp(scripted, { kind: 'style', targets: [addressOf(scriptedModel, scriptedModel.elements.find((element) => element.tag === 'p')!)], patch: {}, fontFaces: [rule] });
    assert.ok(withScript);
    assert.ok(withScript.source.indexOf(rule) < withScript.source.indexOf('</x-dc>'));
    assert.ok(parseDcDocument(withScript.source).template!.text.includes('<helmet><style>'));
  });
});
