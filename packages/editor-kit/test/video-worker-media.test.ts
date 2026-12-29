import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AudioSample, EncodedPacketSink } from 'mediabunny-shrink';
import { EncodedPacketSink as ExportPackets } from 'mediabunny';
import { atPlaybackTime, samplesForEdits } from '../src/video-shrink/sound-export.ts';
import { hasExtraRows, repairKeyIndex } from '../src/video-codecs/packets.ts';

describe('writing a video with edits', () => {
  it('maps complete sound packets by their leading edge, leaving packets outside the trim out', () => {
    const edits = [{ at: 0, from: 4, length: 1 }, { at: 1, from: 7, length: 1 }];
    assert.equal(atPlaybackTime(edits, 3.99), null);
    assert.equal(atPlaybackTime(edits, 4), 0);
    assert.equal(atPlaybackTime(edits, 5), null);
    assert.equal(atPlaybackTime(edits, 7.25), 1.25);
    assert.equal(atPlaybackTime(edits, 8), null);
  });

  it('cuts each plane of a decoded sample at frame boundaries and limits the output to stereo', () => {
    const input = new AudioSample({
      format: 'f32-planar',
      data: Float32Array.from({ length: 24 }, (_, i) => i / 32),
      numberOfChannels: 3,
      sampleRate: 8,
      timestamp: 1,
    });
    const take = samplesForEdits([{ at: 0, from: 1.125, length: 0.25 }, { at: 0.25, from: 1.5, length: 0.375 }]);
    const pieces = take(input);
    assert.deepEqual(pieces.map(piece => [piece.timestamp, piece.numberOfChannels, piece.numberOfFrames]), [[0, 2, 2], [0.25, 2, 3]]);
    const values = new Float32Array(3);
    pieces[1].copyTo(values, { planeIndex: 1 });
    assert.deepEqual([...values], [12 / 32, 13 / 32, 14 / 32]);
    for (const piece of pieces) piece.close();
    input.close();
  });

  it('leaves whole samples available to the decoder when changing presentation time', () => {
    const input = new AudioSample({ format: 'f32', data: new Float32Array(8), numberOfChannels: 1, sampleRate: 8, timestamp: 1 });
    const [piece] = samplesForEdits([{ at: 1.25, from: 1, length: 1 }])(input);
    assert.equal(input.timestamp, 1);
    assert.equal(piece.timestamp, 1.25);
    assert.equal(piece.duration, 1);
    piece.close();
    input.close();
  });

  it('crops only a small excess of height on the opening frame', () => {
    const target = { width: 100, height: 100 };
    assert.equal(hasExtraRows({ width: 100, height: 101 }, target), false);
    assert.equal(hasExtraRows({ width: 100, height: 106 }, target), true);
    assert.equal(hasExtraRows({ width: 100, height: 113 }, target), false);
    assert.equal(hasExtraRows({ width: 100, height: 90 }, target), false);
  });

  it('repairs indexes in the worker without touching the export packet reader', () => {
    const previous = ExportPackets.prototype.getKeyPacket;
    const current = EncodedPacketSink.prototype.getKeyPacket;
    repairKeyIndex(EncodedPacketSink.prototype);
    const repaired = EncodedPacketSink.prototype.getKeyPacket;
    assert.notEqual(repaired, current);
    repairKeyIndex(EncodedPacketSink.prototype);
    assert.equal(EncodedPacketSink.prototype.getKeyPacket, repaired);
    assert.equal(ExportPackets.prototype.getKeyPacket, previous);
  });
});
