import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECORDING_SETTINGS } from '@openartifactsai/motion-core';
import { VideoPartError } from '@openartifactsai/motion-export';
import { encodeTake } from '../src/recording/prepare.ts';
import { recordingIdle, useRecord, useVoiceTake } from '../src/recording/state.ts';
import type { CapturedTake } from '../src/recording/capture.ts';

const capture: CapturedTake = {
  shows: 'screen', parts: [{ file: new Blob(['screen']), at: 0 }], seconds: 70, face: null, voice: 'part',
};
const destination = () => ({ signal: new AbortController().signal, whole: false, available: 10, progress() {} });
const readVideoFile = async () => ({ duration: 70, width: 2880, height: 1800, fps: 54, hasSound: true });
const output = (id: number) => ({ width: 1440, height: 900, sound: true, bytes: new Uint8Array([id]) });

test('frame prefetch stays paused until both the screen recorder and the voiceover finish', () => {
  assert.equal(recordingIdle(), true);
  useRecord.setState({ phase: { kind: 'recording', face: null, startedAt: 1, longest: 30 } });
  assert.equal(recordingIdle(), false);
  useVoiceTake.setState({ phase: { kind: 'making', progress: 0.75 } });
  useRecord.setState({ phase: { kind: 'idle' } });
  assert.equal(recordingIdle(), false);
  useVoiceTake.setState({ phase: { kind: 'idle' } });
  assert.equal(recordingIdle(), true);
});

test('a lighter screen retry discards partial work and restarts at zero', async () => {
  const passes: number[][] = [];
  const result = await encodeTake(capture, RECORDING_SETTINGS, destination(), {
    readVideoFile,
    async convertVideoPart(_file, options) {
      const { recording: plan, start, end, facts } = options;
      assert.ok(plan);
      passes.push([plan.fps, start, end, Number(facts.hasSound), plan.voiceEnd ?? 0]);
      if (passes.length === 2) throw new VideoPartError('failed');
      return output(passes.length);
    },
  });
  assert.deepEqual(passes, [[60, 0, 23.333, 1, 70], [60, 23.333, 46.667, 0, 0], [15, 0, 70, 1, 0]]);
  assert.deepEqual(result.parts.map((file) => [file.at, file.dur, file.bytes[0]]), [[0, 70, 3]]);
});

test('only clean a microphone, never screen sound, and respect cancellation before a retry', async () => {
  const config = { ...RECORDING_SETTINGS, clean: true, polish: true };
  for (const screenSound of [true, false]) {
    const abort = new AbortController();
    const reason = new Error('dropped');
    let count = 0;
    await assert.rejects(encodeTake({ ...capture, screenSound }, config, { ...destination(), signal: abort.signal }, {
      readVideoFile,
      async convertVideoPart(_file, options) {
        assert.equal(options.voiceCleanup, !screenSound);
        assert.equal(options.voicePolish, true);
        count++;
        abort.abort(reason);
        throw new VideoPartError('failed');
      },
    }), (error) => error === reason);
    assert.equal(count, 1);
  }
});
