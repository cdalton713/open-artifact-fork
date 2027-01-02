/**
 * `createHarness({ media })`: the adapter side of `media.create`, `media.progress` and `media.cancel`, against the kit's
 * fake daemon, with files handed over both ways (the daemon's folder on this computer, and its one-time addresses).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { HARNESS_FEATURES, MEDIA_REFUSAL_CODES, RPC_ERRORS, type TranscriptRequest, type VideoRequest } from '@openartifactsai/protocol';
import { createHarness, mediaCapsOf, type Harness, type HarnessOptions, type MediaRunContext } from '../src/index.ts';
import { startFakeDaemon, type FakeCallError, type FakeDaemon } from '../src/testing.ts';

const open: Array<{ close(): unknown }> = [];
const scratch = mkdtempSync(join(tmpdir(), 'kit-media-'));
after(async () => {
  for (const item of open.reverse()) await item.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function fake(): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon();
  open.push(daemon);
  return daemon;
}

async function harness(daemon: FakeDaemon, options: Partial<HarnessOptions> = {}): Promise<Harness> {
  const made = await createHarness({ harness: 'media-app', home: daemon.home, autoStart: false, reconnect: { minMs: 20, maxMs: 100 }, ...options });
  open.unshift(made);
  return made;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const until = async (check: () => boolean, ms = 3000): Promise<void> => {
  for (const end = Date.now() + ms; !check(); ) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(10);
  }
};

test('caps.media follows the media option; without it media.create is unknown', async () => {
  assert.ok(HARNESS_FEATURES.includes('media.create'));
  assert.equal(mediaCapsOf(undefined), undefined);
  assert.equal(mediaCapsOf({}), undefined);
  assert.deepEqual(mediaCapsOf({ image: { caps: { maxCount: 2 }, run: async () => ({}) }, remote: false }), { image: { maxCount: 2 }, remote: false });

  const daemon = await fake();
  const plain = await harness(daemon, { caps: { media: { image: {} } } });
  assert.equal(daemon.hellos.at(-1)!.caps!.media, undefined, 'caps.media is not claimed without the option');
  await assert.rejects(daemon.request('media.create', { id: 'm', kind: 'image', request: { kind: 'image', prompt: 'x' }, options: {}, artifactId: 'a1', artifact: '', inputs: [], put: {} }), (error: FakeCallError) => error.rpcCode === RPC_ERRORS.methodNotFound);
  plain.close();

  const daemon2 = await fake();
  await harness(daemon2, { media: { speech: { caps: { voices: [{ id: 'v1' }], timestamps: true }, run: async () => ({}) } } });
  assert.deepEqual(daemon2.hellos.at(-1)!.caps!.media, { speech: { voices: [{ id: 'v1' }], timestamps: true } });
});

for (const files of ['path', 'url'] as const) {
  test(`a transcript call reads its input and hands its file over (${files})`, async () => {
    const daemon = await fake();
    const seen: Array<{ request: TranscriptRequest; context: MediaRunContext }> = [];
    await harness(daemon, {
      media: {
        transcript: {
          caps: { languages: ['en'] },
          run: async (request, context) => {
            seen.push({ request, context });
            context.onProgress(1, 2, 'Listening');
            writeFileSync(join(context.outDir, 'words.json'), '{"ok":true}');
            // A file written elsewhere is copied or put too.
            const elsewhere = join(scratch, `notes-${files}.txt`);
            writeFileSync(elsewhere, 'notes');
            return { text: 'Hello there', language: 'en', segments: [{ start: 0, end: 1, text: 'Hello there' }], files: [{ path: 'words.json' }, { path: elsewhere }] };
          },
        },
      },
    });
    const call = daemon.media(
      { kind: 'transcript', request: { kind: 'transcript', audio: '/_blob/talk.wav' }, options: { 'media-app': { fast: true } }, artifact: 'Talk', session: 's1' },
      { files },
    );
    const result = await call.result;
    assert.equal(result.text, 'Hello there');
    assert.deepEqual(result.files!.map((f) => f.path), ['words.json', `notes-${files}.txt`]);
    assert.deepEqual(call.files().map((f) => f.path).sort(), ['notes-' + files + '.txt', 'words.json'].sort());
    assert.equal(seen[0]!.request.audio, '/_blob/talk.wav');
    assert.equal(seen[0]!.context.artifact, 'Talk');
    assert.equal(seen[0]!.context.session, 's1');
    assert.deepEqual(seen[0]!.context.options, { 'media-app': { fast: true } });
    assert.deepEqual(call.progress, [{ id: call.id, done: 1, total: 2, note: 'Listening' }]);
  });
}

for (const files of ['path', 'url'] as const) {
  test(`inputs are readable by path whichever way they come (${files})`, async () => {
    const audio = join(scratch, `in-${files}.wav`);
    writeFileSync(audio, 'RIFF-fake-audio');
    const daemon = await fake();
    let read = '';
    let path = '';
    await harness(daemon, {
      media: {
        transcript: {
          caps: {},
          run: async (_request, context) => {
            path = context.inputs[0]!.path;
            read = readFileSync(path, 'utf8');
            return { text: 'ok' };
          },
        },
      },
    });
    const call = daemon.media({ kind: 'transcript', request: { kind: 'transcript', audio: '/_blob/x.wav' }, inputs: [{ name: 'audio', path: audio, mime: 'audio/wav' }] }, { files });
    assert.equal((await call.result).text, 'ok');
    assert.equal(read, 'RIFF-fake-audio');
    if (files === 'path') assert.equal(path, audio, 'on this computer: the daemon\'s own file');
    else assert.notEqual(path, audio, 'elsewhere: fetched into a folder of the kit\'s');
  });
}

test('music, sound effects and video: declared like the rest; a video\'s first frame comes by its name', async () => {
  assert.deepEqual(
    mediaCapsOf({
      music: { caps: { instrumental: true }, run: async () => ({}) },
      sfx: { caps: { loop: true }, run: async () => ({}) },
      video: { caps: { firstFrame: true, seconds: { min: 4, max: 8 } }, run: async () => ({}) },
    }),
    { music: { instrumental: true }, sfx: { loop: true }, video: { firstFrame: true, seconds: { min: 4, max: 8 } } },
  );
  const frame = join(scratch, 'frame.png');
  writeFileSync(frame, 'PNG-fake-frame');
  const daemon = await fake();
  let seen: { request: VideoRequest; inputs: MediaRunContext['inputs']; read: string } | null = null;
  await harness(daemon, {
    media: {
      video: {
        caps: { firstFrame: true },
        run: async (request, context) => {
          seen = { request, inputs: context.inputs, read: readFileSync(context.inputs[0]!.path, 'utf8') };
          context.onProgress(0, undefined, 'Queued');
          writeFileSync(join(context.outDir, 'clip.mp4'), 'fake-mp4');
          return { files: [{ path: 'clip.mp4', mime: 'video/mp4' }], model: 'app-video' };
        },
      },
    },
  });
  assert.deepEqual(daemon.hellos.at(-1)!.caps!.media, { video: { firstFrame: true } });
  const call = daemon.media({ kind: 'video', request: { kind: 'video', prompt: 'Dawn', firstFrame: 'first-frame' }, inputs: [{ name: 'first-frame', path: frame, mime: 'image/png' }] });
  const result = await call.result;
  assert.deepEqual(result.files!.map((f) => f.path), ['clip.mp4']);
  assert.equal(result.model, 'app-video');
  assert.equal(seen!.request.firstFrame, 'first-frame');
  assert.deepEqual(seen!.inputs.map((i) => i.name), ['first-frame']);
  assert.equal(seen!.read, 'PNG-fake-frame');
  assert.deepEqual(call.progress.map((p) => p.note), ['Queued']);
});

test('refusals keep their code; any other throw is error', async () => {
  const daemon = await fake();
  await harness(daemon, {
    media: {
      image: {
        caps: {},
        run: async (request) => {
          throw Object.assign(new Error(`no ${request.prompt}`), { code: request.prompt });
        },
      },
    },
  });
  for (const code of MEDIA_REFUSAL_CODES) {
    await assert.rejects(daemon.media({ kind: 'image', request: { kind: 'image', prompt: code } }).result, (error: FakeCallError) => error.code === code);
  }
  await assert.rejects(daemon.media({ kind: 'image', request: { kind: 'image', prompt: 'weird' } }).result, (error: FakeCallError) => error.code === 'error' && /no weird/.test(error.message));
  await assert.rejects(daemon.media({ kind: 'speech', request: { kind: 'speech', lines: [{ text: 'x' }] } }).result, (error: FakeCallError) => error.code === 'unsupported');
});

test('a file run did not write is a failed call', async () => {
  const daemon = await fake();
  await harness(daemon, { media: { image: { caps: {}, run: async () => ({ files: [{ path: 'missing.png' }] }) } } });
  await assert.rejects(daemon.media({ kind: 'image', request: { kind: 'image', prompt: 'x' } }).result, (error: FakeCallError) => error.code === 'error' && /did not write/.test(error.message));
});

test('media.cancel aborts the run, and no answer is sent', async () => {
  const daemon = await fake();
  let aborted = false;
  let started = false;
  await harness(daemon, {
    media: {
      speech: {
        caps: {},
        run: (_request, context) =>
          new Promise((_, reject) => {
            started = true;
            context.signal.addEventListener('abort', () => {
              aborted = true;
              // Progress after the cancel is dropped.
              context.onProgress(5);
              reject(new Error('stopped'));
            });
          }),
      },
    },
  });
  const call = daemon.media({ kind: 'speech', request: { kind: 'speech', lines: [{ text: 'Hi' }] } });
  await until(() => started);
  call.cancel();
  await assert.rejects(call.result, (error: FakeCallError) => error.code === 'cancelled');
  await until(() => aborted);
  await sleep(30);
  assert.deepEqual(call.progress, []);
  assert.equal(daemon.calls.filter((c) => c.method === 'media.create').length, 0, 'the adapter answered nothing the fake took as a call');
});
