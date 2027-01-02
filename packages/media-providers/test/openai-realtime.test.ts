/**
 * OpenAI speech through the Realtime API, the real command against a fake vendor's WebSocket side: one connection a
 * call, the session set up once, a response a line, PCM made into WAV, a line answered instead of read refused, and
 * the service's refusals as the gateway's codes. Plus what OpenAI itself is described as doing now.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { MediaSourceDescription } from '@openartifactsai/protocol';
import { realtimeFailure, realtimeUrl, saidAsWritten } from '../src/providers/openai-realtime.ts';
import { commandRequest, errorOf, holdsKey, KEY, resultOf, run, runBin, startVendor, type FakeVendor, type RealtimeHandler } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const MODEL = 'gpt-realtime-2.1-mini';
const config = (speech: Record<string, unknown> = {}) => ({ provider: 'openai', baseUrl: `${vendor.url}/v1`, speech: { model: MODEL, ...speech } });
/** 0.1 s of silence, 24 kHz mono 16-bit. */
const PCM = Buffer.alloc(4800);

/** A fake model that says what `said` makes of each line: its audio in two pieces, its transcript, then done. */
function reader(said: (line: string) => string = (line) => line, done: Record<string, unknown> = { status: 'completed' }): RealtimeHandler {
  return {
    event(event, send) {
      if (event.type === 'session.update') send({ type: 'session.updated', session: event.session });
      if (event.type !== 'response.create') return;
      const line = String(event.response?.instructions).split('<line>').pop()!.replace(/<\/line>$/, '');
      send({ type: 'response.created', response: { id: 'resp_1' } });
      send({ type: 'response.output_audio.delta', delta: PCM.subarray(0, 2400).toString('base64') });
      send({ type: 'rate_limits.updated', rate_limits: [] });
      send({ type: 'response.output_audio.delta', delta: PCM.subarray(2400).toString('base64') });
      send({ type: 'response.output_audio_transcript.done', transcript: said(line) });
      send({ type: 'response.done', response: done });
    },
  };
}

test('speech: one connection for the call, the session set once, a response a line, each line a 24 kHz WAV', async () => {
  vendor.realtime(reader());
  const request = commandRequest(
    'speech',
    { lines: [{ text: 'The furnace is lit.' }, { text: 'It is 5 a.m.', say: 'It is five in the morning.' }], instructions: 'calm and clear' },
    config(),
    { options: { audio: { output: { speed: 1.1 } } } },
  );
  const ran = await run(request);
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, MODEL);
  assert.equal(result.voice, 'marin', 'the realtime default voice');
  assert.equal(result.failed, undefined);
  assert.equal(result.files.length, 2);
  for (const file of result.files) {
    assert.equal(file.mime, 'audio/wav');
    const wav = readFileSync(file.path);
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 24_000, 'the sample rate');
    assert.equal(wav.length, 44 + PCM.length, 'both pieces of audio, in one file');
  }
  assert.equal(vendor.sockets.length, 1, 'one connection for both lines');
  const [socket] = vendor.sockets;
  assert.equal(socket!.url, `/v1/realtime?model=${MODEL}`);
  assert.equal(socket!.headers.authorization, `Bearer ${KEY}`, 'the key goes in the header, never the address');
  assert.deepEqual(
    socket!.events.map((e) => e.type),
    ['session.update', 'response.create', 'response.create'],
  );
  const session = socket!.events[0]!.session;
  assert.equal(session.type, 'realtime');
  assert.deepEqual(session.output_modalities, ['audio']);
  assert.deepEqual(session.audio.output, { speed: 1.1, format: { type: 'audio/pcm', rate: 24_000 }, voice: 'marin' });
  assert.match(session.instructions, /word for word/);
  assert.match(session.instructions, /Speaking style: calm and clear$/);
  const [first, second] = socket!.events.slice(1).map((e) => e.response);
  assert.equal(first.conversation, 'none', 'out of band: no conversation to grow');
  assert.deepEqual(first.output_modalities, ['audio']);
  assert.deepEqual(first.input, []);
  assert.match(first.instructions, /\n<line>The furnace is lit\.<\/line>$/);
  assert.match(second.instructions, /\n<line>It is five in the morning\.<\/line>$/, 'say is what the voice is sent');
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
});

test('speech: a custom voice goes by its id; a voice the realtime models do not have is refused before connecting', async () => {
  vendor.realtime(reader());
  const ran = await run(commandRequest('speech', { lines: [{ text: 'Hello.' }], voice: 'voice_abc123' }, config()));
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(vendor.sockets[0]!.events[0]!.session.audio.output.voice, { id: 'voice_abc123' });
  vendor.realtime(reader());
  const nova = await run(commandRequest('speech', { lines: [{ text: 'Hello.' }] }, config({ voice: 'nova' })));
  assert.equal(errorOf(nova).code, 'unsupported');
  assert.match(errorOf(nova).message, /has no voice "nova"\. Its voices: marin, cedar/);
  assert.equal(vendor.sockets.length, 0, 'nothing was sent');
});

test('speech: a line the model answers instead of reading fails; the other lines are kept', async () => {
  vendor.realtime(reader((line) => (line.startsWith('What') ? 'I am doing well, thank you so much for asking me that today!' : line)));
  const ran = await run(
    commandRequest('speech', { lines: [{ text: 'What time does the night train leave the station?' }, { text: 'The night train leaves at nine.' }] }, config()),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.deepEqual(
    result.files.map((f: { n: number }) => f.n),
    [2],
  );
  assert.equal(result.failed[0].n, 1);
  assert.equal(result.failed[0].code, 'upstream_error');
  assert.match(result.failed[0].message, /said something other than the line/);
});

test('speech: the service\'s refusals become the gateway\'s codes; a refused key stops the call in fixed words', async () => {
  // A key it refuses, said in an error event.
  vendor.realtime({
    event: (event, send) => {
      if (event.type === 'session.update') send({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_api_key', message: `Incorrect API key provided: ${KEY}` } });
    },
  });
  const refused = await run(commandRequest('speech', { lines: [{ text: 'One.' }, { text: 'Two.' }] }, config()));
  assert.equal(errorOf(refused).code, 'session_expired');
  assert.match(errorOf(refused).message, /refused the key/);
  assert.ok(!holdsKey(refused.stdout + refused.stderr));
  // A handshake it refuses: the model's own page says why (here, the key).
  vendor.realtime({ status: 401 });
  vendor.answer((request) => (request.url === `/v1/models/${MODEL}` ? { status: 401, body: { error: { message: 'Incorrect API key' } } } : { status: 404 }));
  const handshake = await run(commandRequest('speech', { lines: [{ text: 'One.' }] }, config()));
  assert.equal(errorOf(handshake).code, 'session_expired');
  assert.equal(vendor.seen[0]!.headers.authorization, `Bearer ${KEY}`);
  // A handshake refused while the model's page is there: no connection, in plain words.
  vendor.realtime({ status: 503 });
  vendor.answer(() => ({ body: { id: MODEL, object: 'model' } }));
  const down = await run(commandRequest('speech', { lines: [{ text: 'One.' }] }, config()));
  assert.equal(errorOf(down).code, 'upstream_error');
  assert.match(errorOf(down).message, /did not take a realtime connection at 127\.0\.0\.1/);
  // Too many calls, on a line.
  vendor.realtime({
    event: (event, send) => {
      if (event.type === 'session.update') send({ type: 'session.updated', session: {} });
      if (event.type === 'response.create') send({ type: 'error', error: { type: 'invalid_request_error', code: 'rate_limit_exceeded', message: 'Slow down.' } });
    },
  });
  assert.equal(errorOf(await run(commandRequest('speech', { lines: [{ text: 'One.' }] }, config()))).code, 'rate_limited');
  // A response stopped by its content filter, and one that failed.
  vendor.realtime(reader(undefined, { status: 'incomplete', status_details: { type: 'incomplete', reason: 'content_filter' } }));
  assert.equal(errorOf(await run(commandRequest('speech', { lines: [{ text: 'One.' }] }, config()))).code, 'refused');
  vendor.realtime(reader(undefined, { status: 'failed', status_details: { type: 'failed', error: { type: 'server_error', message: 'The server had an error.' } } }));
  const failed = await run(commandRequest('speech', { lines: [{ text: 'One.' }] }, config()));
  assert.equal(errorOf(failed).code, 'upstream_error');
  assert.match(errorOf(failed).message, /The server had an error/);
});

test('what the model said is checked leniently: the line\'s words, in any order, not much more', () => {
  assert.ok(saidAsWritten('The night train leaves at nine.', 'The night train leaves at nine.'));
  assert.ok(saidAsWritten('It leaves at 9 p.m. sharp from platform four.', 'It leaves at nine p.m. sharp from platform four.'), 'a number said as a word');
  assert.ok(saidAsWritten('夜车九点从四号站台出发。', '夜车九点从四号站台出发。'));
  assert.ok(saidAsWritten('Hello there.', 'Hi! How can I help you today?'), 'a short line is not judged');
  assert.ok(saidAsWritten('The night train leaves at nine.', undefined), 'no transcript, nothing to judge');
  assert.ok(!saidAsWritten('What time does the night train leave the station?', 'I am doing well, thank you so much for asking me that today!'));
  assert.ok(!saidAsWritten('夜车九点从四号站台出发。', 'Sure! Here is a translation: the night train leaves platform four at nine.'));
  assert.ok(!saidAsWritten('The night train leaves at nine.', `The night train leaves at nine. ${'And then it goes on and on about the history of trains. '.repeat(3)}`));
});

test('the Realtime address and its error words', () => {
  assert.equal(realtimeUrl('https://api.openai.com/v1', MODEL), `wss://api.openai.com/v1/realtime?model=${MODEL}`);
  assert.equal(realtimeUrl('http://127.0.0.1:8080/v1', 'gpt-realtime-2.1'), 'ws://127.0.0.1:8080/v1/realtime?model=gpt-realtime-2.1');
  assert.equal(realtimeFailure({ type: 'invalid_request_error', code: 'insufficient_quota', message: 'Quota.' }, 'OpenAI').code, 'rate_limited');
  assert.equal(realtimeFailure({ type: 'invalid_request_error', code: 'invalid_value', message: 'Bad voice.' }, 'OpenAI').code, 'invalid_request');
  assert.equal(realtimeFailure(undefined, 'OpenAI').message, 'OpenAI failed.');
});

const describe = async (config: unknown): Promise<MediaSourceDescription> => (await runBin('describe', JSON.stringify({ v: 1, config }))).lines[0] as unknown as MediaSourceDescription;

test('describe: OpenAI itself speaks through a realtime model and transcribes with gpt-transcribe, text alone', async () => {
  const own = await describe({ provider: 'openai' });
  assert.equal(own.remote, true);
  assert.deepEqual(own.speech?.models, ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1']);
  assert.equal(own.speech?.defaultVoice, 'marin');
  assert.deepEqual(
    own.speech?.voices?.map((v) => v.id),
    ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'],
  );
  assert.deepEqual(own.speech?.formats, ['wav']);
  assert.equal(own.speech?.instructions, true);
  assert.equal(own.speech?.timestamps, false);
  assert.deepEqual(own.transcript, { words: false, segments: false, models: ['gpt-transcribe', 'whisper-1'] });
  // whisper-1, chosen: sentence and word times (until it shuts down).
  const whisper = await describe({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', transcript: { model: 'whisper-1' } });
  assert.deepEqual(whisper.transcript, { words: true, segments: true, models: ['whisper-1', 'gpt-transcribe'] });
  // A model of the old speech API, chosen on OpenAI itself: asked at /audio/speech, with its voices.
  const old = await describe({ provider: 'openai', speech: { model: 'gpt-4o-mini-tts' } });
  assert.deepEqual(old.speech?.models, ['gpt-4o-mini-tts', 'gpt-realtime-2.1-mini', 'gpt-realtime-2.1']);
  assert.equal(old.speech?.defaultVoice, 'alloy');
  assert.equal(old.speech?.voices?.length, 13);
  // Another server copying OpenAI's API: /audio/speech and Whisper names.
  const other = await describe({ provider: 'openai', baseUrl: 'https://speech.example.com/v1' });
  assert.deepEqual(other.speech?.models, ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd']);
  assert.deepEqual(other.speech?.formats, ['wav', 'mp3']);
  assert.deepEqual(other.transcript, { words: true, segments: true, models: ['whisper-1'] });
});
