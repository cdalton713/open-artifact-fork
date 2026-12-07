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
  });

  it('writes them into Word', async () => {
    const xml = entryOf((await exportDocFile(formatted(), person, new URLSearchParams({ format: 'docx' }))).bytes, 'word/document.xml');
    assert.match(xml, /<w:pPr><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"\/><w:ind w:left="720"\/><w:jc w:val="center"\/><\/w:pPr>/);
    assert.match(xml, /<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"[^>]*\/><w:sz w:val="36"\/><w:szCs w:val="36"\/><\/w:rPr><w:t xml:space="preserve">Big/);
    assert.match(xml, /<w:vertAlign w:val="superscript"\/><\/w:rPr><w:t xml:space="preserve">2/);
    assert.match(xml, /<w:tblW w:w="3000" w:type="dxa"\/><w:jc w:val="center"\/><w:tblBorders><w:top w:val="nil"\/>/);
  });
});
