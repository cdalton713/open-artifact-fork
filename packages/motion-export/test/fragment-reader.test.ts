import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { boxesIn } from '@openartifactsai/editor-kit/video-codecs';
import { seekableMovie } from '../src/clip/fragment-reader.ts';

function words(...values: number[]): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32BE(value, 4 * index));
  return bytes;
}

function atom(name: string, ...pieces: Uint8Array[]): Buffer<ArrayBuffer> {
  const body = Buffer.concat(pieces);
  return Buffer.concat([words(body.length + 8), Buffer.from(name), body]);
}

function sampleFile(mode: 'split' | 'flat' | 'broken' | 'short' | 'fixed' = 'split'): Blob {
  const header = atom('ftyp', Buffer.from('isom'), words(0));
  const movie = atom('moov', atom('mvex', atom('trex', words(0, 2, 1, 40, 3, 0))));
  const user = mode === 'fixed';
  const section = (address: number) => atom('moof', atom('mfhd', words(0, 1)), atom('traf',
    atom('tfhd', user ? words(1, 2, 0, address) : words(0x20000, 2)),
    atom('tfdt', words(1 << 24, 1, 10)),
    atom('trun', user ? words(0, 2) : words(1, 2, address)),
    ...(mode === 'flat' ? [] : [atom('trun', words(0x300, mode === 'broken' ? 30 : 1, 37, 2))]),
  ));
  const offset = section(0).length + 8 + (user ? header.length + movie.length : 0);
  const samples = mode === 'short' ? 'ab' : 'abcdefgh';
  return new Blob([header, movie, section(offset), atom('mdat', Buffer.from(samples)), atom('mfra')], { type: 'video/mp4' });
}

test('interleaved runs keep their payloads and continue the decode clock even across a 32-bit boundary', async () => {
  for (const mode of ['split', 'fixed'] as const) {
    let pulses = 0;
    const source = sampleFile(mode);
    const result = await seekableMovie(source, () => pulses++);
    assert.notEqual(result, source);
    assert.equal(pulses, 1);
    const view = new DataView(await result.arrayBuffer());
    const roots = boxesIn(view, 0, view.byteLength);
    assert.deepEqual(roots.map((b) => b.type), ['ftyp', 'moov', 'moof', 'mdat', 'moof', 'mdat']);
    for (const [i, box] of roots.filter((b) => b.type === 'moof').entries()) {
      const track = boxesIn(view, box.from, box.to).find((b) => b.type === 'traf')!;
      const records = boxesIn(view, track.from, track.to);
      const clock = records.find((b) => b.type === 'tfdt')!;
      assert.equal(view.getBigUint64(clock.from + 4), (1n << 32n) + BigInt(i ? 90 : 10));
      const run = records.find((b) => b.type === 'trun')!;
      const first = box.from - 8 + view.getInt32(run.from + 8);
      const payload = roots[3 + i * 2]!;
      assert.equal(first, payload.from);
      assert.equal(Buffer.from(view.buffer, first, payload.to - first).toString(), i ? 'gh' : 'abcdef');
    }
  }
});

test('an ordinary file and inconsistent fragment tables are returned untouched', async () => {
  for (const file of [sampleFile('flat'), sampleFile('broken'), sampleFile('short'), new Blob(['other media'])]) {
    assert.equal(await seekableMovie(file), file);
  }
});
