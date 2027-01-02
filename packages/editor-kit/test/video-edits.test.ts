import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileParts, framePlace, movieParts, partsLength, playedCut, playedSpans, type PlayedPart } from '../src/video-codecs/edit-list.ts';

const u32 = (value: number): number[] => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255);
const box = (type: string, ...body: number[][]): number[] => [...u32(8 + body.flat().length), ...Buffer.from(type), ...body.flat()];
const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);

/** Edits as [length, media start] in milliseconds, and a rate that is 1 unless given. */
type EditRow = [length: number, media: number, rate?: number];

const editList = (edits: EditRow[], count = edits.length): number[] =>
  box('elst', u32(0), u32(count), ...edits.map(([length, media, rate = 1]) => [...u32(length), ...u32(media), ...u32(rate * 0x10000)]));

const track = (id: number, edits: EditRow[], options: { count?: number; scale?: number } = {}): number[] =>
  box(
    'trak',
    box('tkhd', zeros(12), u32(id), zeros(68)),
    box('edts', editList(edits, options.count)),
    box('mdia', box('mdhd', zeros(12), u32(options.scale ?? 1000), u32(6000), zeros(4))),
  );

const movie = (...tracks: number[][]): number[] => box('mvhd', zeros(12), u32(1000), u32(6000), zeros(80)).concat(...tracks);
const read = (...tracks: number[][]) => movieParts(new DataView(Uint8Array.from(movie(...tracks)).buffer));

const TWO: PlayedPart[] = [
  { at: 0, from: 0, length: 1 },
  { at: 1, from: 2, length: 0.5 },
];

describe('the edits of a video', () => {
  it('are read as the parts that are played, counted from the first', () => {
    const parts = read(track(1, [[1000, 3000], [500, 5000]])).get(1);
    assert.deepEqual(parts, TWO);
    assert.equal(partsLength(parts!), 1.5);
  });

  it('are left alone when one is left after the empty ones', () => {
    assert.equal(read(track(1, [[1000, 3000]])).size, 0);
    assert.equal(read(track(1, [[0, 0], [1000, 3000]])).size, 0);
    assert.deepEqual(read(track(1, [[1000, 3000], [0, 4500], [500, 5000]])).get(1), TWO);
  });

  it('cannot be played part by part when one waits, goes back or has another speed', () => {
    const read1 = (...edits: EditRow[]) => read(track(1, edits)).get(1);
    assert.equal(read1([500, -1], [1000, 3000]), null);
    assert.equal(read1([1000, 3000], [500, 3500]), null);
    assert.equal(read1([1000, 3000], [500, 5000, 2]), null);
    assert.notEqual(read1([1000, 3000], [500, 3999]), null);
    assert.equal(read1([1000, 3000], [500, 3998]), null);
  });

  it('cannot be read past a thousand, outside their box or without a time scale', () => {
    const rows = (count: number): EditRow[] => Array.from({ length: count }, (_, index) => [1, index]);
    assert.equal(read(track(1, rows(1000))).get(1)?.length, 1000);
    assert.equal(read(track(1, rows(1001))).get(1), null);
    assert.equal(read(track(1, [[1000, 3000], [500, 5000]], { count: 3 })).get(1), null);
    assert.equal(read(track(1, [[1000, 3000], [500, 5000]], { scale: 0 })).get(1), null);
  });

  it('are found in a file, whatever comes before its index', async () => {
    const bytes = Uint8Array.from([...box('ftyp', zeros(8)), ...box('mdat', zeros(40)), ...box('moov', movie(track(7, [[1000, 3000], [500, 5000]])))]);
    assert.deepEqual((await fileParts(new Blob([bytes]))).get(7), TWO);
    assert.equal((await fileParts(new Blob(['not a video']))).size, 0);
  });
});

describe('the cut a video is written with', () => {
  const cut = (sound: PlayedPart[] | null | undefined, soundLength = 0) =>
    playedCut(new Map<number, PlayedPart[] | null>([[1, TWO], ...(sound === undefined ? [] : [[2, sound] as const])]), 1, 2, soundLength);

  it('lasts as long as the longer of picture and sound', () => {
    assert.deepEqual(cut(TWO), { picture: TWO, sound: TWO, length: 1.5, end: 2.5 });
    assert.equal(cut(undefined, 1.75)?.length, 1.75);
    assert.equal(cut(undefined, 0)?.length, 1.5);
  });

  it('is given up when the sound cannot be read or outlasts the picture by more than a quarter second', () => {
    assert.equal(cut(null), null);
    assert.equal(cut(undefined, 1.76), null);
    assert.equal(playedCut(new Map([[1, null]]), 1, null, 0), null);
    assert.equal(playedCut(new Map(), 1, null, 0), null);
  });
});

describe('what is played of a frame or a piece of sound', () => {
  it('is what falls inside the parts, at their time', () => {
    assert.deepEqual(playedSpans(TWO, 0.75, 2.25), [
      { start: 0.75, end: 1, at: 0.75 },
      { start: 2, end: 2.25, at: 1 },
    ]);
    assert.deepEqual(playedSpans(TWO, 1, 2), []);
  });

  it('puts a frame on the frame grid once, or nowhere', () => {
    assert.deepEqual(framePlace(TWO, 1.75, 2.25), { at: 1, length: 0.25 });
    assert.deepEqual(framePlace(TWO, 0.75, 2.25), { at: 0.75, length: 0.5 });
    assert.equal(framePlace(TWO, 1.25, 1.5), null);
    assert.equal(framePlace(TWO, 2.1, 2.2, 4), null);
    assert.equal(framePlace(TWO, 2.2, 2.4, 4)?.at, 1.25);
  });

  it('gives a clip at 30 frames a second one frame for each of its slots', () => {
    const slots = Array.from({ length: 90 }, (_, index) => framePlace(TWO, index / 30, (index + 1) / 30, 30)).flatMap((place) => (place ? [Math.round(place.at * 30)] : []));
    assert.deepEqual(slots, Array.from({ length: 45 }, (_, index) => index));
  });
});
