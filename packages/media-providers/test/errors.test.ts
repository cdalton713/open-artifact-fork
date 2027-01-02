/**
 * How the command fails: the media error codes for a vendor's answers, the key never in what it writes (whole or a
 * piece), what a source cannot do refused before anything is sent, a speech call that keeps the lines that worked.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { commandRequest, errorOf, holdsKey, inputFile, KEY, resultOf, run, runBin, smallWav, startVendor, tempDir, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const openai = () => ({ provider: 'openai', baseUrl: `${vendor.url}/v1` });
const speech = (lines = 1) => ({ lines: Array.from({ length: lines }, (_, i) => ({ text: `Line ${i + 1}.` })) });

test('timestamps "require" on a source without word times is unsupported, and no request reaches the vendor', async () => {
  vendor.answer(() => ({ body: smallWav() }));
  const ran = await run(commandRequest('speech', { ...speech(), timestamps: 'require' }, openai()));
  assert.equal(ran.code, 1);
  assert.equal(ran.lines.length, 1);
  assert.equal(errorOf(ran).code, 'unsupported');
  assert.match(errorOf(ran).message, /word times/);
  assert.equal(vendor.seen.length, 0);
});

test('401: session_expired in fixed words; the key the vendor repeats is nowhere in stdout or stderr', async () => {
  vendor.answer(() => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${KEY}`, code: 'invalid_api_key' } } }));
  const ran = await run(commandRequest('speech', speech(3), openai()));
  assert.equal(ran.code, 1);
  assert.deepEqual(errorOf(ran), { code: 'session_expired', message: 'OpenAI refused the key. Check the key of this source in Settings → Models.' });
  assert.equal(vendor.seen.length, 1, 'a refused key stops the rest of the lines');
  assert.ok(!holdsKey(ran.stdout), ran.stdout);
  assert.ok(!holdsKey(ran.stderr), ran.stderr);
  // 403 the same.
  vendor.answer(() => ({ status: 403, body: { error: { message: 'Forbidden' } } }));
  assert.equal(errorOf(await run(commandRequest('image', { prompt: 'p' }, openai()))).code, 'session_expired');
});

test('a refused key after a line was made: that line is kept, the rest are not tried', async () => {
  let calls = 0;
  vendor.answer(() => (++calls === 1 ? { body: smallWav() } : { status: 401, body: { error: { message: 'no' } } }));
  const ran = await run(commandRequest('speech', speech(4), openai()));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.deepEqual(
    result.files.map((f: { n: number }) => f.n),
    [1],
  );
  assert.deepEqual(
    result.failed.map((f: { n: number; code: string }) => [f.n, f.code]),
    [
      [2, 'session_expired'],
      [3, 'session_expired'],
      [4, 'session_expired'],
    ],
  );
  assert.match(result.failed[1].message, /not tried/);
  assert.equal(vendor.seen.length, 2);
});

test('a line that fails is set aside; the others are recorded', async () => {
  let calls = 0;
  vendor.answer(() => (++calls === 2 ? { status: 500, body: { error: { message: 'The server had an error' } } } : { body: smallWav() }));
  const request = commandRequest('speech', speech(3), openai());
  const ran = await run(request);
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.deepEqual(
    result.files.map((f: { n: number }) => f.n),
    [1, 3],
  );
  assert.deepEqual(result.failed, [{ n: 2, code: 'upstream_error', message: 'OpenAI: The server had an error' }]);
  assert.deepEqual(readdirSync(request.outDir).sort(), ['line-1.wav', 'line-3.wav']);
  assert.equal(ran.lines.filter((line) => 'progress' in line).length, 3);
});

test('429 is rate_limited; 400 and 413 invalid_request; 404 and 5xx upstream_error', async () => {
  const cases: [number, string][] = [
    [429, 'rate_limited'],
    [400, 'invalid_request'],
    [413, 'invalid_request'],
    [422, 'invalid_request'],
    [404, 'upstream_error'],
    [503, 'upstream_error'],
  ];
  for (const [status, code] of cases) {
    vendor.answer(() => ({ status, body: { error: { message: `said ${status}` } } }));
    const ran = await run(commandRequest('image', { prompt: 'p' }, openai()));
    assert.equal(ran.code, 1);
    assert.deepEqual(errorOf(ran), { code, message: `OpenAI: said ${status}` }, `HTTP ${status}`);
  }
});

test('an error body that echoes the key, whole or cut short, has it taken out', async () => {
  vendor.answer(() => ({ status: 400, body: { error: { message: `Bad request for key ${KEY}; the key starts ${KEY.slice(0, 12)} and ends ${KEY.slice(-8)}` } } }));
  const ran = await run(commandRequest('image', { prompt: 'p' }, openai()));
  assert.equal(errorOf(ran).code, 'invalid_request');
  assert.match(errorOf(ran).message, /\[key\]/);
  assert.ok(!holdsKey(ran.stdout), ran.stdout);
  assert.ok(!holdsKey(ran.stderr), ran.stderr);
  // In a speech line's failure too.
  let calls = 0;
  vendor.answer(() => (++calls === 1 ? { body: smallWav() } : { status: 400, body: { detail: `voice not found for ${KEY}` } }));
  const spoken = await run(commandRequest('speech', speech(2), openai()));
  assert.equal(resultOf(spoken).failed[0].code, 'invalid_request');
  assert.ok(!holdsKey(spoken.stdout), spoken.stdout);
  assert.ok(!holdsKey(spoken.stderr), spoken.stderr);
});

test('a redirect is not followed (the key would go along)', async () => {
  vendor.answer(() => ({ status: 307, headers: { location: `${vendor.url}/elsewhere` } }));
  const ran = await run(commandRequest('image', { prompt: 'p' }, openai()));
  assert.equal(errorOf(ran).code, 'upstream_error');
  assert.match(errorOf(ran).message, /redirect/);
  assert.equal(vendor.seen.length, 1);
});

test('no key for a vendor that needs one: session_expired before anything is sent', async () => {
  // The vendor's own address (not this computer's): the run stops before any request.
  const ran = await run(commandRequest('image', { prompt: 'p' }, { provider: 'openai' }), { OPEN_ARTIFACTS_MEDIA_KEY: undefined });
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'session_expired');
  assert.match(errorOf(ran).message, /no key is set/);
  // A server on this computer needs none.
  vendor.answer(() => ({ body: smallWav() }));
  const local = await run(commandRequest('speech', speech(), openai()), { OPEN_ARTIFACTS_MEDIA_KEY: undefined });
  assert.equal(local.code, 0, local.stderr);
  assert.equal(vendor.seen[0]!.headers.authorization, undefined);
});

test('an unreachable vendor is upstream_error', async () => {
  const gone = await startVendor();
  await gone.close();
  const ran = await run(commandRequest('image', { prompt: 'p' }, { provider: 'openai', baseUrl: `${gone.url}/v1` }));
  assert.equal(errorOf(ran).code, 'upstream_error');
  assert.match(errorOf(ran).message, /could not be reached/);
});

test('requests the command cannot use are invalid_request; a kind the provider lacks is unsupported', async () => {
  vendor.answer(() => ({ body: smallWav() }));
  const good = commandRequest('speech', speech(), openai());
  const bad: [unknown, string][] = [
    [{ ...good, v: 2 }, 'invalid_request'],
    [{ ...good, outDir: 'relative/out' }, 'invalid_request'],
    [{ ...good, request: { kind: 'speech', lines: [] } }, 'invalid_request'],
    [{ ...good, request: { kind: 'image', prompt: 'p' } }, 'invalid_request'],
    [{ ...good, config: { provider: 'nobody' } }, 'invalid_request'],
    [{ ...good, config: { provider: 'openai', baseUrl: 'ftp://example.com' } }, 'invalid_request'],
    [commandRequest('transcript', { audio: 'audio' }, openai()), 'invalid_request'],
    [commandRequest('image', { prompt: 'p', references: ['reference-9'] }, openai(), { inputs: [{ name: 'reference-1', path: inputFile('r.png', new Uint8Array(4)), mime: 'image/png' }] }), 'invalid_request'],
    [commandRequest('speech', speech(), { provider: 'gemini', baseUrl: vendor.url }), 'unsupported'],
    [commandRequest('image', { prompt: 'p' }, { provider: 'elevenlabs', baseUrl: vendor.url }), 'unsupported'],
  ];
  for (const [request, code] of bad) {
    const ran = await run(request);
    assert.equal(ran.code, 1, JSON.stringify(request));
    assert.equal(errorOf(ran).code, code, `${JSON.stringify(request)} → ${JSON.stringify(errorOf(ran))}`);
  }
  assert.equal(vendor.seen.length, 0);
  const notJson = await runBin('run', '{not json');
  assert.equal(notJson.code, 1);
  assert.equal(errorOf(notJson).code, 'invalid_request');
  const empty = await runBin('run', '');
  assert.equal(empty.code, 1);
  assert.equal(errorOf(empty).code, 'invalid_request');
  const unknown = await runBin('speak', '');
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /usage/);
});

test('a recording larger than a call takes is invalid_request', async () => {
  vendor.answer(() => ({ body: { text: 'x' } }));
  const big = inputFile('big.wav', new Uint8Array(26 * 1024 * 1024));
  const ran = await run(commandRequest('transcript', { audio: 'audio' }, openai(), { inputs: [{ name: 'audio', path: big, mime: 'audio/wav' }], outDir: tempDir('out') }));
  assert.equal(errorOf(ran).code, 'invalid_request');
  assert.equal(vendor.seen.length, 0);
});
