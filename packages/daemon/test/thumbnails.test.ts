/**
 * The pictures of artifacts' cards (`src/thumbnails.ts`): the first captured one that shows the artifact stays, an empty
 * one counts as none, and only the person (a picked one, another cover in the editor) changes it.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { ArtifactRecord } from '@openartifactsai/protocol';
import { files } from '../src/paths.ts';
import { Thumbnails } from '../src/thumbnails.ts';

/** A JPEG as far as its size goes: the frame header, then `bytes` in all, the last ones telling it apart. */
function jpeg(bytes: number, mark = 1, width = 720, height = 450): Buffer {
  const out = Buffer.alloc(bytes, mark);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255]).copy(out);
  return out;
}
const BLANK = 3_000;
const FULL = 30_000;

const T1 = '2026-06-01T00:00:00.000Z';
const T2 = '2026-06-02T00:00:00.000Z';
const T3 = '2026-06-03T00:00:00.000Z';

describe('thumbnails', () => {
  let home = '';
  let homeBefore: string | undefined;
  let now = T1;
  let bytes = 0;
  let declared: string | null = null;
  let thumbnails: Thumbnails;
  let n = 0;
  const make = (type = 'docs', more: Partial<ArtifactRecord> = {}): ArtifactRecord => {
    const id = `art_${++n}`;
    return { id, type, root: join(home, 'works', id), ...more } as ArtifactRecord;
  };
  const put = (record: ArtifactRecord, path: string, value: unknown) => {
    const file = join(record.root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  };
  const same = (a: Uint8Array | null, b: Buffer, message?: string) => assert.ok(a !== null && Buffer.from(a).equals(b), message);

  before(() => {
    homeBefore = process.env.OPEN_ARTIFACTS_HOME;
    home = mkdtempSync(join(tmpdir(), 'open-artifacts-thumbnails-'));
    process.env.OPEN_ARTIFACTS_HOME = home;
  });
  after(() => {
    if (homeBefore === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
    else process.env.OPEN_ARTIFACTS_HOME = homeBefore;
    rmSync(home, { recursive: true, force: true });
  });
  beforeEach(() => {
    now = T1;
    bytes = 5_000;
    declared = null;
    thumbnails = new Thumbnails({ contentAt: () => now, contentBytes: () => bytes, declared: () => declared });
  });

  it('keeps the first picture, whatever is captured after a change', () => {
    const record = make();
    assert.equal(thumbnails.version(record), null);
    assert.equal(thumbnails.wanted(record), false, 'having none says it already');
    assert.equal(thumbnails.save(record, jpeg(FULL, 1), { v: T1, drawn: true }), T1);
    now = T2;
    assert.equal(thumbnails.version(record), T1);
    assert.equal(thumbnails.wanted(record), false);
    assert.equal(thumbnails.save(record, jpeg(FULL, 2), { v: T2, drawn: true }), T1);
    same(thumbnails.read(record), jpeg(FULL, 1));
    assert.equal(existsSync(join(files.thumbnails(), `${record.id}.now.jpg`)), false, 'not shared: nothing else is kept');
  });

  it('does not take a picture that shows next to nothing, unless the host saw the artifact drawn', () => {
    const record = make();
    assert.equal(thumbnails.save(record, jpeg(BLANK), { v: T1 }), null);
    assert.equal(thumbnails.version(record), null);
    assert.equal(thumbnails.save(record, jpeg(BLANK), { v: T1, drawn: true }), T1);
    assert.equal(thumbnails.version(record), T1);
    // Nor does one replace what is there.
    assert.equal(thumbnails.save(record, jpeg(BLANK, 2), { v: T2 }), T1);
  });

  it('counts a blank picture an older version kept as none, and gives the next one another address', () => {
    const record = make();
    mkdirSync(files.thumbnails(), { recursive: true });
    writeFileSync(join(files.thumbnails(), `${record.id}.jpg`), jpeg(BLANK));
    writeFileSync(join(files.thumbnails(), `${record.id}.json`), JSON.stringify({ v: T1, at: T1, fitted: false }));
    assert.equal(thumbnails.version(record), null);
    assert.equal(thumbnails.sharePreview(record), null);
    const v = thumbnails.save(record, jpeg(FULL), { v: T1, drawn: true });
    assert.ok(v !== null && v !== T1, 'the blank one is cached for good under v=T1');
    assert.equal(thumbnails.version(record), v);
    same(thumbnails.sharePreview(record), jpeg(FULL), 'still known to be of the current content');
    // One it kept that shows something stays.
    const other = make();
    writeFileSync(join(files.thumbnails(), `${other.id}.jpg`), jpeg(FULL));
    writeFileSync(join(files.thumbnails(), `${other.id}.json`), JSON.stringify({ v: T1, at: T1, fitted: false }));
    now = T2;
    assert.equal(thumbnails.version(other), T1);
  });

  it('takes no picture of the editor round an artifact with nothing in it, whatever that shows', () => {
    const record = make();
    bytes = 480;
    assert.equal(thumbnails.save(record, jpeg(FULL, 1), { v: T1 }), null);
    // One an older version kept is found out, and stays none once there is something in it.
    mkdirSync(files.thumbnails(), { recursive: true });
    writeFileSync(join(files.thumbnails(), `${record.id}.jpg`), jpeg(FULL, 1));
    writeFileSync(join(files.thumbnails(), `${record.id}.json`), JSON.stringify({ v: T1, at: T1, fitted: false }));
    assert.equal(thumbnails.version(record), null);
    now = T2;
    bytes = 5_000;
    assert.equal(thumbnails.version(record), null);
    assert.equal(thumbnails.save(record, jpeg(FULL, 2), { v: T2 }), T2);
    assert.equal(thumbnails.version(record), T2);
    // A few words the host saw drawn are something.
    const small = make();
    bytes = 200;
    assert.equal(thumbnails.save(small, jpeg(FULL), { v: T2, drawn: true }), T2);
    assert.equal(thumbnails.version(small), T2);
  });

  it('is asked for again when another cover is chosen in the editor of a design or a film', () => {
    const design = make('design');
    put(design, 'project/canvas.json', { boards: {} });
    thumbnails.save(design, jpeg(FULL, 1), { v: T1, drawn: true });
    assert.equal(thumbnails.wanted(design), false);
    now = T2;
    put(design, 'project/canvas.json', { boards: {}, cover: 'project/b.dc.html' });
    assert.equal(thumbnails.wanted(design), true);
    assert.equal(thumbnails.save(design, jpeg(FULL, 2), { v: T2, drawn: true }), T2);
    same(thumbnails.read(design), jpeg(FULL, 2));
    assert.equal(thumbnails.wanted(design), false);
    now = T3;
    assert.equal(thumbnails.wanted(design), false, 'another change with the same cover');

    const film = make('motion');
    thumbnails.save(film, jpeg(FULL, 1), { v: T3, drawn: true });
    now = '2026-06-04T00:00:00.000Z';
    put(film, 'db/film/cover.json', { v: 1, at: 2 });
    assert.equal(thumbnails.wanted(film), true);
    // One taken before the choice shows the old frame: it does not settle the choice.
    thumbnails.save(film, jpeg(FULL, 3), { v: T3, drawn: true });
    assert.equal(thumbnails.wanted(film), true);
    thumbnails.save(film, jpeg(FULL, 4), { v: now, drawn: true });
    assert.equal(thumbnails.wanted(film), false);
    same(thumbnails.read(film), jpeg(FULL, 4));
  });

  it('keeps a picture of what a web share holds now beside the thumbnail', () => {
    const record = make('docs', { share: {} as ArtifactRecord['share'] });
    thumbnails.save(record, jpeg(FULL, 1), { v: T1, drawn: true });
    same(thumbnails.sharePreview(record), jpeg(FULL, 1));
    assert.equal(thumbnails.wanted(record), false);
    now = T2;
    assert.equal(thumbnails.sharePreview(record), null, 'never a picture of older content');
    assert.equal(thumbnails.wanted(record), true);
    assert.equal(thumbnails.save(record, jpeg(FULL, 2), { v: T2, drawn: true }), T1);
    assert.equal(thumbnails.wanted(record), false);
    same(thumbnails.sharePreview(record), jpeg(FULL, 2));
    same(thumbnails.read(record), jpeg(FULL, 1), 'the card keeps its own');
    thumbnails.pick(record.id, jpeg(FULL, 5));
    now = T3;
    assert.equal(thumbnails.wanted(record), false, 'the chosen one stands for all of them');
    same(thumbnails.sharePreview(record), jpeg(FULL, 5));
  });

  it('leaves a page that names its own picture alone', () => {
    const record = make('page', { share: {} as ArtifactRecord['share'] });
    declared = join(home, 'cover.png');
    writeFileSync(declared, 'png');
    now = T2;
    assert.equal(thumbnails.version(record), T2);
    assert.equal(thumbnails.wanted(record), false);
    assert.equal(Buffer.from(thumbnails.sharePreview(record)!).toString(), 'png');
  });

  it('gives a copy the picture that stands, not a blank one', () => {
    const from = make();
    const to = make();
    thumbnails.save(from, jpeg(BLANK), { v: T1 });
    thumbnails.copy(from, to);
    assert.equal(thumbnails.version(to), null);
    thumbnails.save(from, jpeg(FULL), { v: T1, drawn: true });
    thumbnails.copy(from, to);
    assert.equal(thumbnails.version(to), T1);
    assert.ok(readFileSync(join(files.thumbnails(), `${to.id}.jpg`)).equals(jpeg(FULL)));
  });
});
