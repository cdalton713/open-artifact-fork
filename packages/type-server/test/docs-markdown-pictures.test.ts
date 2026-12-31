/**
 * Markdown with its pictures: a zip of `<doc>.md` and `images/`, asked for by the page. A picture that can't go along
 * leaves its words and is counted; an export that doesn't ask keeps `blob/<id>`.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isAtom } from '@openartifactsai/docs-core';
import { putDocBlob } from '../src/docs/blobs.ts';
import { birth, type DocPerson } from '../src/docs/calls.ts';
import { findChrome } from '../src/docs/chrome.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { exportDocFile } from '../src/docs/transfer.ts';
import { readZip } from '../src/unzip.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };
const noChrome = findChrome() ? false : 'no Chrome on this computer';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0, 0xff, 0xd9]);
const WEBP = Buffer.concat([Buffer.from('RIFF\x1a\0\0\0WEBPVP8L\x0d\0\0\0\x2f', 'latin1'), Buffer.alloc(16)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>');
const picturePath = (bytes: Uint8Array, extension: string) => `images/image-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${extension}`;

/** A doc of `write`'s markdown, whose pictures are stored first: `write` gets each one's `blob/<id>`. */
function made(t: TestContext, write: (stored: (bytes: Uint8Array) => string) => string, name = 'Field notes'): DocStore {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-pictures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const answer = birth(docDirOf(root), { name, doc: { markdown: write(bytes => putDocBlob(root, bytes)) } }, person);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return DocStore.open(docDirOf(root));
}

const ask = (store: DocStore, query: string, allowBrowser = false) => exportDocFile(store, person, new URLSearchParams(`format=markdown${query}`), allowBrowser);

async function opened(store: DocStore, allowBrowser = false) {
  const file = await ask(store, '&pictures=1', allowBrowser);
  assert.equal(file.mime, 'application/zip', file.bytes.toString().slice(0, 200));
  const zip = readZip(file.bytes, 16 * 1024 * 1024);
  const [first, ...rest] = [...zip.keys()];
  return { file, first, rest, text: zip.get(first!)!().toString(), read: (entry: string) => zip.get(entry)!() };
}

test('a picture shown three times goes along once, and an SVG leaves its words', async t => {
  const store = made(t, stored => {
    const png = stored(PNG);
    return `# Site\n\n![North face](${png})\n\n![](${png})\n\n| View | Picture |\n| --- | --- |\n| front | ![Door](${png}) |\n\n![Floor plan](${stored(SVG)})\n`;
  });
  const { file, first, rest, text, read } = await opened(store);
  assert.equal(file.name, 'Field notes.zip');
  assert.equal(first, 'Field notes.md');
  assert.deepEqual(rest, ['images/image-6b7fa434f92a8b80.png']);
  assert.deepEqual(read(rest[0]!), PNG);
  assert.equal(text.split('](images/image-6b7fa434f92a8b80.png)').length - 1, 3);
  assert.match(text, /^!\[North face\]\(images/m);
  assert.match(text, /^Floor plan$/m);
  assert.doesNotMatch(text, /blob\//);
  assert.deepEqual(file.notes, [{ code: 'kept_as_text', what: 'image (could not be converted)', count: 1 }]);
  assert.deepEqual((await opened(store)).file.bytes, file.bytes, 'the same doc makes the same file');
});

test('PNG, JPEG and GIF go as they are; WebP, a cropped picture, a video and a missing file leave their words', async t => {
  const store = made(t, stored =>
    [`![one](${stored(PNG)})`, `![two](${stored(JPEG)})`, `![three](${stored(GIF)})`, `![four](${stored(WEBP)})`, `![five](blob/${'0'.repeat(32)})`, `![six](${stored(PNG)})`, `![seven](${stored(PNG)})`, `![web](${stored(PNG)})`].join('\n\n'),
  );
  const [tab] = store.tabIds();
  const change = (index: number, attrs: Record<string, unknown>) => {
    const item = store.doc(tab!).blocks[index]!.inline![0]!;
    if (isAtom(item)) item.attrs = { ...item.attrs, ...attrs };
  };
  change(5, { crop: { x: 0, y: 0, w: 0.5, h: 1 }, dims: { w: 1, h: 1 } });
  change(6, { mime: 'video/mp4' });
  change(7, { blob: undefined, src: 'https://example.com/a.png' });
  const { file, rest, text, read } = await opened(store);
  assert.deepEqual(rest, [picturePath(PNG, 'png'), picturePath(JPEG, 'jpeg'), picturePath(GIF, 'gif')]);
  assert.deepEqual(rest.map(read), [PNG, JPEG, GIF]);
  assert.equal(text, `![one](${rest[0]})\n\n![two](${rest[1]})\n\n![three](${rest[2]})\n\nfour\n\nfive\n\nsix\n\nseven\n\n![web](https://example.com/a.png)\n`);
  assert.deepEqual(
    Object.fromEntries(file.notes.map(note => [note.what, note.count])),
    { 'image (could not be converted)': 2, 'image (not available here)': 1, 'video (description only)': 1 },
  );
});

test('a stored file that is no picture we can read is one that could not go along, not one that is missing', async t => {
  const teal = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="teal"/></svg>');
  const file = await ask(made(t, stored => `![Pond](${stored(teal)})\n\n![Noise](${stored(Buffer.from('noise'))})\n\n![Gone](blob/${'0'.repeat(32)})`), '&pictures=1');
  assert.equal(file.bytes.toString(), 'Pond\n\nNoise\n\nGone\n');
  assert.deepEqual(
    Object.fromEntries(file.notes.map(note => [note.what, note.count])),
    { 'image (could not be converted)': 2, 'image (not available here)': 1 },
  );
});

test('without its pictures it is one .md, each picture its words and counted as left out', async t => {
  const store = made(t, stored => `![Plan *A*](${stored(PNG)})\n\n![](${stored(GIF)})`);
  const file = await ask(store, '&pictures=0');
  assert.equal(file.name, 'Field notes.md');
  assert.ok(file.mime.startsWith('text/markdown'), file.mime);
  assert.equal(file.bytes.toString(), 'Plan \\*A\\*\n\n\\[Image\\]\n');
  assert.deepEqual(file.notes, [{ code: 'kept_as_text', what: 'image (left out so the file could be made)', count: 2 }]);
});

test('a doc with no picture to send stays a .md', async t => {
  const plain = await ask(made(t, () => '# Words\n\nOnly these.'), '&pictures=1');
  assert.deepEqual([plain.name, plain.bytes.toString(), plain.notes], ['Field notes.md', '# Words\n\nOnly these.\n', []]);
  const drawing = await ask(made(t, stored => `![Plan](${stored(SVG)})`), '&pictures=1');
  assert.deepEqual([drawing.name, drawing.bytes.toString()], ['Field notes.md', 'Plan\n']);
  assert.deepEqual(drawing.notes, [{ code: 'kept_as_text', what: 'image (could not be converted)', count: 1 }]);
});

test('an export that does not say keeps the doc’s own addresses', async t => {
  let ref = '';
  const store = made(t, stored => `![North face](${(ref = stored(PNG))})`);
  const file = await ask(store, '');
  assert.deepEqual([file.name, file.bytes.toString(), file.notes], ['Field notes.md', `![North face](${ref})\n`, []]);
});

const tab = '01cf13d2-7791';
const chart = 'a25700b1-c49a-451a-a37a-62f9fd2f351a';
const drawn = { svg: '<svg viewBox="0 0 400 100" aria-label="North &amp; South"><text x="10" y="50" data-text-id="a">South</text></svg>' };

function charted(t: TestContext): DocStore {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-pictures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  DocStore.create(docDirOf(root), 'Map', store => {
    store.manifest.visuals = { [chart]: { id: chart, tab, pub: 1, code: JSON.stringify(drawn), visual: drawn } };
    return [{
      id: tab, name: 'Map',
      blocks: [
        { id: 'm.1', type: 'embed', attrs: { ref: `node/${chart}`, caption: 'Source <A>' } },
        { id: 'm.2', type: 'embed', attrs: { ref: `node/${chart}` } },
        { id: 'm.3', type: 'embed', attrs: { ref: 'node/gone' } },
      ],
    }];
  });
  return DocStore.open(docDirOf(root));
}

test('a chart goes along as a picture of it, with its caption under it', { skip: noChrome }, async t => {
  const { file, rest, text, read } = await opened(charted(t), true);
  assert.equal(rest.length, 1);
  assert.match(rest[0]!, /^images\/chart-[0-9a-f]{16}\.png$/);
  assert.equal(read(rest[0]!).toString('latin1', 1, 4), 'PNG');
  assert.equal(text, `![North & South](${rest[0]})\n\n_Source \\<A\\>_\n\n![North & South](${rest[0]})\n\n<!-- embed node/gone -->\n`);
  assert.deepEqual(file.notes, [{ code: 'kept_as_text', what: 'embed snapshot (not drawn here)', count: 1 }]);
});

test('a chart no browser may draw, or left out, keeps its name and caption', async t => {
  const store = charted(t);
  const words = '_North & South — Source \\<A\\>_\n\n_North & South_\n\n<!-- embed node/gone -->\n';
  const undrawn = await ask(store, '&pictures=1');
  assert.deepEqual([undrawn.name, undrawn.bytes.toString()], ['Map.md', words]);
  assert.deepEqual(undrawn.notes, [{ code: 'kept_as_text', what: 'embed snapshot (not drawn here)', count: 3 }]);
  const without = await ask(store, '&pictures=0');
  assert.deepEqual([without.name, without.bytes.toString()], ['Map.md', words]);
  assert.deepEqual(without.notes, [
    { code: 'kept_as_text', what: 'embed snapshot (left out so the file could be made)', count: 2 },
    { code: 'kept_as_text', what: 'embed snapshot (not drawn here)', count: 1 },
  ]);
});

test('a heading that lost its picture is still found by the links to it', async t => {
  const store = made(t, stored => `# Contents\n\n## Site ![Plan](${stored(SVG)})\n\nSee [there](#site).`);
  const { bytes } = await ask(store, '&pictures=1');
  assert.match(bytes.toString(), /^## Site Plan\n\nSee \[there\]\(#site-plan\)\.$/m);
});
