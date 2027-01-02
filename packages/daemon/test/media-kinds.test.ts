/**
 * Music, sound effects and video clips through the media gateway, with the test fixture as their source (a local
 * program: nothing here reaches a service): clips numbered and measured, a video's picture handed by name, its size,
 * length and sound measured here, what it is counted in, a video answered as a task after a moment, what a source only
 * wished for is dropped, each kind's default hourly limit, the status section's lines, and the Settings test (a video
 * makes no test clip).
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { MediaConfig, MediaSourceConfig, MusicResult, SfxResult, TypeApiTask, VideoResult } from '@openartifactsai/protocol';
import { MediaFailure } from '../src/media/command.ts';
import { MediaService, silentWav, type MediaCallContext } from '../src/media/service.ts';
import { mediaStatusLine, mediaStatusText } from '../src/media/status.ts';
import { writeModels } from '../src/models/config.ts';
import { UsageLog } from '../src/models/usage.ts';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');

const fixture = (extra: Partial<MediaSourceConfig> = {}): MediaSourceConfig => ({ command: ['node', FIXTURE], kinds: ['music', 'sfx', 'video'], ...extra });

function setup(config: MediaConfig, options: { answerWaitMs?: number } = {}) {
  const dir = tempDir('open-artifacts-media-kinds-');
  const file = join(dir, 'models.json');
  writeModels({ providers: {}, media: config }, file);
  const usage = new UsageLog({ file: join(dir, 'usage', 'models.jsonl') });
  const ended: Array<{ typeId: string; body: TypeApiTask }> = [];
  const stored = join(dir, 'stored');
  const media = new MediaService({
    usage,
    log: () => {},
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot },
    modelsFile: file,
    tmpRoot: dir,
    answerWaitMs: options.answerWaitMs ?? 20_000,
    taskEnded: (typeId, body) => ended.push({ typeId, body }),
  });
  const context = (extra: Partial<MediaCallContext> = {}): MediaCallContext => ({
    artifactId: 'art_kinds',
    typeId: 'motion',
    input: async (ref) => ({ path: ref, mime: ref.endsWith('.png') ? 'image/png' : 'audio/wav', bytes: readFileSync(ref).length }),
    store: async (made) => {
      const bytes = readFileSync(made.path);
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      mkdirSync(stored, { recursive: true });
      copyFileSync(made.path, join(stored, `${id}-${made.name}`));
      return `/_blob/${id}`;
    },
    ...extra,
  });
  const records = () => {
    usage.settle(true);
    return readFileSync(usage.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  };
  const videoResult = async (task: string) => {
    for (let i = 0; i < 400 && !ended.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ended.length, 1);
    assert.equal(ended[0]!.typeId, 'motion');
    assert.equal(ended[0]!.body.task, task);
    return ended[0]!.body.result as VideoResult;
  };
  return { media, usage, videoResult, context, stored, records, dir };
}

test('music and sound effects: clips numbered and measured, stored under their names, counted in seconds', async () => {
  const s = setup({ sources: { f: fixture() }, default: { music: 'f', sfx: 'f' } });
  const music = (await s.media.call(s.context(), { kind: 'music', prompt: 'A slow cello theme', seconds: 2, instrumental: true, count: 2 })) as MusicResult;
  assert.equal(music.model, 'fixture-music');
  assert.deepEqual(music.clips.map((c) => [c.n, c.dur, c.mime]), [[1, 2, 'audio/wav'], [2, 2, 'audio/wav']]);
  for (const clip of music.clips) assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
  assert.notEqual(music.clips[0]!.ref, music.clips[1]!.ref);
  const sound = (await s.media.call(s.context(), { kind: 'sfx', prompt: 'A door creaks', seconds: 0.5, loop: true })) as SfxResult;
  assert.deepEqual(sound.clips.map((c) => [c.n, c.dur]), [[1, 0.5]]);
  const names = readdirSync(s.stored).map((name) => name.slice(33)).sort();
  assert.deepEqual(names, ['music-1.wav', 'music-2.wav', 'sound-1.wav']);
  const [first, second] = s.records().slice(-2);
  assert.deepEqual([first.kind, first.units], ['music', { seconds: 4 }]);
  assert.deepEqual([second.kind, second.units], ['sfx', { seconds: 0.5 }]);
  assert.ok(!readFileSync(s.usage.file, 'utf8').includes('cello'), 'no prompt in the usage records');
});

test('video: the picture it starts on handed by name, the clip measured here, counted in seconds and pixels', async () => {
  const dump = join(tempDir(), 'run.json');
  const t = setup({ sources: { f: fixture({ kinds: ['image', 'video'], options: { dump } }) }, default: { video: 'f', image: 'f' } });
  const picture = (await t.media.call(t.context(), { kind: 'image', prompt: 'A grey frame' })) as { images: Array<{ ref: string }> };
  const frame = join(t.dir, 'frame.png');
  copyFileSync(join(t.stored, readdirSync(t.stored).find((name) => name.endsWith('image-1.png'))!), frame);
  const pending = await t.media.call(t.context(), { kind: 'video', prompt: 'A train at night', seconds: 3, aspect: '9:16', firstFrame: frame, audio: false });
  assert.ok('task' in pending && pending.pending, 'even a fast video is delivered as a task');
  const clip = await t.videoResult(pending.task);
  assert.ok(picture.images.length);
  const run = JSON.parse(readFileSync(dump, 'utf8')).message;
  assert.equal(run.request.firstFrame, 'first-frame');
  assert.deepEqual(run.inputs.map((i: { name: string; mime: string }) => [i.name, i.mime]), [['first-frame', 'image/png']]);
  assert.equal(clip.videos.length, 1);
  const [video] = clip.videos;
  assert.deepEqual([video!.w, video!.h, video!.dur, video!.mime, video!.audio], [36, 64, 3, 'video/mp4', false]);
  assert.match(video!.ref, /^\/_blob\/[0-9a-f]{32}$/);
  assert.equal(clip.revisedPrompt, 'A train at night (from first-frame)');
  assert.ok(readdirSync(t.stored).some((name) => name.endsWith('video-1.mp4')));
  const record = t.records().at(-1);
  assert.equal(record.kind, 'video');
  assert.deepEqual(record.units, { seconds: 3, pixels: 36 * 64 });
  // The picture it starts on must be a picture.
  const sound = join(t.dir, 'sound.wav');
  writeFileSync(sound, silentWav(1));
  await assert.rejects(t.media.call(t.context(), { kind: 'video', prompt: 'x', firstFrame: sound }), (error: MediaFailure) => error.code === 'invalid_request' && /not a picture/.test(error.message));
  assert.equal((await t.media.offers('art_kinds')).video?.hour.calls, 1, 'the invalid frame costs no video call');
});

test('what a video source only wishes for is dropped: silence from one that always makes sound, the nearest aspect', async () => {
  const dump = join(tempDir(), 'run.json');
  const s = setup({ sources: { loud: fixture({ options: { silent: false, dump } }) }, default: { video: 'loud' } });
  const clip = (await s.media.run(s.context(), { kind: 'video', prompt: 'Waves', aspect: '21:9', audio: false })) as VideoResult;
  const run = JSON.parse(readFileSync(dump, 'utf8')).message;
  assert.equal(run.request.audio, undefined, 'a silent clip is a wish it cannot meet: dropped');
  assert.equal(run.request.aspect, '16:9', 'the nearest aspect it makes');
  assert.equal(clip.videos[0]!.audio, true, 'the result says the clip has sound');
  // A requirement it cannot meet is refused before it runs.
  const t = setup({ sources: { f: fixture({ options: { loop: false } }) }, default: { sfx: 'f', music: 'f' } });
  await assert.rejects(t.media.call(t.context(), { kind: 'sfx', prompt: 'Hum', loop: true }), (error: MediaFailure) => error.code === 'unsupported' && /loops/.test(error.message));
  await assert.rejects(t.media.call(t.context(), { kind: 'music', prompt: 'Hum', count: 3 }), (error: MediaFailure) => error.code === 'unsupported' && /at most 2/.test(error.message));
});

test('a video answers as a task after a moment, whatever the usual wait; its end comes to the artifact\'s type', async () => {
  const s = setup({ sources: { f: fixture({ options: { fixture: 'pause', pauseMs: 6000 } }) }, default: { video: 'f' } });
  const started = Date.now();
  const answer = (await s.media.call(s.context(), { kind: 'video', prompt: 'Slow dawn' })) as { task: string; pending: boolean; note: string };
  assert.ok(Date.now() - started < 5500, 'answered before the clip is made');
  assert.equal(answer.pending, true);
  assert.match(answer.note, /takes minutes/);
  assert.equal((await s.videoResult(answer.task)).videos.length, 1);
});

test('each kind\'s default hourly limit: video fewest; the limit names the kind', async () => {
  const s = setup({ sources: { f: fixture() }, default: { music: 'f', sfx: 'f', video: 'f' }, limits: { sfx: 1 } });
  const offers = await s.media.offers('art_kinds', { waitMs: 5000, install: false });
  assert.deepEqual(offers.video?.hour, { calls: 0, limit: 4 });
  assert.deepEqual(offers.music?.hour, { calls: 0, limit: 10 });
  assert.deepEqual(offers.sfx?.hour, { calls: 0, limit: 1 });
  await s.media.call(s.context(), { kind: 'sfx', prompt: 'One' });
  await assert.rejects(s.media.call(s.context(), { kind: 'sfx', prompt: 'Two' }), (error: MediaFailure) => error.code === 'rate_limited' && /sound-effect calls/.test(error.message));
});

test('the status section: what each source can do, and how to ask for each kind', async () => {
  const s = setup({ sources: { f: fixture() }, default: { music: 'f', sfx: 'f', video: 'f' } });
  const offers = await s.media.offers('art_kinds', { waitMs: 5000, install: false });
  assert.equal(mediaStatusLine('music', offers.music), '- music: Fixture. Up to 2 clips a call; 1–30 s; can be instrumental only.');
  assert.equal(mediaStatusLine('sfx', offers.sfx), '- sfx: Fixture. Up to 2 a call; 0.5–10 s; seamless loops.');
  assert.equal(
    mediaStatusLine('video', offers.video),
    '- video: Fixture. Takes minutes (answered as a task); 1–4 s; 16:9, 9:16, 1:1; up to 360p; starts on a picture you give; follows a reference picture; with sound or silent.',
  );
  const text = mediaStatusText(offers, { order: ['music', 'sfx', 'video'] });
  assert.match(text.split('\n')[1]!, /\{kind: "music", prompt, seconds\?, instrumental\?\} · \{kind: "sfx", prompt, seconds\?, loop\?\} · \{kind: "video", prompt, seconds\?, aspect\?, firstFrame\?\}/);
  assert.match(text, /^- speech: not set up\./m);
});

test('the Settings test: music and a sound are made and played back; a video is described, not made', async () => {
  const dump = join(tempDir(), 'test.json');
  const s = setup({ sources: { f: fixture({ options: { dump } }) }, default: { music: 'f' } });
  const music = await s.media.test({ name: 'f', kind: 'music' });
  assert.equal(music.ok, true, music.message);
  assert.match(music.audio ?? '', /^data:audio\/wav;base64,/);
  assert.equal(music.dur, 3);
  const sound = await s.media.test({ name: 'f', kind: 'sfx' });
  assert.equal(sound.ok, true, sound.message);
  assert.equal(sound.dur, 1);
  const video = await s.media.test({ name: 'f', kind: 'video' });
  assert.equal(video.ok, true);
  assert.match(video.message, /No test clip is made/);
  assert.equal(JSON.parse(readFileSync(dump, 'utf8')).verb, 'describe', 'no video was run');
});
