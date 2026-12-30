import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasLargeRecording, lighterScreen, previousRecordingPart, readRecordingSettings, recordingSize, recordingSlices, RECORDING_SETTINGS, VIDEO_ENCODE_TARGET_BYTES } from '../src/index.ts';

const display = { width: 3840, height: 2160, fps: 59.94, hasSound: true };

test('a voiceover with a separate picture reserves room for the microphone and the final join', () => {
  const silent = { ...display, hasSound: false };
  const [take] = recordingSlices(silent, 'voiceover', 100, RECORDING_SETTINGS, { bytes: 4_000_000 });
  assert.equal(take?.encoding.bitrate, Math.floor((320_000 - 96_000) * 0.75));
  assert.equal(take?.encoding.audioBitrate, 96_000);
  assert.equal(take?.encoding.fps, 30);
  assert.equal(take?.encoding.height, 360);
  assert.equal(recordingSlices(silent, 'face', 100, RECORDING_SETTINGS, { bytes: 4_000_000 })[0]?.encoding.bitrate, 300_000);
});

test('only numbered recording parts count toward the HD choice and the loading sequence', () => {
  const first = { name: 'rec-abc123-1.mp4', w: 720, h: 1280 };
  assert.equal(previousRecordingPart(first.name), null);
  assert.equal(previousRecordingPart('rec-abc123-2.mp4'), first.name);
  assert.equal(previousRecordingPart('rec-abc123-02.mp4'), null);
  assert.equal(previousRecordingPart('rec-abc123-11.mp4'), 'rec-abc123-10.mp4');
  assert.equal(hasLargeRecording({ assets: [first, { name: 'rec-abc123-face.mp4', w: 2160, h: 2160 }] }), false);
  assert.equal(hasLargeRecording({ assets: [{ ...first, w: 721 }] }), true);
});

test('recording controls use rounded numbers in range and explicit speech options', () => {
  assert.deepEqual(readRecordingSettings(null), RECORDING_SETTINGS);
  const values = readRecordingSettings({ screenMb: 1, screenPx: 2600, cameraPx: 361.9, voiceKbps: '80', faceKbps: Infinity, screenFps: 9.4, clean: 'on', polish: 'off' });
  assert.deepEqual(values, { ...RECORDING_SETTINGS, screenMb: 16, cameraPx: 362, screenFps: 9, clean: true });
  assert.equal(readRecordingSettings({ polish: 'on' }).polish, true);
  assert.deepEqual(lighterScreen(values), { ...values, screenFps: 9, screenPx: 1080, screenKbps: 1200 });
});

test('the whole voice stays on the first file while a screen splits on even boundaries', () => {
  const files = recordingSlices(display, 'screen', 75.125, RECORDING_SETTINGS);
  assert.deepEqual(files.map(({ start, end }) => [start, end]), [[0, 25.042], [25.042, 50.083], [50.083, 75.125]]);
  assert.deepEqual(files.map(({ encoding }) => encoding.voiceEnd), [75.125, undefined, undefined]);
  assert.deepEqual(files[0]!.encoding, { width: 3840, height: 2160, fps: 60, bitrate: 8_000_000, audioBitrate: 96_000, singleCodec: true, keyFrameSeconds: 2, voiceEnd: 75.125 });
  assert.deepEqual(recordingSlices(display, 'screen', 75.125, RECORDING_SETTINGS, { room: 2 }), []);
  const slow = recordingSlices(display, 'screen', 75.125, lighterScreen(RECORDING_SETTINGS));
  assert.equal(slow.length, 1);
  assert.equal(slow[0]!.encoding.fps, 15);
  assert.equal(slow[0]!.encoding.keyFrameSeconds, undefined);
  const limit = recordingSlices(display, 'screen', 300, RECORDING_SETTINGS);
  assert.equal(limit[0]!.encoding.bitrate, Math.floor(96 * 1024 ** 2 * 8 / 300));
  const whole = recordingSlices(display, 'screen', 300, RECORDING_SETTINGS, { whole: true });
  assert.equal(whole.length, 1);
  assert.equal(whole[0]!.encoding.bitrate, Math.floor(8 * VIDEO_ENCODE_TARGET_BYTES / 300) - 96_000);
  assert.equal(whole[0]!.encoding.fps, 30);
  assert.equal(whole[0]!.encoding.voiceEnd, undefined);
});

test('a narrow display obeys the long-side limit and camera sizes respect the space left after audio', () => {
  assert.deepEqual(recordingSize({ width: 1200, height: 4500 }, 1080), { width: 512, height: 1920 });
  assert.deepEqual(recordingSize({ ...display, encodeShort: 540 }, 1080), { width: 960, height: 540 });
  assert.deepEqual(recordingSize({ width: 320, height: 200 }, 1080), { width: 320, height: 200 });
  const camera = (bytes: number) => recordingSlices(display, 'camera', 10, RECORDING_SETTINGS, { bytes })[0]?.encoding;
  assert.equal(camera(180_000), undefined);
  assert.equal(camera(500_000)?.height, 360);
  assert.equal(camera(1_000_000)?.height, 480);
  assert.equal(camera(2_000_000)?.height, 720);
  const face = recordingSlices(display, 'face', 80, RECORDING_SETTINGS)[0]!.encoding;
  assert.deepEqual(face, { width: 640, height: 360, fps: 30, bitrate: 300_000, audioBitrate: 96_000 });
});
