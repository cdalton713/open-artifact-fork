/** The docs `export` action's `article` format: a folder with the article and its pictures, with and without Chrome. */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { test, type TestContext } from 'node:test';
import { imageInfo } from '@openartifactsai/docs-core';
import type { SendArticle, SendDocFacts } from '@openartifactsai/protocol';
import { DOC_ACTIONS, runDocAction } from '../src/docs/actions.ts';
import { putDocBlob } from '../src/docs/blobs.ts';
import { birth, runCall } from '../src/docs/calls.ts';
import { findChrome } from '../src/docs/chrome.ts';
import { docDirOf, DocStore } from '../src/docs/store.ts';

const owner = { id: 'owner', name: 'Owner' };
const noChrome = findChrome() ? false : 'no Chrome on this computer';

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** A PNG of noise, which packs badly: a picture that is too large for a service. */
function noisePng(width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let seed = 7;
  for (let at = 0; at < raw.length; at++) raw[at] = at % (width * 3 + 1) ? (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16 : 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE((body.reduce((sum, byte) => CRC[(sum ^ byte) & 255]! ^ (sum >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect width="300" height="120" fill="#e8f0ff"/></svg>';
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

/** A doc with an upload, a crop of it, an SVG upload, a GIF and a chart. */
async function example(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-article-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const made = birth(docDirOf(root), { name: 'Report', doc: { markdown: '# Report\n\nThe [first](https://example.com) words.\n' } }, owner);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const [photo, svg, gif] = [noisePng(300, 200), Buffer.from(SVG), GIF].map(bytes => putDocBlob(root, bytes));
  const chart = await runDocAction('create', { call: { object: 'node', engine: 'widget', payload: { parent: { object: 'file', id: DocStore.open(docDirOf(root)).tabIds()[0] }, visual: { svg: '<svg viewBox="0 0 400 160" aria-label="Sales"><rect x="0" y="0" width="60" height="100" fill="#4a7"/></svg>' } } } }, { root, owner });
  assert.equal(chart.status, 200, JSON.stringify(chart.body));
  const media = (attrs: Record<string, unknown>) => ({ type: 'paragraph', content: [{ type: 'media', attrs }] });
  const content = [
    media({ blob: photo, dims: { w: 300, h: 200 }, alt: 'Photo' }),
    media({ blob: photo, dims: { w: 300, h: 200 }, alt: 'Part', crop: { x: 0.5, y: 0, w: 0.5, h: 0.5 } }),
    media({ blob: svg, dims: { w: 300, h: 120 }, alt: 'Drawn' }),
    media({ blob: gif, dims: { w: 1, h: 1 }, alt: 'Moving' }),
    { type: 'embed', attrs: { ref: `node/${String(chart.body.minted)}`, caption: 'Sales by month' } },
  ];
  const wrote = runCall(DocStore.open(docDirOf(root)), { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } } }] } }, owner);
  assert.equal(wrote.status, 200, JSON.stringify(wrote.body));
  return { root, photo: photo!, out: join(root, 'out') };
}

async function article(root: string, out: string, args: Record<string, unknown>, context: { hosted?: boolean } = {}): Promise<SendArticle> {
  const answer = await runDocAction('export', { format: 'article', out, ...args }, { root, owner, ...context });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.out, out);
  assert.ok(!('html' in answer.body), 'the article is in the folder, not in the answer');
  return JSON.parse(readFileSync(join(out, 'article.json'), 'utf8')) as SendArticle;
}

test('the action offers the format, which is how a target knows a doc can be sent to it', () => {
  const action = DOC_ACTIONS.find(each => each.name === 'export')!;
  assert.ok((action.schema.properties.format.enum as readonly string[]).includes('article'));
});

test('a relative out is refused before anything is written: it would be read against the type’s own folder', async () => {
  for (const args of [{ out: 'chapter.md' }, { format: 'pdf', out: './out/doc.pdf' }, { format: 'article', out: 'article' }]) {
    const answer = await runDocAction('export', args, { root: join(tmpdir(), 'no-such-doc'), owner });
    assert.equal(answer.status, 400, JSON.stringify(args));
    assert.match(JSON.stringify(answer.body), /bad_request/);
    assert.match(JSON.stringify(answer.body), /out is an absolute path/);
  }
});

test('every picture a service can’t take is made into one it can', { skip: noChrome }, async t => {
  const { root, out } = await example(t);
  const made = await article(root, out, { links: 'notes', pictures: { types: ['image/png', 'image/jpeg'], maxBytes: 1_000_000, maxWidth: 2160 } });
  assert.equal(made.v, 1);
  assert.equal(made.title, 'Report');
  assert.equal(made.digest, 'The first words.');
  assert.deepEqual(made.notes, []);
  assert.deepEqual(made.pictures.map(({ name, file, mime, w, h }) => [name, file, mime, w, h]), [
    ['p1', 'pictures/p1.png', 'image/png', 300, 200],
    ['p2', 'pictures/p2.png', 'image/png', 150, 100],
    ['p3', 'pictures/p3.png', 'image/png', 900, 360],
    ['p4', 'pictures/p4.png', 'image/png', 1, 1],
    ['p5', 'pictures/p5.png', 'image/png', 2160, 864],
  ]);
  for (const picture of made.pictures) {
    const bytes = readFileSync(join(out, picture.file));
    assert.equal(bytes.length, picture.bytes);
    const info = imageInfo(bytes)!;
    assert.deepEqual([info.mime, info.width, info.height], [picture.mime, picture.w, picture.h]);
  }
  assert.equal(readFileSync(join(out, 'article.html'), 'utf8'), made.html);
  assert.doesNotMatch(made.html, /<h1/);
  assert.match(made.html, /first<sup[^>]*>\[1\]<\/sup>/);
});

test('a picture over the size limit becomes a smaller JPEG', { skip: noChrome }, async t => {
  const { root, out } = await example(t);
  const maxBytes = 20_000;
  const made = await article(root, out, { pictures: { types: ['image/png', 'image/jpeg'], maxBytes, maxWidth: 200 } });
  assert.equal(made.pictures.length, 5);
  assert.ok(made.pictures.every(picture => picture.bytes <= maxBytes && picture.w <= 200), JSON.stringify(made.pictures));
  assert.equal(made.pictures[0]!.mime, 'image/jpeg');
  assert.equal(made.pictures[0]!.w, 200, 'a JPEG that fits keeps every pixel');
  assert.match(made.pictures[0]!.file, /\.jpg$/);
});

test('without Chrome, what already fits goes along and the rest is left out and counted', async t => {
  const { root, out, photo } = await example(t);
  const before = process.env.OPEN_ARTIFACTS_CHROME;
  process.env.OPEN_ARTIFACTS_CHROME = join(root, 'no-browser');
  t.after(() => {
    if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
    else process.env.OPEN_ARTIFACTS_CHROME = before;
  });
  const args = { pictures: { types: ['image/png', 'image/jpeg'] } };
  const made = await article(root, out, args);
  assert.deepEqual(made.pictures.map(picture => [picture.name, picture.key]), [['p1', photo.slice('blob/'.length)]]);
  assert.deepEqual(readdirSync(join(out, 'pictures')), ['p1.png']);
  assert.deepEqual(made.notes, [{ code: 'dropped', what: 'image', count: 3 }, { code: 'dropped', what: 'chart', count: 1 }]);
  assert.equal([...made.html.matchAll(/<img /g)].length, 1);
  assert.match(made.html, /Sales by month/);
});

test('a site starts no Chrome of its own', async t => {
  const { root, out } = await example(t);
  const made = await article(root, out, { pictures: { types: ['image/png', 'image/gif'] } }, { hosted: true });
  assert.deepEqual(made.pictures.map(picture => picture.mime), ['image/png', 'image/gif']);
});

test('only the pictures that have to be made, by key, each made once', { skip: noChrome }, async t => {
  const { root } = await example(t);
  const made = join(root, 'kept');
  const ask = async () => {
    const answer = await runDocAction('export', { format: 'article', pictures: { types: ['image/png'], made } }, { root, owner });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.pictures as SendArticle['pictures'];
  };
  const first = await ask();
  // The crop, the SVG upload and the chart; the photo and the GIF have addresses of their own.
  assert.deepEqual(first.map(({ alt, mime, w, h }) => [alt, mime, w, h]), [['Part', 'image/png', 150, 100], ['Drawn', 'image/png', 900, 360], ['Sales', 'image/png', 2160, 864]]);
  assert.deepEqual(readdirSync(made).sort(), first.map(({ key }) => `${key}.png`).sort());
  assert.equal(existsSync(join(root, 'exports')), false, 'no article is written');

  // With no Chrome from here on, what is kept is still answered, and nothing else.
  const before = process.env.OPEN_ARTIFACTS_CHROME;
  process.env.OPEN_ARTIFACTS_CHROME = join(root, 'no-browser');
  t.after(() => {
    if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
    else process.env.OPEN_ARTIFACTS_CHROME = before;
  });
  assert.deepEqual(await ask(), first);
  rmSync(join(made, `${first[0]!.key}.png`));
  assert.deepEqual(await ask(), first.slice(1));
  assert.equal((await runDocAction('export', { format: 'article', pictures: { made: 'kept' } }, { root, owner })).status, 400);
});

test('facts say what a send form shows, and write nothing', async t => {
  const { root, photo } = await example(t);
  const ask = async (args: Record<string, unknown>) => {
    const answer = await runDocAction('export', { facts: true, ...args }, { root, owner });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.facts as SendDocFacts;
  };
  const facts = await ask({});
  assert.equal(facts.title, 'Report');
  assert.equal(facts.digest, 'The first words.');
  assert.deepEqual([facts.tabs, facts.only], [[], DocStore.open(docDirOf(root)).tabIds()[0]]);
  // An SVG can't be a cover.
  assert.deepEqual(facts.pictures.map(({ ref, alt, w, h }) => [ref === photo, alt, w, h]), [[true, 'Photo', 300, 200], [false, 'Moving', 1, 1]]);
  assert.equal(existsSync(join(root, 'exports')), false);

  const added = runCall(DocStore.open(docDirOf(root)), { tool: 'batch', batch: [{ verb: 'create', object: 'file', payload: { birthName: 'Costs' } }] }, owner);
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const filled = runCall(DocStore.open(docDirOf(root)), { tool: 'update', ref: { object: 'node', id: 'Costs' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown: '## What it costs\n\nTwo.' } }] } }, owner);
  assert.equal(filled.status, 200, JSON.stringify(filled.body));
  const several = await ask({ tab: 'Costs' });
  assert.deepEqual(several.tabs.map(tab => tab.name), [DocStore.open(docDirOf(root)).tab(several.tabs[0]!.id).name, 'Costs']);
  // One tab of several is called what it opens with.
  assert.deepEqual([several.title, several.digest, several.pictures], ['What it costs', 'Two.', []]);
  const made = await article(root, join(root, 'costs'), { tab: 'Costs', title: 'Prices' });
  assert.equal(made.title, 'Prices');
  assert.doesNotMatch(made.html, /What it costs/);
});

const CLIP = readFileSync(new URL('../../../e2e/fixtures/docs/clip.mp4', import.meta.url));
/** What a WebM opens with is all that is read of it. */
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 7)]);

/** The example with an MP4 twice, a WebM, a file that only says it is a video, and one that is not there. */
async function withVideos(t: TestContext) {
  const made = await example(t);
  const [mp4, webm, text] = [CLIP, WEBM, Buffer.from('not a video at all')].map(bytes => putDocBlob(made.root, bytes));
  const video = (blob: string | undefined, name: string) => ({ type: 'paragraph', content: [{ type: 'media', attrs: { blob, mime: 'video/mp4', name } }] });
  const content = [video(mp4, 'One <b> ](x) *y*.mp4'), video(webm, 'two.webm'), video(mp4, 'again.mp4'), video(text, 'three.mp4'), video(`blob/${'0'.repeat(32)}`, 'gone.mp4')];
  const wrote = runCall(DocStore.open(docDirOf(made.root)), { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } } }] } }, owner);
  assert.equal(wrote.status, 200, JSON.stringify(wrote.body));
  return { ...made, mp4: mp4!, webm: webm! };
}

const PLAIN = { look: 'plain', markdown: true, pictures: { types: ['image/png', 'image/gif'] } };
const namesIn = (text: string) => [...new Set(text.match(/oa-(?:picture|video):\w+/g))].sort();

test('a site gets tags alone, the same as Markdown, and the videos it takes as files', async t => {
  const { root, out, mp4, webm } = await withVideos(t);
  const made = await article(root, out, { ...PLAIN, videos: { types: ['video/mp4', 'video/webm'] } }, { hosted: true });
  assert.match(made.html, /^<p>The <a href="https:\/\/example\.com\/">first<\/a> words\.<\/p><figure><img src="oa-picture:p1" alt="Photo" width="300" height="200"><\/figure>/);
  assert.doesNotMatch(made.html, / style=|blob\//);
  assert.match(made.markdown!, /^The \[first\]\(https:\/\/example\.com\/\) words\.\n\n!\[Photo\]\(oa-picture:p1\)\n/);
  assert.doesNotMatch(made.markdown!, /(?<!\\)<|blob\//);
  assert.deepEqual(namesIn(made.markdown!), namesIn(made.html));
  assert.deepEqual(made.videos, [
    { name: 'v1', key: mp4.slice('blob/'.length), file: 'videos/v1.mp4', mime: 'video/mp4', bytes: CLIP.length, title: 'One <b> ](x) *y*.mp4' },
    { name: 'v2', key: webm.slice('blob/'.length), file: 'videos/v2.webm', mime: 'video/webm', bytes: WEBM.length, title: 'two.webm' },
  ]);
  assert.deepEqual(readdirSync(join(out, 'videos')).sort(), ['v1.mp4', 'v2.webm']);
  assert.deepEqual(readFileSync(join(out, 'videos/v1.mp4')), CLIP);
  assert.deepEqual(readFileSync(join(out, 'videos/v2.webm')), WEBM);
  assert.ok(made.html.includes('<figure><video src="oa-video:v1" controls preload="metadata"><a href="oa-video:v1">▶ One &lt;b&gt; ](x) *y*.mp4</a></video></figure>'), made.html);
  assert.ok(made.markdown!.includes('[▶ One \\<b> \\](x) \\*y\\*.mp4](oa-video:v1)'), made.markdown);
  // What is no video, or is not there, is its name.
  assert.match(made.html, /<p>▶ three\.mp4<\/p><p>▶ gone\.mp4<\/p>$/);
  assert.deepEqual(made.notes.find(note => note.what === 'video'), { code: 'kept_as_text', what: 'video', count: 2 });
  assert.equal(readFileSync(join(out, 'article.html'), 'utf8'), made.html);
});

test('a video of another type or over the limit stays behind, and is counted', async t => {
  const { root, out } = await withVideos(t);
  let asked = 0;
  const ask = async (videos: unknown) => {
    const made = await article(root, join(out, String(++asked)), { ...PLAIN, videos }, { hosted: true });
    return [made.videos!.map(({ file }) => file), made.notes.find(note => note.what === 'video')?.count];
  };
  assert.deepEqual(await ask({ types: ['video/webm'] }), [['videos/v1.webm'], 4]);
  assert.deepEqual(await ask({ types: ['video/mp4', 'video/webm'], maxBytes: WEBM.length }), [['videos/v1.webm'], 4]);
  assert.deepEqual(await ask({ types: ['video/mp4'], maxBytes: CLIP.length }), [['videos/v1.mp4'], 3]);
  assert.deepEqual(await ask({ types: [] }), [[], 5]);
});

test('an article nobody asked otherwise has the fields it had', async t => {
  const { root, out } = await withVideos(t);
  const made = await article(root, out, { pictures: { types: ['image/png', 'image/gif'] } }, { hosted: true });
  assert.deepEqual(Object.keys(made), ['v', 'title', 'digest', 'language', 'html', 'characters', 'pictures', 'notes']);
  assert.match(made.html, /^<section style="/);
  assert.equal(existsSync(join(out, 'videos')), false);
  assert.deepEqual(made.notes.find(note => note.what === 'video'), { code: 'kept_as_text', what: 'video', count: 5 });
  const styled = await article(root, join(root, 'styled'), { look: 'styled', markdown: false, pictures: { types: ['image/png', 'image/gif'] } }, { hosted: true });
  assert.deepEqual(styled, made);
});

test('what is asked wrong is refused before anything is written', async t => {
  const { root, out } = await example(t);
  for (const args of [{ links: 'all' }, { pictures: { types: [] } }, { pictures: { types: ['image/svg+xml', 'image/png'] } }, { pictures: { types: ['image/webp'] } }, { pictures: { types: ['image/png'], maxBytes: 0 } }, { look: 'fancy' }, { look: null }, { markdown: 'yes' }, { videos: ['video/mp4'] }, { videos: null }, { videos: {} }, { videos: { types: ['video/quicktime'] } }, { videos: { types: ['video/mp4'], maxBytes: -1 } }]) {
    const answer = await runDocAction('export', { format: 'article', out, ...args }, { root, owner });
    assert.equal(answer.status, 400, JSON.stringify(args));
    assert.equal(answer.body.code, 'bad_request');
  }
  const missing = await runDocAction('export', { format: 'article', out, tab: 'Nowhere' }, { root, owner });
  assert.deepEqual([missing.status, missing.body.code], [404, 'no_node']);
  assert.equal(existsSync(out), false);
});

test(
  'on macOS, when Chrome is installed yet aborts on launch (SIGABRT), sips still rasterizes charts and pictures',
  { skip: process.platform === 'darwin' && existsSync('/usr/bin/sips') ? false : 'macOS sips only' },
  async t => {
    const { root, out } = await example(t);
    const crashingChrome = join(root, 'aborting-chrome');
    writeFileSync(crashingChrome, '#!/bin/sh\nkill -ABRT $$\n');
    chmodSync(crashingChrome, 0o755);
    const before = process.env.OPEN_ARTIFACTS_CHROME;
    process.env.OPEN_ARTIFACTS_CHROME = crashingChrome;
    t.after(() => {
      if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
      else process.env.OPEN_ARTIFACTS_CHROME = before;
    });
    const made = await article(root, out, { pictures: { types: ['image/png', 'image/jpeg'], maxBytes: 1_000_000, maxWidth: 2160 } });
    assert.deepEqual(made.notes, []);
    assert.deepEqual(
      made.pictures.map(({ name, file, mime, w, h }) => [name, file, mime, w, h]),
      [
        ['p1', 'pictures/p1.png', 'image/png', 300, 200],
        ['p2', 'pictures/p2.png', 'image/png', 150, 100],
        ['p3', 'pictures/p3.png', 'image/png', 900, 360],
        ['p4', 'pictures/p4.png', 'image/png', 1, 1],
        ['p5', 'pictures/p5.png', 'image/png', 2160, 864],
      ],
    );
  },
);
