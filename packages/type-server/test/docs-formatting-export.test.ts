/**
 * Character, paragraph and table formatting in the files a doc exports to: Word and the printed page draw the size,
 * font, raised text, spacing, alignment and table borders the doc keeps.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { after, describe, it } from 'node:test';
import { putDocBlob } from '../src/docs/blobs.ts';
import { ImportImages, ImportNotes } from '../src/docs/import.ts';
import { readDocx } from '../src/docs/import-docx.ts';
import { isAtom, shapeProblems } from '@openartifactsai/docs-core';
import { birth, type DocPerson, runCall } from '../src/docs/calls.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { exportDocFile } from '../src/docs/transfer.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };

const BLOCKS = [
  {
    type: 'paragraph',
    attrs: { indent: 36, lineSpacing: 150, spaceBefore: 6, spaceAfter: 12, align: 'center' },
    content: [
      { type: 'text', text: 'Big', marks: [{ type: 'fontSize', attrs: { size: '18' } }, { type: 'fontFamily', attrs: { font: 'georgia' } }] },
      { type: 'text', text: '2', marks: [{ type: 'baseline', attrs: { shift: 'super' } }] },
    ],
  },
  {
    type: 'table',
    attrs: { align: 'center', borders: 'none' },
    content: [
      { type: 'tableRow', content: [{ type: 'tableCell', attrs: { colwidth: [120] }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }, { type: 'tableCell', attrs: { colwidth: [80] }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] }] },
    ],
  },
];

/** One entry of a zip, by name. */
function entryOf(bytes: Buffer, wanted: string): string {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  let at = bytes.readUInt32LE(end + 16);
  for (let index = bytes.readUInt16LE(end + 10); index > 0; index--) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    if (name === wanted) {
      const local = bytes.readUInt32LE(at + 42);
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const data = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
      return (bytes.readUInt16LE(at + 10) === 0 ? Buffer.from(data) : inflateRawSync(data)).toString('utf8');
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  throw new Error(`no ${wanted} in the zip`);
}

describe('formatting in exported files', () => {
  const roots: string[] = [];
  const formatted = () => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-formatting-'));
    roots.push(root);
    assert.equal(birth(docDirOf(root), { name: 'Styled', doc: { markdown: '' } }, person).status, 200);
    const store = DocStore.open(docDirOf(root));
    const wrote = runCall(store, { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content: BLOCKS } } }] } }, person);
    assert.equal(wrote.status, 200, JSON.stringify(wrote.body));
    return store;
  };
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it('keeps the visible picture rectangle through print and Word import', async () => {
    const store = formatted();
    const blob = putDocBlob(roots.at(-1)!, Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
    const crop = { x: 0.25, y: 0.1, w: 0.5, h: 0.8 };
    const dims = { w: 800, h: 500 };
    const content = [{ type: 'paragraph', content: [{ type: 'media', attrs: { blob, dims, crop, alt: 'Detail', align: 'center' } }, { type: 'text', text: 'After' }] }];
    const op = { op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } } };
    const result = runCall(store, { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [op] } }, person);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const tab = store.tabIds()[0]!;
    const id = store.doc(tab).blocks.at(-1)!.inline![0]!.id;
    const setPicture = (attrs: Record<string, unknown>) => runCall(store, {
      tool: 'update', ref: { object: 'node', id: '' },
      payload: { ops: [{ op: 'set', target: { kind: 'chars', range: [id, id] }, attrs }] },
    }, person);
    const revision = store.doc(tab).rev;
    assert.notEqual(setPicture({ dims: null }).status, 200);
    assert.notEqual(setPicture({ dims: { w: 100_001, h: 10 } }).status, 200);
    assert.notEqual(setPicture({ crop: { x: 0.8, y: 0, w: 0.6, h: 1 } }).status, 200);
    assert.equal(store.doc(tab).rev, revision);
    const file = async (format: string) => (await exportDocFile(store, person, new URLSearchParams({ format }))).bytes;
    const page = (await file('html')).toString();
    assert.match(page, /width:400px;[^"]*overflow:hidden[^"]*aspect-ratio:400 \/ 400/);
    assert.match(page, /left:-50%;top:-12.5%;width:200%;height:125%/);
    assert.match(page, /<\/span>After/);
    const word = await file('docx');
    const xml = entryOf(word, 'word/document.xml');
    assert.match(xml, /<a:srcRect l="25000" t="10000" r="25000" b="10000"\/>/);
    assert.match(xml, /<wp:extent cx="3810000" cy="3810000"/);
    let n = 0;
    const blocks = readDocx(word, new ImportImages(), new ImportNotes()).tabs[0]!.make({ take: () => 'test.' + ++n });
    const item = blocks.flatMap(block => block.inline ?? []).find(i => isAtom(i) && i.atom === 'media');
    assert.ok(item && isAtom(item));
    assert.deepEqual(item.attrs?.crop, crop);
    assert.deepEqual(item.attrs?.dims, dims);
    assert.deepEqual(shapeProblems(blocks), []);
    item.attrs = { crop };
    assert.ok(shapeProblems(blocks).length);
    item.attrs = { dims, crop: { ...crop, x: 0.6 } };
    assert.ok(shapeProblems(blocks).length);
    assert.equal(setPicture({ width: 'medium' }).status, 200);
    assert.match((await file('html')).toString(), /width:50%;[^"]*overflow:hidden/);
    const resized = entryOf(await file('docx'), 'word/document.xml');
    const printedWidth = Number(/<wp:extent cx="(\d+)"/.exec(resized)?.[1]);
    const paper = Number(/<w:pgSz w:w="(\d+)"/.exec(resized)?.[1]);
    const margin = Number(/<w:pgMar [^>]*w:left="(\d+)"/.exec(resized)?.[1]);
    assert.equal(printedWidth, Math.round((paper - margin * 2) * 635 / 2));
  });

  it('prints the run size, font and raised text, and the paragraph and table styles', async () => {
    const html = (await exportDocFile(formatted(), person, new URLSearchParams({ format: 'html' }))).bytes.toString('utf8');
    assert.match(html, /<p style="padding-inline-start:36pt;line-height:1\.5;margin-top:6pt;margin-bottom:12pt;text-align:center">/);
    assert.match(html, /<span style="font-family:Georgia[^"]*;font-size:18pt">Big<\/span>/);
    assert.match(html, /<sup style="font-size:\.75em;line-height:0">2<\/sup>/);
    assert.match(html, /<table class="sized" data-align="center" style="width:200px" data-borders="none">/);
    assert.match(html, /table\[data-borders="none"\]/);
    // Headings 1 to 3 take the headings' font; 4 to 6 keep the text's.
    assert.match(html, /h1, h2, h3 \{ font-family:/);
    assert.doesNotMatch(html, /h4, h5, h6 \{ font-family:/);
    // Mixed CJK-Latin typography enhancements in HTML/print export.
    assert.match(html, /text-autospace: normal/);
    assert.match(html, /text-wrap: balance/);
    assert.match(html, /hanging-punctuation: first allow-end/);
    assert.match(html, /font-variant-numeric: lining-nums tabular-nums/);
  });

  it('numbers the first selected heading level from one in both print and Word', async () => {
    const store = formatted();
    const content = [2, 3, 2].map((level, index) => ({
      type: 'heading', attrs: { level, numbered: 1 }, content: [{ type: 'text', text: ['Plan', 'Cost', 'Outcome'][index] }],
    }));
    const op = { op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } } };
    const wrote = runCall(store, { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [op] } }, person);
    assert.equal(wrote.status, 200, JSON.stringify(wrote.body));
    const file = async (format: string) => (await exportDocFile(store, person, new URLSearchParams({ format }))).bytes;
    const html = (await file('html')).toString();
    assert.deepEqual([...html.matchAll(/class="heading-number">([^<]+)/g)].map(match => match[1]), ['1.', '1.1', '2.']);
    const word = entryOf(await file('docx'), 'word/document.xml').replace(/<[^>]+>/g, '');
    assert.match(word, /1\. Plan1\.1 Cost2\. Outcome/);
  });

  it('resolves theme text and fill choices in both print and Word', async () => {
    const store = formatted();
    const tab = store.tabIds()[0]!;
    const doc = store.doc(tab);
    const inline = doc.blocks.find(block => block.inline?.length)?.inline!;
    for (const item of inline) item.marks = { textColor: 'theme-accent', highlight: 'theme-header' };
    store.putDoc(tab, { ...doc, rev: doc.rev + 1 }, { by: 'human', user: person.id, sess: 'test' });
    store.setDisplay('theme', { id: 'warm', colors: { accent: '#335566', header: '#ddeeff' } });
    const file = async (format: string) => (await exportDocFile(store, person, new URLSearchParams({ format }))).bytes;
    const html = (await file('html')).toString();
    assert.match(html, /<span style="color:#335566"><mark style="background:#ddeeff">Big/);
    const word = entryOf(await file('docx'), 'word/document.xml');
    assert.match(word, /<w:color w:val="335566"/);
    assert.match(word, /w:fill="DDEEFF"/i);
  });

  it('exports the saved heading and body styles to Word and print', async () => {
    const store = formatted();
    store.setDisplay('theme', { id: 'modern', styles: { h1: { size: 40, color: '#aa5533', before: 0.25, after: 1.5, line: 1.25 }, body: { size: 18, after: 0.5, line: 1.75 } } });
    const file = async (format: string) => (await exportDocFile(store, person, new URLSearchParams({ format }))).bytes;
    assert.match((await file('html')).toString(), /section h1 .*font-size: 40px.*color: #aa5533/);
    const styles = entryOf(await file('docx'), 'word/styles.xml');
    assert.match(styles, /<w:docDefaults>.*?<w:sz w:val="27"/);
    assert.match(styles, /<w:pPrDefault><w:pPr><w:spacing w:after="135" w:line="420" w:lineRule="auto"/);
    assert.match(styles, /w:styleId="Heading1".*?<w:spacing w:before="150" w:after="900" w:line="300" w:lineRule="auto"/);
    assert.match(styles, /w:styleId="Heading1".*?<w:color w:val="aa5533"\/><w:spacing w:val="-15"\/><w:sz w:val="60"/);
  });

  it('writes them into Word', async () => {
    const xml = entryOf((await exportDocFile(formatted(), person, new URLSearchParams({ format: 'docx' }))).bytes, 'word/document.xml');
    assert.match(xml, /<w:pPr><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"\/><w:ind w:left="720"\/><w:jc w:val="center"\/><\/w:pPr>/);
    assert.match(xml, /<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"[^>]*\/><w:sz w:val="36"\/><w:szCs w:val="36"\/><\/w:rPr><w:t xml:space="preserve">Big/);
    assert.match(xml, /<w:vertAlign w:val="superscript"\/><\/w:rPr><w:t xml:space="preserve">2/);
    assert.match(xml, /<w:tblW w:w="3000" w:type="dxa"\/><w:jc w:val="center"\/><w:tblBorders><w:top w:val="nil"\/>/);
  });
});
