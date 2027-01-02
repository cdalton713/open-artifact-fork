/**
 * Agent apps as media sources (`media.create`): the order a source is chosen in (the artifact's own choice, the app
 * whose session owns the artifact, the person's default, else `no_source`, never another app; the default before the
 * app for a kind the person pinned to their source), how they are listed
 * (an app that is gone stays, greyed, with why), the usage record, the refusals an adapter answers, the daemon's
 * one-time file addresses, and a real daemon with a kit adapter: the round trip, progress, a cancel that reaches the
 * adapter, and the files stored as the artifact's.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import { MEDIA_RUN_TIMEOUT_MS, MEDIA_VIDEO_RUN_TIMEOUT_MS, OpenArtifactsError, type AdapterMediaCaps, type HarnessMediaCreateParams, type ImageResult, type MediaConfig, type MusicResult, type SampleUsageRecord, type TranscriptResult, type VideoResult } from '@openartifactsai/protocol';
import { MediaFailure } from '../src/media/command.ts';
import { MediaLinks } from '../src/media/links.ts';
import { adapterMediaFailure, MediaService, silentWav, type MediaAdapter, type MediaCallContext } from '../src/media/service.ts';
import { applyMediaSet } from '../src/media/config.ts';
import { writeModels } from '../src/models/config.ts';
import { UsageLog } from '../src/models/usage.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A fake adapter: answers with a picture written into `put.dir`, and keeps what it was asked. */
function fakeAdapter(harness: string, caps: AdapterMediaCaps, asked: HarnessMediaCreateParams[] = []): MediaAdapter {
  return {
    harness,
    title: `${harness[0]!.toUpperCase()}${harness.slice(1)} App`,
    caps,
    async create(params, onProgress) {
      asked.push(params);
      onProgress({ id: params.id, done: 1, total: 1, note: 'drawn' });
      writeFileSync(join(params.put.dir!, 'picture.png'), PNG);
      return { files: [{ path: 'picture.png' }], model: `${harness}-image-1` };
    },
  };
}

function service(options: { config?: MediaConfig; adapters?: MediaAdapter[]; artifactSource?: Record<string, string>; owner?: string } = {}) {
  const dir = tempDir('open-artifacts-media-adapter-');
  const file = join(dir, 'models.json');
  writeModels({ providers: {}, media: options.config ?? { sources: {} } }, file);
  const usage = new UsageLog({ file: join(dir, 'usage', 'models.jsonl') });
  const adapters = { now: options.adapters ?? [] };
  const media = new MediaService({
    usage,
    log: () => undefined,
    env: { PATH: process.env.PATH },
    modelsFile: file,
    tmpRoot: dir,
    adapters: () => adapters.now,
    artifactSource: (_id, kind) => options.artifactSource?.[kind],
    artifactOf: () => ({ title: 'Kites', ...(options.owner ? { owner: { harness: options.owner, session: 'chat-1', workspace: '/w' } } : {}) }),
  });
  const stored = join(dir, 'stored');
  const context = (extra: Partial<MediaCallContext> = {}): MediaCallContext => ({
    artifactId: 'art_1',
    typeId: 'slides',
    input: async (ref) => ({ path: ref, mime: ref.endsWith('.png') ? 'image/png' : 'audio/wav', bytes: readFileSync(ref).length }),
    store: async (made) => {
      mkdirSync(stored, { recursive: true });
      const id = createHash('sha256').update(readFileSync(made.path)).digest('hex').slice(0, 16);
      copyFileSync(made.path, join(stored, id));
      return `/_blob/${id}`;
    },
    ...extra,
  });
  const records = (): SampleUsageRecord[] =>
    readFileSync(join(dir, 'usage', 'models.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SampleUsageRecord);
  return { media, adapters, context, records, file };
}

const FIXTURE_SOURCE = { command: ['node', join(import.meta.dirname, 'fixtures', 'media-source.mjs')], kinds: ['image' as const] };

test('the source order: the artifact\'s choice, the owning app, the default, never another app', () => {
  const kite = fakeAdapter('kite', { image: {} });
  const other = fakeAdapter('other', { image: {} });
  // Nothing set: the owning app answers its own artifact; another app's adapter never does.
  let s = service({ adapters: [kite, other], owner: 'kite' });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:kite', via: 'app', adapter: kite });
  assert.equal(s.media.choose('speech', 'art_1'), null, 'the app makes no speech');
  s = service({ adapters: [kite, other], owner: 'claude-code' });
  assert.equal(s.media.choose('image', 'art_1'), null, 'not another app\'s quota');
  // The owning app (its own, included in it) comes before the person's default.
  s = service({ adapters: [kite, other], owner: 'kite', config: { sources: { fx: FIXTURE_SOURCE }, default: { image: 'fx' } } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:kite', via: 'app', adapter: kite });
  s = service({ adapters: [kite, other], owner: 'kite', config: { sources: {}, default: { image: 'harness:other' } } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:kite', via: 'app', adapter: kite });
  // An app that does not make the kind, or an artifact of another app: the default.
  s = service({ adapters: [kite, other], owner: 'kite', config: { sources: { fx: { ...FIXTURE_SOURCE, kinds: ['image', 'speech'] } }, default: { image: 'fx', speech: 'fx' } } });
  assert.equal(s.media.choose('speech', 'art_1')!.name, 'fx');
  s = service({ adapters: [kite, other], owner: 'claude-code', config: { sources: {}, default: { image: 'harness:other' } } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:other', via: 'default', adapter: other });
  // The artifact's own choice comes first.
  s = service({ adapters: [kite, other], owner: 'kite', config: { sources: { fx: FIXTURE_SOURCE }, default: { image: 'fx' } }, artifactSource: { image: 'harness:other' } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:other', via: 'artifact', adapter: other });
  // A chosen app that is not connected is the choice still, with why: nothing else answers in its place.
  s = service({ adapters: [kite], owner: 'kite', artifactSource: { image: 'harness:other' } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:other', via: 'artifact', missing: 'other is not connected.' });
  // A choice that names nothing (a removed source) falls through.
  s = service({ adapters: [kite], owner: 'kite', artifactSource: { image: 'gone' } });
  assert.equal(s.media.choose('image', 'art_1')!.via, 'app');
});

test('a kind pinned to the person\'s source: the default before the owning app; the artifact\'s choice first still', () => {
  const kite = fakeAdapter('kite', { image: {}, speech: {} });
  const pinned: MediaConfig = { sources: { fx: { ...FIXTURE_SOURCE, kinds: ['image', 'speech'] } }, default: { image: 'fx', speech: 'fx' }, prefer: { image: 'source' } };
  let s = service({ adapters: [kite], owner: 'kite', config: pinned });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'fx', via: 'default', config: pinned.sources.fx }, 'pinned: the source');
  assert.deepEqual(s.media.choose('speech', 'art_1'), { name: 'harness:kite', via: 'app', adapter: kite }, 'not pinned: the app first');
  // Pinned with no default: the owning app still answers (the only one there is).
  s = service({ adapters: [kite], owner: 'kite', config: { sources: {}, prefer: { image: 'source' } } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:kite', via: 'app', adapter: kite });
  // A pinned default that is an app not connected now: that choice, with why (nothing answers in its place).
  s = service({ adapters: [kite], owner: 'kite', config: { sources: {}, default: { image: 'harness:other' }, prefer: { image: 'source' } } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:other', via: 'default', missing: 'other is not connected.' });
  // The artifact's own choice comes first, pinned or not.
  s = service({ adapters: [kite], owner: 'kite', config: pinned, artifactSource: { image: 'harness:kite' } });
  assert.deepEqual(s.media.choose('image', 'art_1'), { name: 'harness:kite', via: 'artifact', adapter: kite });
});

test('a page\'s or an editor\'s call takes the same order: the app first, the pinned source over it', async () => {
  const asked: HarnessMediaCreateParams[] = [];
  const app = fakeAdapter('kite', { image: {} }, asked);
  const sources = { fx: FIXTURE_SOURCE };
  const page = (s: ReturnType<typeof service>) => s.context({ by: 'page', authorize: async () => undefined });
  let s = service({ adapters: [app], owner: 'kite', config: { sources, default: { image: 'fx' } } });
  let result = (await s.media.run(page(s), { kind: 'image', prompt: 'A kite' })) as ImageResult;
  assert.equal(result.model, 'kite-image-1', 'the owning app answered');
  assert.equal(asked.length, 1);
  s = service({ adapters: [app], owner: 'kite', config: { sources, default: { image: 'fx' }, prefer: { image: 'source' } } });
  result = (await s.media.run(page(s), { kind: 'image', prompt: 'A kite' })) as ImageResult;
  assert.notEqual(result.model, 'kite-image-1', 'the pinned source answered');
  assert.equal(asked.length, 1, 'the app was not asked');
});

test('lists: an app\'s adapter is a source, greyed with why once it is gone; offers say how it was chosen', async () => {
  const kite = fakeAdapter('kite', { image: { maxCount: 2 }, transcript: {}, remote: false });
  const s = service({ adapters: [kite], owner: 'kite' });
  let list = await s.media.list();
  const view = list.sources.find((v) => v.name === 'harness:kite')!;
  assert.deepEqual([view.label, view.kinds, view.harness, view.available, view.remote, view.hasKey], ['Kite App', ['transcript', 'image'], 'kite', true, false, false]);
  const offers = await s.media.offers('art_1');
  assert.equal(offers.image?.via, 'app');
  assert.equal(offers.image?.source, 'Kite App');
  assert.deepEqual(offers.image?.image, { maxCount: 2 });
  assert.equal(offers.speech, null);
  assert.match(list.kinds.find((k) => k.kind === 'image')!.reason!, /made in Kite App is answered by that app/);
  // The app goes: it stays listed, not available, with why.
  s.adapters.now = [];
  list = await s.media.list();
  const gone = list.sources.find((v) => v.name === 'harness:kite')!;
  assert.equal(gone.available, false);
  assert.match(gone.reason!, /not connected/);
  assert.equal((await s.media.offers('art_1')).image, null);
});

test('the default may be an app that makes the kind; one that does not is refused', () => {
  const kite = fakeAdapter('kite', { image: {} });
  const s = service({ adapters: [kite] });
  const set = applyMediaSet({ sources: {} }, { name: 'harness:kite', makeDefault: ['image'] }, (h) => s.media.harnessKinds(h));
  assert.equal(set.media.default?.image, 'harness:kite');
  assert.throws(() => applyMediaSet({ sources: {} }, { name: 'harness:kite', makeDefault: ['speech'] }, (h) => s.media.harnessKinds(h)), /does not answer speech/);
  assert.throws(() => applyMediaSet({ sources: {} }, { name: 'harness:nobody', makeDefault: ['image'] }, (h) => s.media.harnessKinds(h)), /No agent app/);
});

test('a call on an app: its own options, the artifact and session, progress, the files stored, the usage record', async () => {
  const asked: HarnessMediaCreateParams[] = [];
  const kite = fakeAdapter('kite', { image: { aspects: ['1:1'] } }, asked);
  const s = service({ adapters: [kite], owner: 'kite' });
  const progress: unknown[] = [];
  const result = (await s.media.call(s.context({ onProgress: (p) => progress.push(p) }), { kind: 'image', prompt: 'A red kite', aspect: '16:9', options: { 'harness:kite': { style: 'flat' }, other: { no: 1 } } })) as ImageResult;
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0]!.w, 1);
  assert.match(result.images[0]!.ref, /^\/_blob\//);
  assert.equal(result.model, 'kite-image-1');
  const params = asked[0]!;
  assert.equal(params.request.kind, 'image');
  assert.equal((params.request as { aspect?: string }).aspect, undefined, 'an aspect it does not make is dropped');
  assert.deepEqual(params.options, { style: 'flat' }, 'only its own options');
  assert.deepEqual([params.artifactId, params.artifact, params.session, params.workspace], ['art_1', 'Kites', 'chat-1', '/w']);
  assert.ok(params.put.dir);
  assert.deepEqual(progress, [{ done: 1, total: 1, note: 'drawn' }]);
  const record = s.records().at(-1)!;
  assert.deepEqual([record.provider, record.kind, record.code, record.way, record.source, record.model], ['harness:kite', 'image', 'ok', 'adapter', 'Kite App', 'kite-image-1']);
});

test('an app that makes music and video: the owning app answers, the clips numbered, a video given its longer run', async () => {
  const asked: Array<{ params: HarnessMediaCreateParams; timeoutMs: number }> = [];
  const studio: MediaAdapter = {
    harness: 'studio',
    title: 'Studio App',
    caps: { music: { instrumental: true }, video: { aspects: ['16:9'] } },
    async create(params, onProgress, _signal, timeoutMs) {
      asked.push({ params, timeoutMs });
      onProgress({ id: params.id, done: 1, total: 1 });
      if (params.kind === 'music') {
        writeFileSync(join(params.put.dir!, 'theme.wav'), silentWav(2));
        return { files: [{ path: 'theme.wav', n: 1 }], model: 'studio-music' };
      }
      writeFileSync(join(params.put.dir!, 'clip.mp4'), Buffer.from('not really an mp4'));
      return { files: [{ path: 'clip.mp4', mime: 'video/mp4', w: 640, h: 360, dur: 4 }], model: 'studio-video' };
    },
  };
  const s = service({ adapters: [studio], owner: 'studio' });
  const music = (await s.media.call(s.context(), { kind: 'music', prompt: 'A theme', instrumental: true })) as MusicResult;
  assert.deepEqual(music.clips.map((c) => [c.n, c.dur]), [[1, 2]]);
  assert.equal(music.model, 'studio-music');
  const video = (await s.media.run(s.context(), { kind: 'video', prompt: 'Dawn', aspect: '9:16' })) as VideoResult;
  // Not measurable here: the sizes the app gave are kept.
  assert.deepEqual([video.videos[0]!.w, video.videos[0]!.h, video.videos[0]!.dur], [640, 360, 4]);
  assert.equal((asked[1]!.params.request as { aspect?: string }).aspect, '16:9', 'the nearest aspect it makes');
  assert.equal(asked[0]!.timeoutMs, MEDIA_RUN_TIMEOUT_MS);
  assert.equal(asked[1]!.timeoutMs, MEDIA_VIDEO_RUN_TIMEOUT_MS);
  const [first, second] = s.records().slice(-2);
  assert.deepEqual([first!.kind, first!.units], ['music', { seconds: 2 }]);
  assert.deepEqual([second!.kind, second!.units], ['video', { seconds: 4, pixels: 640 * 360 }]);
  await assert.rejects(s.media.call(s.context(), { kind: 'sfx', prompt: 'x' }), (e: MediaFailure) => e.code === 'no_source');
});

test('a call that names another app\'s artifact: no session or workspace of the other app is handed', async () => {
  const asked: HarnessMediaCreateParams[] = [];
  const kite = fakeAdapter('kite', { image: {} }, asked);
  const s = service({ adapters: [kite], owner: 'claude-code', config: { sources: {}, default: { image: 'harness:kite' } } });
  await s.media.call(s.context(), { kind: 'image', prompt: 'x' });
  assert.equal(asked[0]!.session, undefined);
  assert.equal(asked[0]!.workspace, undefined);
});

test('refusals: a missing app, unsupported asks, and the codes an adapter answers', async () => {
  const s = service({ adapters: [], owner: 'kite', artifactSource: { image: 'harness:kite' } });
  await assert.rejects(s.media.call(s.context(), { kind: 'image', prompt: 'x' }), (e: MediaFailure) => e.code === 'upstream_error' && /not connected/.test(e.message));
  const none = service({ adapters: [fakeAdapter('other', { image: {} })], owner: 'kite' });
  await assert.rejects(none.media.call(none.context(), { kind: 'image', prompt: 'x' }), (e: MediaFailure) => e.code === 'no_source' && /harness:other/.test(e.fix ?? ''));
  const strict = service({ adapters: [fakeAdapter('kite', { image: { transparent: false } })], owner: 'kite' });
  await assert.rejects(strict.media.call(strict.context(), { kind: 'image', prompt: 'x', background: 'transparent' }), (e: MediaFailure) => e.code === 'unsupported');

  const signal = new AbortController().signal;
  const map = (code: string) => adapterMediaFailure(new OpenArtifactsError(code, `said ${code}`), 'Kite App', signal);
  assert.equal(map('rate_limited').code, 'rate_limited');
  assert.equal(map('unsupported').code, 'unsupported');
  assert.equal(map('invalid_request').code, 'invalid_request');
  assert.equal(map('session_expired').code, 'session_expired');
  assert.equal(map('not_granted').code, 'not_granted');
  for (const code of ['unavailable', 'disconnected', 'timeout', 'error']) assert.equal(map(code).code, 'upstream_error', code);
  const stopped = new AbortController();
  stopped.abort();
  assert.equal(adapterMediaFailure(new Error('x'), 'Kite App', stopped.signal).code, 'cancelled');
});

test('one-time addresses: inputs read, files put, nothing else; gone once closed', async () => {
  const dir = tempDir('open-artifacts-media-links-');
  const input = join(dir, 'talk.wav');
  writeFileSync(input, silentWav(0.1));
  const out = join(dir, 'out');
  mkdirSync(out);
  let origin = '';
  const links = new MediaLinks(() => origin);
  const server = createServer((req, res) => {
    if (!links.handle(req, res, new URL(req.url ?? '/', 'http://x').pathname)) res.writeHead(418).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const link = links.open(out, [{ name: 'audio', path: input, mime: 'audio/wav' }]);
    assert.equal(links.size, 1);
    const got = await fetch(link.input('audio'));
    assert.equal(got.headers.get('content-type'), 'audio/wav');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), readFileSync(input));
    assert.equal((await fetch(link.input('other'))).status, 404);
    assert.equal((await fetch(`${link.put}/clip-1.wav`, { method: 'PUT', body: 'RIFF' })).status, 200);
    assert.equal(readFileSync(join(out, 'clip-1.wav'), 'utf8'), 'RIFF');
    assert.equal((await fetch(`${link.put}/..%2Fescape`, { method: 'PUT', body: 'x' })).status, 404, 'a name is one plain file name');
    assert.equal((await fetch(`${link.put}/a/b`, { method: 'PUT', body: 'x' })).status, 404);
    assert.equal((await fetch(`${origin}/__media/not-a-token/audio`)).status, 404);
    assert.deepEqual(readdirSync(out), ['clip-1.wav']);
    link.close();
    assert.equal(links.size, 0);
    assert.equal((await fetch(link.input('audio'))).status, 404, 'closed with the call');
  } finally {
    await new Promise((done) => server.close(done));
  }
});

// ---- a real daemon and a kit adapter --------------------------------------------------------------------------------

let daemon: Daemon;
const hosts: Harness[] = [];
const workspace = tempDir('open-artifacts-media-adapter-ws-');
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});

after(async () => {
  for (const host of hosts) host.close();
  await daemon?.close();
});

function artifact(harness: string): string {
  return daemon.store.create({ root: join(workspace, `m-${++n}`), type: 'greeter', owner: { harness, session: `chat-${n}`, workspace }, title: `Media page ${n}` }).id;
}

/** A call through the daemon's gateway, as the agent's `media` action makes it (files read and kept the same way). */
function call(id: string, request: unknown, extra: Partial<MediaCallContext> = {}) {
  const stored = join(workspace, `stored-${id}`);
  return daemon.media.call(
    {
      artifactId: id,
      typeId: 'greeter',
      input: async (ref) => ({ path: ref, mime: 'audio/wav', bytes: readFileSync(ref).length }),
      store: async (made) => {
        mkdirSync(stored, { recursive: true });
        copyFileSync(made.path, join(stored, made.name));
        return `/_blob/${made.name}`;
      },
      ...extra,
    },
    request,
  );
}

test('a kit adapter answers its own artifact: the transcript round trip, progress, and its session', async () => {
  const seen: Array<{ audio: string; session?: string; bytes: number }> = [];
  const host = await createHarness({
    harness: 'kitmedia',
    agentName: 'Kit Media',
    home: TEST_HOME,
    autoStart: false,
    media: {
      transcript: {
        caps: { languages: ['en'] },
        run: async (request, context) => {
          seen.push({ audio: request.audio, ...(context.session ? { session: context.session } : {}), bytes: readFileSync(context.inputs[0]!.path).length });
          context.onProgress(1, 1, 'Heard');
          return { text: 'Hello there.', language: 'en', segments: [{ start: 0, end: 0.5, text: 'Hello there.' }], model: 'kit-whisper' };
        },
      },
    },
  });
  hosts.push(host);
  await until(() => daemon.harnesses.mediaMakers().some((c) => c.harness === 'kitmedia') || undefined);
  const id = artifact('kitmedia');
  const wav = join(workspace, 'talk.wav');
  writeFileSync(wav, silentWav(0.5));
  const progress: unknown[] = [];
  const result = (await call(id, { kind: 'transcript', audio: wav }, { onProgress: (p) => progress.push(p) })) as TranscriptResult;
  assert.equal(result.text, 'Hello there.');
  assert.equal(result.segments[0]!.end, 0.5);
  assert.deepEqual(seen, [{ audio: 'audio', session: `chat-${n}`, bytes: readFileSync(wav).length }]);
  assert.deepEqual(progress, [{ done: 1, total: 1, note: 'Heard' }]);
  assert.equal(daemon.mediaLinks.size, 0, 'the call\'s addresses are closed');
  // `media list` names it; doctor-style: it answers transcript only.
  const list = await daemon.media.list();
  assert.deepEqual(list.sources.find((s) => s.name === 'harness:kitmedia')?.kinds, ['transcript']);
  // Another app's artifact is not answered by it.
  await assert.rejects(call(artifact('someone-else'), { kind: 'transcript', audio: wav }), (e: MediaFailure) => e.code === 'no_source');
});

test('the artifact\'s own choice picks a connected app; a cancel reaches the adapter', async () => {
  let aborted = false;
  let started = false;
  const host = await createHarness({
    harness: 'kitslow',
    agentName: 'Kit Slow',
    home: TEST_HOME,
    autoStart: false,
    media: {
      speech: {
        caps: {},
        run: (_request, context) =>
          new Promise((_, reject) => {
            started = true;
            context.signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('stopped'));
            });
          }),
      },
    },
  });
  hosts.push(host);
  await until(() => daemon.harnesses.mediaMakers().some((c) => c.harness === 'kitslow') || undefined);
  const id = artifact('someone-else');
  daemon.models.grants.setMedia(id, (media) => {
    media.sources = { speech: 'harness:kitslow' };
  });
  const stop = new AbortController();
  const running = call(id, { kind: 'speech', lines: [{ text: 'Hi' }] }, { signal: stop.signal });
  await until(() => started || undefined);
  stop.abort();
  await assert.rejects(running, (e: MediaFailure) => e.code === 'cancelled');
  await until(() => aborted || undefined);
  daemon.models.grants.setMedia(id, (media) => {
    delete media.sources;
  });
  assert.equal(daemon.models.grants.read().artifacts?.[id], undefined, 'an empty entry is dropped');
});
