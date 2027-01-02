/**
 * The media gateway without a daemon: `models.json`'s `media` (checks, the first source of a kind answering it, a key
 * kept on edit, views without a key), the source each kind uses, `no_source` and `unsupported`, what a command source
 * is handed (its own options, input names, the environment it runs with), the files it made measured and kept, the
 * hourly limit, a time limit and a cancel, a call that answers later as a task, and that the key reaches neither the
 * agent, the log nor the usage records, which carry no text either. Sources are the test fixture
 * (`fixtures/media-source.mjs`), a local program: nothing here reaches a service.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ImageResult, MediaConfig, MediaOffers, MediaSourceConfig, SampleUsageRecord, SpeechResult, TranscriptResult, TypeApiTask } from '@openartifactsai/protocol';
import { compactUsage, UsageBook } from '@openartifactsai/model-gateway';
import { applyMediaSet, mediaSourceView, readMedia, removeMediaSource, writeMedia } from '../src/media/config.ts';
import { homeWord, MediaFailure, programOf } from '../src/media/command.ts';
import { MediaService, silentWav, type MediaCallContext } from '../src/media/service.ts';
import { mediaStatusLine, mediaStatusOrder, mediaStatusText } from '../src/media/status.ts';
import { readModels, writeModels } from '../src/models/config.ts';
import { UsageLog } from '../src/models/usage.ts';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');
const KEY = 'sk-fixture-SECRET-0123456789abcdef';

/** A source that runs the fixture with this Node. */
const fixture = (extra: Partial<MediaSourceConfig> = {}): MediaSourceConfig => ({ command: ['node', FIXTURE], kinds: ['speech', 'transcript', 'image'], ...extra });

interface Setup {
  media: MediaService;
  file: string;
  usage: UsageLog;
  logs: string[];
  usageChanges: string[];
  ended: Array<{ typeId: string; body: TypeApiTask }>;
  context(extra?: Partial<MediaCallContext>): MediaCallContext;
  stored: string;
}

function setup(config: MediaConfig, options: { env?: NodeJS.ProcessEnv; answerWaitMs?: number } = {}): Setup {
  const dir = tempDir('open-artifacts-media-');
  const file = join(dir, 'models.json');
  writeModels({ providers: {}, media: config }, file);
  const usage = new UsageLog({ file: join(dir, 'usage', 'models.jsonl') });
  const logs: string[] = [];
  const usageChanges: string[] = [];
  const ended: Setup['ended'] = [];
  const stored = join(dir, 'stored');
  const media = new MediaService({
    usage,
    usageChanged: (artifactId) => usageChanges.push(artifactId),
    log: (line) => logs.push(line),
    env: options.env ?? { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEST_UNRELATED_SECRET: 'do-not-pass-me' },
    modelsFile: file,
    tmpRoot: dir,
    answerWaitMs: options.answerWaitMs ?? 20_000,
    taskEnded: (typeId, body) => ended.push({ typeId, body }),
  });
  const context = (extra: Partial<MediaCallContext> = {}): MediaCallContext => ({
    artifactId: 'art_media_test',
    typeId: 'motion',
    input: async (ref) => {
      const bytes = readFileSync(ref);
      return { path: ref, mime: ref.endsWith('.png') ? 'image/png' : 'audio/wav', bytes: bytes.length };
    },
    store: async (made) => {
      const bytes = readFileSync(made.path);
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(stored, { recursive: true });
      copyFileSync(made.path, join(stored, `${id}-${made.name}`));
      return `/_blob/${id}`;
    },
    ...extra,
  });
  return { media, file, usage, logs, usageChanges, ended, context, stored };
}

test('media config: checks, the first source of a kind answers it, a key kept on edit, views without the key', () => {
  const start: MediaConfig = { sources: {} };
  const added = applyMediaSet(start, { name: 'voice', source: { provider: 'acme', kinds: ['speech'], apiKey: KEY } });
  assert.equal(added.media.default?.speech, 'voice');
  assert.ok(!added.said.join(' ').includes(KEY), 'the audit words never carry the key');
  const edited = applyMediaSet(added.media, { name: 'voice', source: { provider: 'acme', kinds: ['speech', 'image'], speech: { voice: 'v2' } } });
  assert.equal(edited.media.sources.voice!.apiKey, KEY, 'a source sent without apiKey keeps its key');
  assert.equal(edited.media.default?.image, 'voice');
  const moved = applyMediaSet(edited.media, { name: 'voice', source: { provider: 'acme', baseUrl: 'https://elsewhere.example', kinds: ['speech'] } });
  assert.equal(moved.media.sources.voice!.apiKey, undefined, 'a key does not follow its source to another address');
  assert.equal(moved.media.default?.image, undefined, 'a kind it no longer answers is no longer its default');
  assert.throws(() => applyMediaSet(start, { name: 'x', source: { provider: 'acme', command: ['a'], kinds: ['speech'] } as MediaSourceConfig }), /exactly one|provider|command/);
  assert.throws(() => applyMediaSet(start, { name: '../x', source: { provider: 'acme', kinds: ['speech'] } }), /name/);
  assert.throws(() => applyMediaSet(added.media, { name: 'voice', makeDefault: ['transcript'] }), /does not answer transcript/);
  const view = mediaSourceView('voice', edited.media.sources.voice!, {});
  assert.equal(view.keyHint, 'cdef');
  assert.ok(!JSON.stringify(view).includes('SECRET'));
  const fromEnv = mediaSourceView('e', { provider: 'acme', kinds: ['image'], apiKey: '${TEST_MEDIA_KEY}' }, { TEST_MEDIA_KEY: 'x' });
  assert.deepEqual(fromEnv.keyEnv, { name: 'TEST_MEDIA_KEY', set: true });
  const removed = removeMediaSource(edited.media, 'voice')!;
  assert.deepEqual(removed.default ?? {}, {});
});

test('media config shares models.json with the model sources and keeps them', () => {
  const file = join(tempDir(), 'models.json');
  writeModels({ default: 'm', providers: { m: { kind: 'openai', models: { default: 'x' } } } }, file);
  writeMedia({ sources: { s: fixture() }, default: { speech: 's' }, limits: { image: 3 } }, file);
  const models = readModels(file);
  assert.equal(models.default, 'm');
  assert.ok(models.providers.m);
  assert.equal(readMedia(file).default?.speech, 's');
  assert.equal(readMedia(file).limits?.image, 3);
  // A default naming no source of the kind, and a bad entry, are left out as read.
  writeFileSync(file, JSON.stringify({ providers: {}, media: { sources: { s: fixture({ kinds: ['speech'] }), bad: { kinds: [] } }, default: { image: 's', speech: 'nope' } } }));
  const read = readMedia(file);
  assert.deepEqual(Object.keys(read.sources), ['s']);
  assert.equal(read.default, undefined);
  void TEST_HOME;
});

test('no source for a kind: no_source, saying where to set one up', async () => {
  const s = setup({ sources: { other: fixture({ kinds: ['image'] }) }, default: { image: 'other' } });
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Hello.' }] }), (error: MediaFailure) => {
    assert.equal(error.code, 'no_source');
    assert.match(error.fix ?? '', /Settings → Models|open-artifacts media add/);
    return true;
  });
  const offers = await s.media.offers('art_media_test');
  assert.equal(offers.speech, null);
  assert.equal(offers.transcript, null);
  assert.equal(offers.image?.name, 'other');
  assert.equal(offers.image?.image?.maxCount, 2);
  assert.match(offers.setup, /Settings/);
  // A source of the kind that is not its default is named, not used.
  const t = setup({ sources: { spare: fixture() } , default: {} });
  await assert.rejects(t.media.call(t.context(), { kind: 'speech', lines: [{ text: 'Hi.' }] }), (error: MediaFailure) => error.code === 'no_source' && /spare/.test(error.fix ?? ''));
});

test('the kind\'s default source answers; it gets only its own options; the files are measured and kept', async () => {
  const dir = tempDir();
  const dumpA = join(dir, 'a.json');
  const dumpB = join(dir, 'b.json');
  const s = setup({ sources: { a: fixture({ options: { dump: dumpA } }), b: fixture({ options: { dump: dumpB }, label: 'Bee' }) }, default: { speech: 'b' } });
  const result = (await s.media.call(s.context(), {
    kind: 'speech',
    lines: [{ text: 'The furnace is lit.' }, { text: 'Dawn comes.', say: 'Dawn comes slowly.' }],
    voice: 'v2',
    timestamps: 'prefer',
    options: { b: { pace: 1.1 }, a: { pace: 9 } },
  })) as SpeechResult;
  assert.equal(existsSync(dumpA), false, 'the other source never ran');
  const dumped = JSON.parse(readFileSync(dumpB, 'utf8'));
  // `describe` ran first, then `run`: the last dump is the run.
  assert.equal(dumped.verb, 'run');
  assert.deepEqual(dumped.message.options, { pace: 1.1 });
  assert.equal(dumped.message.request.options, undefined);
  assert.equal(result.clips.length, 2);
  assert.deepEqual(result.clips.map((c) => c.n), [1, 2]);
  for (const clip of result.clips) {
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(clip.dur, 1);
    assert.equal(clip.mime, 'audio/wav');
  }
  assert.deepEqual(result.clips[1]!.words?.map((w) => w.text), ['Dawn', 'comes', 'slowly.']);
  assert.equal(result.voice, 'v2');
  assert.equal(result.model, 'fixture-tts');
  s.usage.settle(true);
  const records = readFileSync(s.usage.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const record = records.at(-1);
  assert.equal(record.kind, 'speech');
  assert.equal(record.provider, 'b');
  assert.equal(record.code, 'ok');
  assert.deepEqual(record.units, { chars: 'The furnace is lit.'.length + 'Dawn comes slowly.'.length, seconds: 2 });
  const raw = readFileSync(s.usage.file, 'utf8');
  assert.ok(!raw.includes('furnace') && !raw.includes('Dawn'), 'no text in the usage records');
});

test('what the source cannot do: a requirement is refused before it runs, a preference is dropped', async () => {
  const dir = tempDir();
  const dump = join(dir, 'd.json');
  const s = setup({ sources: { plain: fixture({ options: { words: false, dump } }) }, default: { speech: 'plain', image: 'plain' } });
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Hi.' }], timestamps: 'require' }), (error: MediaFailure) => error.code === 'unsupported' && /word times/.test(error.message));
  assert.equal(JSON.parse(readFileSync(dump, 'utf8')).verb, 'describe', 'run never started');
  const preferred = (await s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Hi there.' }], timestamps: 'prefer' })) as SpeechResult;
  assert.equal(JSON.parse(readFileSync(dump, 'utf8')).message.request.timestamps, 'none');
  assert.equal(preferred.clips[0]!.words, undefined);
  await assert.rejects(s.media.call(s.context(), { kind: 'image', prompt: 'A lighthouse', count: 3 }), (error: MediaFailure) => error.code === 'unsupported' && /at most 2/.test(error.message));
  await assert.rejects(s.media.call(s.context(), { kind: 'image', prompt: 'A lighthouse', background: 'transparent' }), (error: MediaFailure) => error.code === 'unsupported');
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [] }), (error: MediaFailure) => error.code === 'invalid_request');
});

test('a PNG saved as a JPEG is handed to the upload action as a PNG', async () => {
  const s = setup({ sources: { f: fixture({ options: { fixture: 'misnamed-png' } }) }, default: { image: 'f' } });
  const store = s.context().store;
  const context = s.context({
    store: async (made) => {
      assert.match(made.path, /\.png$/);
      assert.equal(made.name, 'image-1.png');
      assert.equal(made.mime, 'image/png');
      return store(made);
    },
  });
  const result = await s.media.run(context, { kind: 'image', prompt: 'A grey square' }) as ImageResult;
  assert.equal(result.images[0]!.mime, 'image/png');
});

test('pictures and transcripts: inputs by name, sizes and seconds measured here', async () => {
  const dir = tempDir();
  const dump = join(dir, 'd.json');
  const s = setup({ sources: { f: fixture({ options: { dump } }) }, default: { image: 'f', transcript: 'f' } });
  const reference = join(dir, 'ref.png');
  // A 64×64 picture made by the fixture first, then used as a reference.
  const first = (await s.media.call(s.context(), { kind: 'image', prompt: 'A grey square', aspect: '16:9', count: 2 })) as ImageResult;
  assert.equal(first.images.length, 2);
  assert.deepEqual([first.images[0]!.w, first.images[0]!.h], [160, 90]);
  assert.equal(first.revisedPrompt, 'A grey square (as drawn)');
  const stored = (await import('node:fs')).readdirSync(s.stored).find((name) => name.endsWith('image-1.png'))!;
  copyFileSync(join(s.stored, stored), reference);
  await s.media.call(s.context(), { kind: 'image', prompt: 'Like this', references: [reference] });
  const run = JSON.parse(readFileSync(dump, 'utf8')).message;
  assert.deepEqual(run.request.references, ['reference-1']);
  assert.equal(run.inputs[0].path, reference);
  const audio = join(dir, 'talk.wav');
  writeFileSync(audio, silentWav(2.5));
  const heard = (await s.media.call(s.context(), { kind: 'transcript', audio, granularity: 'segment' })) as TranscriptResult;
  assert.equal(heard.dur, 2.5);
  assert.match(heard.text, /fixture transcript/);
  assert.equal(heard.segments[0]!.words, undefined, 'segment granularity carries no words');
  assert.equal(JSON.parse(readFileSync(dump, 'utf8')).message.request.audio, 'audio');
});

test('the hourly limit per artifact and kind', async () => {
  const s = setup({ sources: { f: fixture() }, default: { speech: 'f', image: 'f' }, limits: { speech: 1 } });
  await s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'One.' }] });
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Two.' }] }), (error: MediaFailure) => error.code === 'rate_limited' && /speech calls/.test(error.message));
  // Another kind, and another artifact, have their own hour.
  await s.media.call(s.context(), { kind: 'image', prompt: 'Fine' });
  await s.media.call(s.context({ artifactId: 'art_other' }), { kind: 'speech', lines: [{ text: 'Mine.' }] });
  const offers = await s.media.offers('art_media_test');
  assert.deepEqual(offers.speech?.hour, { calls: 1, limit: 1 });
  // Model calls count none of these.
  assert.equal(s.usage.counter().count('art_media_test', 0), 0);
  assert.equal(s.usage.counter('speech').count('art_media_test', 0), 1);
  const summary = s.usage.summary(() => ({ calls: 0, limit: 0 }), 'art_media_test')[0]!;
  assert.equal(summary.total.calls, 0);
  assert.equal(summary.media?.total.speech?.calls, 1);
  assert.equal(summary.media?.total.image?.images, 1);
  assert.deepEqual(s.usageChanges, ['art_media_test', 'art_media_test', 'art_other'], 'only calls that reached a source refresh the matching artifact');
});

test('a source over its time limit is stopped; a cancel stops it too', async () => {
  const s = setup({ sources: { slow: fixture({ options: { fixture: 'slow' }, timeoutMs: 1500 }) }, default: { speech: 'slow' } });
  const started = Date.now();
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Late.' }] }), (error: MediaFailure) => error.code === 'upstream_error' && /longer than/.test(error.message));
  assert.ok(Date.now() - started < 15_000, 'stopped at its limit, not after the 30 s it would take');
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  await assert.rejects(s.media.call(s.context({ signal: controller.signal }), { kind: 'speech', lines: [{ text: 'Never.' }] }), (error: MediaFailure) => error.code === 'cancelled');
});

test('all kinds share one description budget, asking each source once and retaining quicker answers', async (t) => {
  const s = setup({ sources: { slow: fixture(), quick: fixture() }, default: { speech: 'slow', transcript: 'slow', image: 'quick' } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const starts: string[] = [];
  t.mock.method(s.media, 'describe', async (name: string) => {
    starts.push(name);
    if (name === 'slow') return new Promise<never>(() => {});
    return { label: 'Painter', kinds: ['image'], image: { maxCount: 2 } };
  });
  const pending = s.media.offers(null, { waitMs: 3000, install: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(starts, ['slow', 'quick']);
  t.mock.timers.tick(3000);
  await new Promise((resolve) => setImmediate(resolve));
  const offers = await Promise.race([pending, Promise.resolve(null)]);
  assert.ok(offers, 'one deadline for the entire answer');
  assert.equal(offers.speech?.available, true);
  assert.equal(offers.transcript?.available, true);
  assert.equal(offers.image?.image?.maxCount, 2);
  assert.deepEqual(starts, ['slow', 'quick']);
});

test('a source that describes only some of its configured kinds is unavailable for the others', async (t) => {
  const s = setup({ sources: { p: fixture() }, default: { image: 'p', speech: 'p' } });
  const describe = t.mock.method(s.media, 'describe', async () => ({ label: 'Painter', kinds: ['image'] }));
  const offers = await s.media.offers(null);
  assert.equal(offers.image?.available, true);
  assert.equal(offers.speech?.available, false);
  assert.match(offers.speech?.reason ?? '', /Painter does not answer speech/);
  assert.equal(describe.mock.callCount(), 1);
});

test('a slow call answers {task, pending} and ends as a task of the artifact\'s type', async () => {
  const s = setup({ sources: { p: fixture({ options: { fixture: 'pause' } }) }, default: { speech: 'p' } }, { answerWaitMs: 50 });
  const answer = (await s.media.call(s.context({ onSuccess: () => 'Kept in the folder.' }), { kind: 'speech', lines: [{ text: 'Later.' }] })) as { task: string; pending: boolean };
  assert.equal(answer.pending, true);
  assert.match(answer.task, /^media-/);
  for (let i = 0; i < 100 && !s.ended.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.ended.length, 1);
  assert.equal(s.ended[0]!.typeId, 'motion');
  assert.equal(s.ended[0]!.body.task, answer.task);
  const result = s.ended[0]!.body.result as SpeechResult & { note: string };
  assert.equal(result.note, 'Kept in the folder.');
  assert.equal(result.clips.length, 1);
});

test('the key goes in its variable only, never to the agent, the log or the usage records; the environment is a short list', async () => {
  const dir = tempDir();
  const dump = join(dir, 'd.json');
  const s = setup({ sources: { k: fixture({ apiKey: KEY, options: { dump } }), echo: fixture({ apiKey: KEY, options: { fixture: 'echo-key' } }) }, default: { speech: 'k', image: 'echo' } });
  await s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Keyed.' }] });
  const seen = JSON.parse(readFileSync(dump, 'utf8'));
  assert.equal(seen.hasKey, true);
  assert.ok(seen.env.includes('OPEN_ARTIFACTS_MEDIA_KEY'));
  assert.ok(!seen.env.includes('TEST_UNRELATED_SECRET'), 'nothing of the daemon\'s environment beyond the list');
  assert.ok(!JSON.stringify(seen.message).includes(KEY), 'the key is not on standard input');
  assert.notEqual(seen.cwd, process.cwd(), 'it runs in a folder of its own');
  let failure: MediaFailure | undefined;
  await s.media.call(s.context(), { kind: 'image', prompt: 'Leaky' }).catch((error: MediaFailure) => (failure = error));
  assert.ok(failure);
  assert.ok(!failure!.message.includes(KEY) && !failure!.message.includes('SECRET-0123'), failure!.message);
  assert.ok(!s.logs.join('\n').includes(KEY) && !s.logs.join('\n').includes('SECRET-0123'), 'the log never has the key');
  s.usage.settle(true);
  assert.ok(!readFileSync(s.usage.file, 'utf8').includes('SECRET'), 'no key in the usage records');
  const offers = await s.media.offers('art_media_test');
  assert.ok(!JSON.stringify(offers).includes('SECRET'));
  const list = await s.media.list();
  assert.ok(!JSON.stringify(list).includes('SECRET'));
});

test('a file outside the source\'s folder, or no answer at all, is a failure', async () => {
  const s = setup({ sources: { o: fixture({ options: { fixture: 'outside' } }), n: fixture({ options: { fixture: 'nothing' } }) }, default: { speech: 'o', image: 'n' } });
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Out.' }] }), (error: MediaFailure) => error.code === 'upstream_error' && /outside its folder/.test(error.message));
  await assert.rejects(s.media.call(s.context(), { kind: 'image', prompt: 'Nothing' }), (error: MediaFailure) => error.code === 'upstream_error' && /without an answer/.test(error.message));
});

test('a command cannot return a file through a link outside its run folder', async () => {
  const folder = tempDir();
  writeFileSync(join(folder, 'talk.wav'), silentWav(1));
  const s = setup({ sources: { p: fixture({ options: { fixture: 'link', folder } }) }, default: { speech: 'p' } });
  await assert.rejects(s.media.call(s.context(), { kind: 'speech', lines: [{ text: 'Hello.' }] }), /outside its folder/);
  assert.equal(existsSync(s.stored), false);
});

test('a transcript preserves UTF-8 across writes to standard output, even without a final newline', async () => {
  const audio = join(tempDir(), 'talk.wav');
  writeFileSync(audio, silentWav(1));
  const s = setup({ sources: { p: fixture({ options: { fixture: 'split-text', segments: false } }) }, default: { transcript: 'p' } });
  const heard = await s.media.run(s.context(), { kind: 'transcript', audio }) as TranscriptResult;
  assert.equal(heard.text, '你好，世界！');
  assert.deepEqual(heard.segments, [{ start: 0, end: 1, text: heard.text }]);
});

test('a key echoed in a description or successful command result stays out of offers, answers and usage', async () => {
  const s = setup({ sources: { p: fixture({ apiKey: KEY, options: { fixture: 'echo-result' } }) }, default: { speech: 'p' } });
  const offers = await s.media.offers(null);
  const result = await s.media.run(s.context(), { kind: 'speech', lines: [{ text: 'Hello.' }] });
  s.usage.settle(true);
  assert.equal(offers.speech?.source, 'Fixture [key]');
  assert.equal(result.model, 'TTS [key]');
  assert.ok(!readFileSync(s.usage.file, 'utf8').includes(KEY));
});

test('Settings routes: list, set, test and describe a source; nothing in them carries the key', async () => {
  const s = setup({ sources: {} }, { env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot } });
  const empty = await s.media.list();
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.kinds.every((k) => k.source === null), true);
  const { list, said } = await s.media.set({ name: 'mine', source: fixture({ apiKey: KEY }) });
  assert.equal(list.default.speech, 'mine');
  assert.ok(said.some((line) => /added the media source mine/.test(line)));
  assert.ok(!JSON.stringify(list).includes('SECRET'));
  const described = await s.media.describeSource({ name: 'mine' });
  assert.equal(described.ok, true);
  assert.equal(described.description?.speech?.voices?.[0]?.id, 'v1');
  const spoke = await s.media.test({ name: 'mine', kind: 'speech' });
  assert.equal(spoke.ok, true, spoke.message);
  assert.match(spoke.audio ?? '', /^data:audio\/wav;base64,/);
  assert.equal(spoke.dur, 1);
  const drew = await s.media.test({ name: 'mine', kind: 'image' });
  assert.match(drew.image ?? '', /^data:image\/png;base64,/);
  const heard = await s.media.test({ name: 'mine', kind: 'transcript' });
  assert.equal(heard.ok, true);
  const unsaved = await s.media.test({ source: fixture({ options: { fixture: 'refuse-key' } }), kind: 'speech' });
  assert.equal(unsaved.ok, false);
  assert.match(unsaved.message, /refused the key/);
  await s.media.set({ unsetDefault: ['speech'] });
  assert.equal((await s.media.list()).default.speech, undefined);
  await s.media.remove({ name: 'mine' });
  assert.deepEqual((await s.media.list()).sources, []);
});

test('usage: media records are folded by kind with their units summed, and stay out of the model totals', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const day = 86_400_000;
  const records: SampleUsageRecord[] = [];
  for (let i = 0; i < 60; i++) {
    const at = new Date(now - (i % 6) * day - i * 1000).toISOString();
    records.push({ at, artifactId: 'art_u', provider: 'v', tokens: 'exact', ms: 10, code: 'ok', rounds: 0, kind: 'speech', units: { chars: 10, seconds: 1.5 } });
    records.push({ at, artifactId: 'art_u', provider: 'p', tokens: 'exact', ms: 10, code: 'ok', rounds: 0, kind: 'image', units: { images: 2 } });
    records.push({ at, artifactId: 'art_u', provider: 'm', model: 'x', tokens: 'exact', ms: 10, code: 'ok', rounds: 1, input: 5, output: 5 });
  }
  const folded = compactUsage(records, now, { maxRecords: 40 });
  assert.ok(folded.length < records.length / 2, `folded to ${folded.length}`);
  assert.ok(folded.some((r) => r.kind === 'speech' && (r.units?.seconds ?? 0) > 1.5), 'a folded speech line sums its seconds');
  const book = (list: SampleUsageRecord[]) =>
    new (class extends UsageBook {
      protected override load(): SampleUsageRecord[] {
        return list;
      }
    })({ now: () => now });
  const [a] = book(folded).summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  const [b] = book(records).summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  assert.deepEqual(a!.media?.total, b!.media?.total);
  assert.equal(b!.media?.total.speech?.calls, 60);
  assert.equal(b!.media?.total.speech?.seconds, 90);
  assert.equal(b!.media?.total.image?.images, 120);
  assert.equal(b!.total.calls, 60, 'the model totals count model calls only');
  assert.deepEqual([a!.total.calls, a!.total.input], [b!.total.calls, b!.total.input]);
});

test('doctor: each kind\'s source by name, a key variable that is not set, and nothing run', async () => {
  const { DOCTOR_CHECKS } = await import('../src/doctor-checks.ts');
  const check = DOCTOR_CHECKS.find((c) => c.id === 'media')!;
  const dir = tempDir();
  const dump = join(dir, 'ran.json');
  const file = join(dir, 'models.json');
  writeModels({ providers: {}, media: { sources: { s: fixture({ kinds: ['speech'], apiKey: '${TEST_MEDIA_DOCTOR_KEY}', options: { dump } }), i: fixture({ kinds: ['image'] }) }, default: { speech: 's', image: 'i' } } }, file);
  const saved = process.env.OPEN_ARTIFACTS_MODELS;
  process.env.OPEN_ARTIFACTS_MODELS = file;
  delete process.env.TEST_MEDIA_DOCTOR_KEY;
  try {
    const found = [check.run({} as never)].flat() as Array<{ status: string; message: string; fix?: string }>;
    const speech = found.find((f) => f.message.startsWith('speech:'))!;
    assert.equal(speech.status, 'warn');
    assert.match(speech.message, /TEST_MEDIA_DOCTOR_KEY/);
    assert.match(speech.fix ?? '', /Settings > Models/);
    assert.match(found.find((f) => f.message.startsWith('transcript:'))!.message, /no source/);
    assert.equal(found.find((f) => f.message.startsWith('image:'))!.status, 'ok');
    assert.equal(existsSync(dump), false, 'doctor runs no source');
  } finally {
    if (saved === undefined) delete process.env.OPEN_ARTIFACTS_MODELS;
    else process.env.OPEN_ARTIFACTS_MODELS = saved;
  }
});

test('the status section: a line per kind, the type\'s own kinds first, nothing set up in one line, no key or address', async () => {
  const none = { setup: 'x', speech: null, transcript: null, image: null, music: null, sfx: null, video: null } as unknown as MediaOffers;
  const empty = mediaStatusText(none);
  assert.equal(empty.split('\n')[0], '# What you can generate into this artifact');
  assert.match(empty, /^- speech: not set up\. The person can add a source in Settings → Models\.$/m);
  assert.deepEqual(mediaStatusOrder(['image', 'speech']), ['image', 'speech', 'transcript', 'music', 'sfx', 'video']);
  assert.deepEqual(mediaStatusOrder(['video', 'music']), ['video', 'music', 'speech', 'transcript', 'image', 'sfx']);
  assert.match(mediaStatusText(none, { for: 'type' }), /^# What an artifact of this type can generate\nOnce one exists:/);

  const s = setup({ sources: { f: fixture({ apiKey: KEY }), broken: fixture({ kinds: ['image'], options: { fixture: 'nothing' } }) }, default: { speech: 'f', transcript: 'f', image: 'f' }, limits: { image: 1 } });
  const offers = await s.media.offers('art_status', { waitMs: 5000, install: false });
  const text = mediaStatusText(offers, { order: ['image'] });
  assert.equal(
    text.split('\n')[1],
    'Artifact {action: "call", url, name: "media", args} with args one of {kind: "image", prompt, aspect?, count?, references?} · {kind: "speech", lines: [{text}], voice?} · {kind: "transcript", audio: "/_blob/<id>"}; the files come back as the artifact\'s uploads.',
  );
  assert.match(empty.split('\n')[1], /args: \{kind, …\}\} once a source is set up\.$/);
  // Line 2 is the general advice on the agent's own tools (these offers say nothing of an app: every kind is `either`).
  assert.match(text.split('\n')[2]!, /^If your app has its own tool for image, speech, transcript, music, sfx or video /);
  const lines = text.split('\n').slice(3);
  assert.deepEqual(lines, [
    '- image: Fixture. Up to 2 a call; 1:1, 16:9; takes reference pictures.',
    '- speech: Fixture. Voice "Fixture voice" unless you name another (1 more); word timings; takes a speaking style.',
    '- transcript: Fixture. word timings; languages en.',
    '- music: not set up. The person can add a source in Settings → Models.',
    '- sfx: not set up. The person can add a source in Settings → Models.',
    '- video: not set up. The person can add a source in Settings → Models.',
  ]);
  await s.media.call(s.context({ artifactId: 'art_status' }), { kind: 'image', prompt: 'One' });
  const used = mediaStatusText(await s.media.offers('art_status', { waitMs: 5000 }), {});
  assert.match(used, /^- image: Fixture\. .*none left this hour \(1 an hour\)\.$/m);
  assert.ok(!text.includes('SECRET') && !text.includes(FIXTURE) && !/https?:/.test(text), text);
  // A key from a variable that is not set: named, not available, and nothing run.
  const t = setup({ sources: { v: fixture({ kinds: ['speech'], apiKey: '${TEST_MEDIA_UNSET_KEY}' }) }, default: { speech: 'v' } });
  const missing = await t.media.offers(null, { waitMs: 5000 });
  assert.equal(missing.speech?.available, false);
  assert.match(mediaStatusLine('speech', missing.speech), /^- speech: v, not available now\. The person can check it in Settings → Models\.$/);
  // A transcript source's timings, as it describes them: words, sentences only, or the text alone.
  const transcriptOffer = (transcript: object) => ({ source: 'T', name: 's', available: true, remote: true, hour: { calls: 0, limit: 0 }, transcript }) as Parameters<typeof mediaStatusLine>[1];
  assert.equal(mediaStatusLine('transcript', transcriptOffer({ words: true, segments: true })), '- transcript: T. word timings.');
  assert.equal(mediaStatusLine('transcript', transcriptOffer({ words: false })), '- transcript: T. sentence timings only.');
  assert.equal(mediaStatusLine('transcript', transcriptOffer({ words: false, segments: false })), '- transcript: T. text only, no timings.');
});

test('the status section by app and preference: own tool first, the general advice, a pinned source, no source', async () => {
  const codex = { name: 'codex', title: 'Codex', kinds: ['image' as const] };
  const s = setup({ sources: { f: fixture() }, default: { speech: 'f', transcript: 'f', image: 'f' } });
  const IMAGE = 'Up to 2 a call; 1:1, 16:9; takes reference pictures.';
  const PROVENANCE = 'adding provenance: {kind, app: true, request: {prompt} or {text}}';

  // The app says its agent makes pictures itself (its profile's agentMedia), the person did not pin their source: its
  // own tool first, the source as the fallback; the other kinds get the general advice.
  let offers = await s.media.offers('art_own', { waitMs: 5000, install: false, agent: codex });
  assert.deepEqual(offers.first, { speech: 'either', transcript: 'either', image: 'app', music: 'either', sfx: 'either', video: 'either' });
  assert.deepEqual(offers.app, codex);
  assert.deepEqual(offers.prefer, { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' });
  assert.equal(offers.image?.name, 'f', 'the source is still listed, for what the own tool cannot do');
  let lines = mediaStatusText(offers, { order: ['image'] }).split('\n');
  assert.equal(lines[2], `If your app has its own tool for speech, transcript, music, sfx or video (built into the app, not an API billed per call), use it first and store the file with upload, ${PROVENANCE}; else call media.`);
  assert.equal(
    lines[3],
    `- image: your own image tool first (Codex has it built in: no extra cost to the person), then upload the file. Call media only for what it cannot do (reference pictures, a transparent background), when it fails or its quota is spent: Fixture. ${IMAGE}`,
  );
  assert.match(lines[4]!, /^- speech: Fixture\. Voice "Fixture voice"/);

  // Not declared (another app, or none known): the general advice names every kind, and the lines are the sources'.
  offers = await s.media.offers('art_own', { waitMs: 5000, install: false, agent: null });
  assert.deepEqual(offers.first, { speech: 'either', transcript: 'either', image: 'either', music: 'either', sfx: 'either', video: 'either' });
  assert.equal(offers.app, undefined);
  lines = mediaStatusText(offers, { order: ['image'] }).split('\n');
  assert.equal(lines[2], `If your app has its own tool for image, speech, transcript, music, sfx or video (built into the app, not an API billed per call), use it first and store the file with upload, ${PROVENANCE}; else call media.`);
  assert.equal(lines[3], `- image: Fixture. ${IMAGE}`);
  // A page's answer (no agent) says nothing of what comes first; its section, were it shown, gives the general advice.
  const page = await s.media.offers('art_own', { waitMs: 5000, install: false });
  assert.equal(page.first, undefined);
  assert.deepEqual(page.prefer, { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' });

  // The person pins pictures to their source: the source always, for this app too; nothing about its own tool.
  const pinned = setup({ sources: { f: fixture() }, default: { speech: 'f', transcript: 'f', image: 'f' }, prefer: { image: 'source' } });
  offers = await pinned.media.offers('art_pin', { waitMs: 5000, install: false, agent: codex });
  assert.deepEqual(offers.first, { speech: 'either', transcript: 'either', image: 'source', music: 'either', sfx: 'either', video: 'either' });
  assert.deepEqual(offers.prefer, { speech: 'app', transcript: 'app', image: 'source', music: 'app', sfx: 'app', video: 'app' });
  lines = mediaStatusText(offers, { order: ['image'] }).split('\n');
  assert.equal(lines[2], `If your app has its own tool for speech, transcript, music, sfx or video (built into the app, not an API billed per call), use it first and store the file with upload, ${PROVENANCE}; else call media.`);
  assert.equal(lines[3], `- image: always Fixture (the person wants every picture from it, not from your own tool). ${IMAGE}`);
  // Every kind pinned: no sentence about own tools at all.
  const all = setup({ sources: { f: fixture() }, default: { speech: 'f', transcript: 'f', image: 'f' }, prefer: { speech: 'source', transcript: 'source', image: 'source' } });
  const allLines = mediaStatusText(await all.media.offers('art_all', { waitMs: 5000, install: false, agent: codex }), { order: ['image'] }).split('\n');
  // The kinds left open (no source, nothing said of the app) keep the general advice.
  assert.match(allLines[2]!, /^If your app has its own tool for music, sfx or video /);
  assert.match(allLines[3]!, /^- image: always Fixture /);
  assert.match(allLines[4]!, /^- speech: always Fixture \(the person wants every voice-over from it, not from your own tool\)\. Voice/);
  assert.match(allLines[5]!, /^- transcript: always Fixture \(the person wants every transcript from it/);

  // No source set up: the app's own tool alone, said as it is; pinned with no source is the same (nothing to pin to).
  const none = setup({ sources: {}, prefer: { image: 'source' } });
  offers = await none.media.offers('art_none', { waitMs: 5000, install: false, agent: codex });
  assert.equal(offers.image, null);
  assert.deepEqual(offers.first, { speech: 'either', transcript: 'either', image: 'app', music: 'either', sfx: 'either', video: 'either' });
  lines = mediaStatusText(offers, { order: ['image'] }).split('\n');
  assert.equal(lines[3], '- image: your own image tool first (Codex has it built in: no extra cost to the person), then upload the file. No source is set up to fall back on.');
  assert.equal(lines[4], '- speech: not set up. The person can add a source in Settings → Models.');
  // Only kinds the app makes: the sentence is how the file goes in.
  const onlyOwn = {
    setup: 'x',
    speech: null,
    transcript: null,
    image: null,
    music: null,
    sfx: null,
    video: null,
    first: { speech: 'source', transcript: 'source', image: 'app', music: 'source', sfx: 'source', video: 'source' },
    app: codex,
  } as unknown as MediaOffers;
  assert.equal(mediaStatusText(onlyOwn, { order: ['image'] }).split('\n')[2], `Store a file your own tool made with upload, ${PROVENANCE}.`);
  // The fallback is not available now: said so.
  const broken = mediaStatusLine('image', { source: 'Gone', name: 'g', available: false, remote: true, hour: { calls: 0, limit: 30 } }, false, 'app', 'Codex');
  assert.equal(broken, '- image: your own image tool first (Codex has it built in: no extra cost to the person), then upload the file. The fallback, Gone, is not available now.');
  // Read before any artifact (a type's instructions, no session known): the same, worded for a type.
  const typeText = mediaStatusText(await s.media.offers(null, { waitMs: 5000, install: false, agent: null }), { for: 'type' });
  assert.match(typeText, /^# What an artifact of this type can generate\nOnce one exists: [^\n]+\nIf your app has its own tool for /);
});

test('the preference: set by kind, app written as no entry, kept by a remove, refused when malformed', () => {
  let media = applyMediaSet({ sources: { f: fixture() } }, { prefer: { image: 'source' } });
  assert.deepEqual(media.media.prefer, { image: 'source' });
  assert.deepEqual(media.said, ["made image always come from the person's source"]);
  media = applyMediaSet(media.media, { prefer: { speech: 'source', image: 'app' } });
  assert.deepEqual(media.media.prefer, { speech: 'source' });
  assert.deepEqual(media.said, ["made speech always come from the person's source", "let the agent app's own image come first again"]);
  assert.deepEqual(applyMediaSet(media.media, { prefer: { speech: 'source' } }).said, ['left the media preferences as they were ({"speech":"source"})']);
  const back = applyMediaSet(media.media, { prefer: { speech: 'app' } }).media;
  assert.equal(back.prefer, undefined, 'nothing pinned: no entry');
  assert.throws(() => applyMediaSet({ sources: {} }, { prefer: { image: 'always' as never } }), /prefer\.image: "app" .* or "source"/);
  assert.throws(() => applyMediaSet({ sources: {} }, { prefer: { hologram: 'source' } as never }), /prefer\.hologram: not a media kind/);
  assert.throws(() => applyMediaSet({ sources: {} }, { prefer: ['image'] as never }), /prefer: \{speech\?, transcript\?, image\?, music\?, sfx\?, video\?\}/);
  assert.deepEqual(removeMediaSource({ sources: { f: fixture() }, prefer: { image: 'source' } }, 'f')?.prefer, { image: 'source' });
  // Written alone, it is kept; read back, a value other than source is dropped.
  const dir = tempDir('open-artifacts-media-prefer-');
  const file = join(dir, 'models.json');
  writeMedia({ sources: {}, prefer: { image: 'source' } }, file);
  assert.deepEqual(readMedia(file).prefer, { image: 'source' });
  writeFileSync(file, JSON.stringify({ media: { sources: {}, prefer: { image: 'app', speech: 'nonsense', transcript: 'source' } } }));
  assert.deepEqual(readMedia(file).prefer, { transcript: 'source' });
});

test('an edit from Settings keeps what lists never show: options and timeout', () => {
  const start = applyMediaSet({ sources: {} }, { name: 'f', source: fixture({ options: { fixture: 'echo-key' }, timeoutMs: 5000 }) }).media;
  const edited = applyMediaSet(start, { name: 'f', source: { command: [process.execPath, FIXTURE], kinds: ['speech'], label: 'Renamed' } }).media;
  assert.deepEqual(edited.sources.f?.options, { fixture: 'echo-key' });
  assert.equal(edited.sources.f?.timeoutMs, 5000);
  assert.equal(edited.sources.f?.label, 'Renamed');
  const cleared = applyMediaSet(edited, { name: 'f', source: { command: [process.execPath, FIXTURE], kinds: ['speech'], options: {} } }).media;
  assert.deepEqual(cleared.sources.f?.options ?? {}, {}, 'options sent replace the old ones');
});

test('a command\'s ~/ is the home folder, in its program and its arguments, with no shell', () => {
  const home = join('/', 'home', 'pat');
  assert.deepEqual(programOf(['~/bin/speak', '--voices', '~/voices.json', 'a~/b'], home), { command: join(home, 'bin', 'speak'), args: ['--voices', join(home, 'voices.json'), 'a~/b'] });
  assert.equal(programOf(['node', '~/tool.mjs'], home).args[0], join(home, 'tool.mjs'));
  assert.equal(homeWord('~', home), home);
  assert.equal(homeWord('~pat/x', home), '~pat/x', 'another user\'s home is not guessed');
});
