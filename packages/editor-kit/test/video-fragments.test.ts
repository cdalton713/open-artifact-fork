import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxesIn } from '../src/video-codecs/boxes.ts';
import { movieForDecoding, preparationPulse } from '../src/video-shrink/fragment-stream.ts';

const words = (...numbers: number[]) => numbers.flatMap(n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const box = (type: string, ...payload: number[][]) => {
  const data = payload.flat();
  return [...words(data.length + 8), ...Buffer.from(type), ...data];
};
const intro = [...box('ftyp', words(0, 0)), ...box('moov', box('mvex', box('trex', words(0, 7, 1, 15, 3, 0))))];
const fileOf = (...bytes: number[][]) => new Blob([Uint8Array.from(bytes.flat())], { type: 'video/mp4' });

function frameTable(makeTracks: (offset: number) => number[], frames: number[]) {
  const size = 8 + makeTracks(0).length;
  return fileOf(intro, box('moof', makeTracks(size + 8)), box('mdat', frames));
}

async function unpack(blob: Blob) {
  const view = new DataView(await blob.arrayBuffer());
  const top = boxesIn(view, 0, view.byteLength);
  const result: { time: bigint; payload: number[]; length: number; size: number }[] = [];
  for (const group of top.filter(item => item.type === 'moof')) {
    const tracks = boxesIn(view, group.from, group.to).filter(item => item.type === 'traf');
    assert.equal(tracks.length, 1);
    const entries = boxesIn(view, tracks[0].from, tracks[0].to);
    const head = entries.find(item => item.type === 'tfhd')!.from;
    const time = entries.find(item => item.type === 'tfdt')!.from;
    const runs = entries.filter(item => item.type === 'trun');
    assert.equal(runs.length, 1);
    const base = view.getUint32(head) & 1 ? Number(view.getBigUint64(head + 8)) : group.from - 8;
    const offset = base + (view.getUint32(runs[0].from) & 1 ? view.getInt32(runs[0].from + 8) : 0);
    const data = top.find(item => item.type === 'mdat' && item.from === offset);
    assert.ok(data, 'the run starts on its media, not on a header');
    result.push({
      time: view.getBigUint64(time + 4),
      payload: [...new Uint8Array(view.buffer, offset, data.to - offset)],
      length: view.getUint32(head + 12), size: view.getUint32(head + 16),
    });
  }
  return result;
}

test('two runs of one track use the preceding sample durations and byte lengths', async () => {
  const makeTracks = (offset: number) => box('traf',
    box('tfhd', words(0x20000, 7)),
    box('tfdt', words(0x01000000, 1, 2)),
    box('trun', words(0xf05, 2, offset, 0, 21, 2, 0, 10, 34, 1, 0, 5)),
    box('trun', words(0, 1)),
  );
  const input = frameTable(makeTracks, [10, 11, 12, 13, 14, 15]);
  const file = await movieForDecoding(input);
  assert.equal(file.type, input.type);
  assert.deepEqual(await unpack(file), [
    { time: 4294967298n, payload: [10, 11, 12], length: 15, size: 3 },
    { time: 4294967353n, payload: [13, 14, 15], length: 15, size: 3 },
  ]);
  assert.equal(await movieForDecoding(file), file);
});

test('a repeated track number keeps both fragments, including an implicit second data position', async () => {
  const makeTracks = (offset: number) => [
    ...box('traf', box('tfhd', words(0x11, 7, 0, intro.length + offset + 5, 1)), box('tfdt', words(0, 20)), box('trun', words(1, 2, -5))),
    ...box('traf', box('tfhd', words(0x18, 7, 10, 2)), box('tfdt', words(0, 400)), box('trun', words(0, 1))),
  ];
  assert.deepEqual(await unpack(await movieForDecoding(frameTable(makeTracks, [3, 4, 5, 6]))), [
    { time: 20n, payload: [3, 4], length: 15, size: 1 },
    { time: 400n, payload: [5, 6], length: 10, size: 2 },
  ]);
});

test('leaves other containers, flat files, single runs and incomplete sample tables alone', async () => {
  const single = (offset: number) => box('traf', box('tfhd', words(0x20000, 7)), box('tfdt', words(0, 0)), box('trun', words(1, 1, offset)));
  const broken = (offset: number) => [...single(offset), ...box('traf',
    box('tfhd', words(0x20000, 7)), box('tfdt', words(0, 21)), box('trun', words(0x301, 2, offset, 1)))];
  for (const file of [fileOf([0, 1, 2]), fileOf(intro), frameTable(single, [1, 2, 3]), frameTable(broken, [1, 2, 3])]) {
    assert.equal(await movieForDecoding(file), file);
  }
});

test('the reader reports bounded progress for consecutive fragments', async () => {
  let ms = 0;
  const reported: number[] = [];
  const tick = preparationPulse(() => reported.push(ms), () => ms);
  for (ms of [0, 3, 1000, 1001, 1500, 2100, 59000, 60000, 62000]) tick();
  assert.deepEqual(reported, [0, 1001, 2100, 59000]);
  let seen = 0;
  const file = fileOf(intro, ...Array.from({ length: 40 }, () => box('moof')));
  assert.equal(await movieForDecoding(file, () => seen++), file);
  assert.equal(seen, 16);
});
