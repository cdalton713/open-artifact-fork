import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImageNode, VideoSpec } from '@openartifactsai/slides-core';
import { ZipArchive } from '../src/import/zip-read.ts';
import { AssetCache } from '../src/services/export/assets.ts';
import { sizeLimit, type FileSaver } from '../src/services/export/files.ts';
import type { ExportJob } from '../src/services/export/job.ts';
import { ExportNotes } from '../src/services/export/notes.ts';
import type { PictureElement, PptxDeck } from '../src/services/export/ooxml.ts';
import { clipRoom, clipsThatFit, playsInOffice, sameShape, wholeClip, writeWithClips, type ClipCover, type ClipFiles, type PictureSize } from '../src/services/export/pptx-clips.ts';

const MB = 1024 * 1024;
const WIDE: PictureSize = { w: 1920, h: 1080 };
const upload = (digit: string): string => `/_blob/${digit.repeat(32)}`;

const frame = (video: VideoSpec): ImageNode => ({ kind: 'image', style: {}, src: upload('f'), video });

function mp4(size: number, brand = 'isom'): Blob {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 24]);
  bytes.set(new TextEncoder().encode(`ftyp${brand}`), 4);
  return new Blob([bytes], { type: 'video/mp4' });
}

function cover(src: string, slide = 1, size = WIDE): ClipCover {
  const picture: PictureElement = { type: 'picture', name: `Video ${slide}`, box: { x: 0, y: 0, w: 960, h: 540 }, media: 'poster' };
  return { picture, node: frame({ src, sound: true }), src, size, slide };
}

function filesOf(clips: Record<string, Blob>, size: PictureSize | null = WIDE): ClipFiles & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async read(src) {
      asked.push(src);
      return clips[src] ?? null;
    },
    measure: async () => size,
  };
}

const carried = async (covers: ClipCover[], room: number, files: ClipFiles, signal = new AbortController().signal): Promise<number[]> =>
  [...(await clipsThatFit(covers, room, files, signal)).keys()].map((one) => one.slide);

describe('a clip that may go into a PowerPoint file', () => {
  it('plays with sound and from end to end', () => {
    const src = upload('a');
    assert.equal(wholeClip(frame({ src, sound: true })), src);
    assert.equal(wholeClip(frame({ src, sound: true, loop: false, startOnClick: true })), src);
    assert.equal(wholeClip(frame({ src })), undefined);
    assert.equal(wholeClip(frame({ src, sound: true, trim: { from: 2 } })), undefined);
    assert.equal(wholeClip(frame({ src, sound: true, after: 2 })), undefined);
    assert.equal(wholeClip(frame({ src: 'project/sound/intro.mp3', sound: true })), undefined);
    assert.equal(wholeClip(frame({ sound: true })), undefined);
    assert.equal(wholeClip({ kind: 'image', style: {}, src: upload('f') }), undefined);
  });

  it('is an MP4 by its first bytes, whatever its type says', async () => {
    const head = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());
    for (const brand of ['isom', 'iso2', 'iso6', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP']) assert.ok(playsInOffice(await head(mp4(32, brand))), brand);
    for (const brand of ['qt  ', 'iso1', 'mp43', 'M4A ', 'heic', 'dash']) assert.ok(!playsInOffice(await head(mp4(32, brand))), brand);
    assert.ok(!playsInOffice(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])));
    assert.ok(!playsInOffice(new Uint8Array(4)));
  });

  it('has the shape of its cover', () => {
    assert.ok(sameShape(WIDE, { w: 1280, h: 720 }));
    assert.ok(sameShape({ w: 1000, h: 563 }, WIDE));
    assert.ok(!sameShape({ w: 1024, h: 768 }, WIDE));
    assert.ok(!sameShape({ w: 1965, h: 1080 }, WIDE));
    assert.ok(!sameShape({ w: 0, h: 0 }, WIDE));
  });
});

describe('the room for clips', () => {
  it('is what the download leaves, at most 128 MB', () => {
    assert.equal(clipRoom(3 * MB, 16 * MB), 13 * MB - 65_536);
    assert.equal(clipRoom(3 * MB, 200 * MB), 128 * MB);
    assert.ok(clipRoom(16 * MB, 16 * MB) < 0);
  });

  it('never moves a file from the host to the browser', () => {
    const saver: FileSaver = {};
    assert.equal(sizeLimit(2 * MB, saver), 16 * MB);
    assert.equal(sizeLimit(17 * MB, saver), 200 * MB);
    assert.equal(sizeLimit(2 * MB, { ...saver, browser: true }), 200 * MB);
    assert.equal(sizeLimit(2 * MB, null), 200 * MB);
  });

  it('goes to the clips in slide order, passing over one that is too large', async () => {
    const covers = [cover(upload('a'), 1), cover(upload('b'), 2), cover(upload('c'), 3)];
    const files = filesOf({ [upload('a')]: mp4(600), [upload('b')]: mp4(500), [upload('c')]: mp4(300) });
    assert.deepEqual(await carried(covers, 1000, files), [1, 3]);
    assert.deepEqual(await carried(covers, 0, files), []);
  });

  it('counts a clip shown twice once', async () => {
    const covers = [cover(upload('a'), 1), cover(upload('a'), 2), cover(upload('b'), 3)];
    const files = filesOf({ [upload('a')]: mp4(600), [upload('b')]: mp4(400) });
    assert.deepEqual(await carried(covers, 1000, files), [1, 2, 3]);
    assert.deepEqual(files.asked, [upload('a'), upload('b')]);
  });
});

describe('reading clips', () => {
  it('leaves out what cannot be read, is no MP4 or looks different from its cover', async () => {
    const covers = [cover(upload('a'), 1), cover(upload('b'), 2), cover(upload('c'), 3), cover(upload('c'), 4, { w: 1080, h: 1080 })];
    const files = filesOf({ [upload('b')]: mp4(100, 'qt  '), [upload('c')]: mp4(100) });
    assert.deepEqual(await carried(covers, 1000, files), [3]);
    const failing: ClipFiles = { ...files, read: async (src, most, signal) => (src === upload('a') ? Promise.reject(new Error('offline')) : files.read(src, most, signal)) };
    assert.deepEqual(await carried(covers, 1000, failing), [3]);
  });

  it('keeps what was read when time is up', async () => {
    const late = new AbortController();
    const files = filesOf({ [upload('a')]: mp4(100), [upload('b')]: mp4(100) });
    const slow: ClipFiles = {
      ...files,
      async read(src, most, signal) {
        if (src === upload('b')) {
          late.abort();
          throw new DOMException('late', 'TimeoutError');
        }
        return files.read(src, most, signal);
      },
    };
    assert.deepEqual(await carried([cover(upload('a'), 1), cover(upload('b'), 2), cover(upload('c'), 3)], 1000, slow, late.signal), [1]);
    assert.deepEqual(files.asked, [upload('a')]);
  });
});

describe('a PowerPoint file with clips', () => {
  const POSTER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));

  function job(notes: ExportNotes, signal?: AbortSignal): ExportJob {
    const assets = new AssetCache();
    return {
      title: 'Clips',
      slides: [],
      capture: { resolveSrc: (src) => src, assets, faces: {}, fontCss: '' },
      notes,
      begin: () => {},
      progress: () => {
        if (signal?.aborted) throw new Error('Export cancelled');
      },
      signal,
      sizeLimit: () => 16 * MB,
    };
  }
  const deckOf = (covers: ClipCover[]): PptxDeck => ({ title: 'Clips', slides: covers.map(({ picture }) => ({ elements: [picture] })), media: [{ key: 'poster', data: POSTER, type: 'png' }] });

  it('holds each clip once and notes only those that stay pictures', async () => {
    const covers = [cover(upload('a'), 1), cover(upload('a'), 2), cover(upload('b'), 3)];
    const notes = new ExportNotes();
    const zip = new ZipArchive(await writeWithClips(deckOf(covers), covers, job(notes), filesOf({ [upload('a')]: mp4(5000) })));
    assert.equal(zip.list('ppt/media/').filter((name) => name.endsWith('.mp4')).length, 1);
    for (const slide of [1, 2]) {
      const rels = await zip.readText(`ppt/slides/_rels/slide${slide}.xml.rels`);
      assert.match(rels ?? '', /relationships\/video" Target="\.\.\/media\/[^"]+\.mp4"/);
      assert.match((await zip.readText(`ppt/slides/slide${slide}.xml`)) ?? '', /<a:videoFile r:link=/);
    }
    assert.doesNotMatch((await zip.readText('ppt/slides/slide3.xml')) ?? '', /<a:videoFile|<p:timing/);
    const left = new ExportNotes();
    left.add('video', 3);
    assert.deepEqual(notes.list(), left.list());
  });

  it('is written without clips when they fail to be read', async () => {
    const covers = [cover(upload('a'), 1), cover(upload('b'), 2)];
    const notes = new ExportNotes();
    const failing: ClipFiles = { ...filesOf({ [upload('a')]: mp4(100), [upload('b')]: mp4(100) }), measure: () => Promise.reject(new Error('no memory')) };
    const zip = new ZipArchive(await writeWithClips(deckOf(covers), covers, job(notes), failing));
    assert.deepEqual(zip.list('ppt/media/').filter((name) => name.endsWith('.mp4')), []);
    const left = new ExportNotes();
    left.add('video', 1);
    left.add('video', 2);
    assert.deepEqual(notes.list(), left.list());
  });

  it('is written without clips when none fits, and not at all once cancelled', async () => {
    const covers = [cover(upload('a'), 1)];
    const notes = new ExportNotes();
    const zip = new ZipArchive(await writeWithClips(deckOf(covers), covers, job(notes), filesOf({ [upload('a')]: mp4(17 * MB) })));
    assert.deepEqual(zip.list('ppt/media/').filter((name) => name.endsWith('.mp4')), []);
    assert.ok(notes.has('video'));
    const stop = new AbortController();
    const files = filesOf({ [upload('a')]: mp4(100) });
    const stopping: ClipFiles = { ...files, read: async (src, most, signal) => (stop.abort(), files.read(src, most, signal)) };
    const again = [cover(upload('a'), 1)];
    await assert.rejects(writeWithClips(deckOf(again), again, job(new ExportNotes(), stop.signal), stopping), /cancelled/);
  });
});
