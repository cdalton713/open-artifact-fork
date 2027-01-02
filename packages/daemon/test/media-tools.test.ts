/**
 * A media source made of one tool of a connector, without a daemon: the files it may keep (a result's blocks, files
 * the tool wrote in the folder made for its call, `https` addresses) and those it may not (a path outside that folder,
 * a link out of it, an address of this computer or its network), speech once a line, the gateway around it (the stored
 * upload, the usage record without the text or the tool's arguments, a connector that is missing as the reason), only
 * the bound tool called (and the voices tool its mapping names), the doctor's words, and `models.json`'s checks;
 * music and sound effects in several calls (a clip that fails leaving the others), a long job waited for with the
 * one tool its mapping names, and the shipped mappings' arguments. The connector is a fake here; nothing reaches a
 * service.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  HARNESS_MCP_CALL_TIMEOUT_MS,
  MEDIA_TOOL_CALL_MAX_MS,
  MEDIA_TOOL_LENT_CALL_MAX_MS,
  type ImageResult,
  type MediaConfig,
  type MediaSourceConfig,
  type MediaToolMap,
  type MediaToolResultLike,
  type MusicResult,
  type SfxResult,
  type SpeechResult,
  type TranscriptResult,
} from '@openartifactsai/protocol';
import { MCP_CALL_TIMEOUT } from '@openartifactsai/server-sdk/connectors';
import { selfSignedCert } from '../../../e2e/lib/self-signed-cert.mjs';
import { MediaFailure } from '../src/media/command.ts';
import { applyMediaSet, mediaSourceView, remoteOf } from '../src/media/config.ts';
import { MediaService, silentWav, type MediaCallContext } from '../src/media/service.ts';
import { fetchToolFile, isPublicAddress, MediaFetchRefused, type MediaFetchOptions } from '../src/media/tool-fetch.ts';
import { describeToolSource, durationWords, runToolSource, toolSourceDoctor, toolSourceLentLimit, toolSourceWords, type MediaToolHost } from '../src/media/tool-source.ts';
import { sleepFor, waitForJob } from '../src/media/tool-wait.ts';
import { DOCTOR_CHECKS } from '../src/doctor-checks.ts';
import type { DoctorContext } from '../src/doctor.ts';
import { writeModels } from '../src/models/config.ts';
import { UsageLog } from '../src/models/usage.ts';

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const WAV = silentWav();

/** A local `https` server for `files.media.test`, answering by path, and the fetch options that reach it. */
async function fileServer(): Promise<{ server: Server; origin: string; fetch: MediaFetchOptions; hits: string[] }> {
  const { cert, key } = selfSignedCert(['files.media.test', 'inside.media.test']);
  const hits: string[] = [];
  const server = createServer({ cert, key }, (req, res) => {
    hits.push(req.url ?? '');
    const at = new URL(req.url ?? '/', 'https://files.media.test');
    if (at.pathname === '/a.wav') return res.writeHead(200, { 'content-type': 'audio/wav' }).end(WAV);
    if (at.pathname === '/a.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (at.pathname === '/inside') return res.writeHead(302, { location: `https://inside.media.test:${(server.address() as AddressInfo).port}/a.wav` }).end();
    if (at.pathname === '/loopback') return res.writeHead(302, { location: `https://127.0.0.1:${(server.address() as AddressInfo).port}/a.wav` }).end();
    if (at.pathname === '/loop') return res.writeHead(302, { location: '/loop' }).end();
    if (at.pathname === '/big') return res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(10_000) }).end(Buffer.alloc(10_000));
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const fetch: MediaFetchOptions = {
    ca: cert,
    // Both names are this computer; only files.media.test may be.
    resolve: async () => [{ address: '127.0.0.1', family: 4 }],
    allowPrivateHosts: ['files.media.test'],
  };
  return { server, origin: `https://files.media.test:${port}`, fetch, hits };
}

/** A fake connector: its tools answer what `answer` says; every call is noted. */
function fakeHost(answer: (tool: string, args: Record<string, unknown>) => MediaToolResultLike | Promise<MediaToolResultLike>, options: { problem?: string | null; tools?: string[] } = {}) {
  const calls: Array<{ server: string; tool: string; args: Record<string, unknown>; artifact?: string }> = [];
  const host: MediaToolHost = {
    problem: () => options.problem ?? null,
    tools: async () => ({ tools: (options.tools ?? ['say', 'draw', 'hear', 'voices']).map((name) => ({ name })) }),
    call: async (server, tool, args, call) => {
      calls.push({ server, tool, args, ...(call.artifact ? { artifact: call.artifact.id } : {}) });
      return answer(tool, args);
    },
    servers: async () => [],
  };
  return { host, calls };
}

const speechMap = (extra: Partial<MediaToolMap[string]> = {}): MediaToolMap => ({ speech: { args: { text: '{text}', voice: '{voice}', out: '{outDir}' }, ...extra } });
const toolSource = (map: MediaToolMap, kinds: MediaSourceConfig['kinds'] = ['speech'], extra: Partial<MediaSourceConfig> = {}): MediaSourceConfig => ({ kinds, tool: { server: 'studio', name: 'say' }, map, ...extra });

/** One call of a tool source, straight (no gateway): the files it left, and the run folder. */
async function runOnce(config: MediaSourceConfig, host: MediaToolHost, request: Parameters<typeof runToolSource>[0]['request'], fetch?: MediaFetchOptions) {
  const dir = tempDir('open-artifacts-tool-run-');
  const result = await runToolSource({ name: 'studio', config, request, inputs: [], dir, host, signal: new AbortController().signal, timeoutMs: 10_000, label: 'Studio', ...(fetch ? { fetch } : {}) });
  return { result, dir };
}

test('public addresses only: loopback, private, link-local, shared, documentation, mapped and 6to4 are not', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2002:0808:0808::1']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '2001:db8::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2002:7f00:0001::1', '64:ff9b::1.2.3.4', 'not an ip']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test('fetching an address: https only, no user name, nothing of this computer or its network, redirects checked, size and status', async (t) => {
  const files = await fileServer();
  t.after(() => files.server.close());
  const signal = new AbortController().signal;
  const got = await fetchToolFile(`${files.origin}/a.wav`, signal, files.fetch);
  assert.deepEqual(got.bytes, WAV);
  assert.equal(got.type, 'audio/wav');
  const refused = async (address: string, pattern: RegExp, options: MediaFetchOptions = files.fetch) =>
    assert.rejects(fetchToolFile(address, signal, options), (error: Error) => error instanceof MediaFetchRefused && pattern.test(error.message));
  await refused(`http://files.media.test/a.wav`, /Only https/);
  await refused(`https://me:pw@files.media.test/a.wav`, /user name/);
  await refused(`https://127.0.0.1:1/a.wav`, /this computer or its network/);
  await refused(`https://[::1]:1/a.wav`, /this computer or its network/);
  await refused(`https://169.254.169.254/latest/meta-data`, /this computer or its network/);
  // A name that resolves to an address of this network, and one that has a public address and a private one.
  await refused(`https://inside.media.test/a.wav`, /this computer or its network/);
  await refused(`https://mixed.media.test/a.wav`, /this computer or its network/, { ...files.fetch, resolve: async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.7', family: 4 }] });
  // Redirects are new requests, checked the same way.
  await refused(`${files.origin}/inside`, /this computer or its network/);
  await refused(`${files.origin}/loopback`, /this computer or its network/);
  await refused(`${files.origin}/loop`, /redirected more than 3/);
  await refused(`${files.origin}/big`, /MB/, { ...files.fetch, maxBytes: 1000 });
  await refused(`${files.origin}/missing`, /404/);
  // Without the test's own trust and names, the daemon's defaults refuse this server.
  const port = new URL(files.origin).port;
  await refused(`https://localhost:${port}/a.wav`, /this computer or its network/, {});
});

test("a tool's files: a result's blocks, the folder made for its call, and https addresses", async (t) => {
  const files = await fileServer();
  t.after(() => files.server.close());
  // A block: the audio comes back as data.
  const blocks = fakeHost(() => ({ content: [{ type: 'text', text: 'Done.' }, { type: 'audio', data: WAV.toString('base64'), mimeType: 'audio/wav' }] }));
  const fromBlock = await runOnce(toolSource(speechMap()), blocks.host, { kind: 'speech', lines: [{ text: 'One.' }], voice: 'v1' });
  assert.equal(fromBlock.result.files?.length, 1);
  assert.deepEqual(readFileSync(join(fromBlock.dir, fromBlock.result.files![0]!.path)), WAV);
  assert.deepEqual(blocks.calls[0]!.args, { text: 'One.', voice: 'v1', out: blocks.calls[0]!.args.out });
  assert.ok(String(blocks.calls[0]!.args.out).startsWith(fromBlock.dir), '{outDir} is a folder in the run folder');
  // A resource block with a blob counts too.
  const resource = fakeHost(() => ({ content: [{ type: 'resource', resource: { uri: 'file:///x.wav', mimeType: 'audio/wav', blob: WAV.toString('base64') } }] }));
  assert.equal((await runOnce(toolSource(speechMap()), resource.host, { kind: 'speech', lines: [{ text: 'One.' }] })).result.files?.length, 1);
  // The folder: the tool wrote its file where it was told.
  const writer = fakeHost((_tool, args) => {
    writeFileSync(join(String(args.out), 'speech.wav'), WAV);
    return { content: [{ type: 'text', text: `Success. File saved as: ${join(String(args.out), 'speech.wav')}` }] };
  });
  const fromDir = await runOnce(toolSource(speechMap()), writer.host, { kind: 'speech', lines: [{ text: 'One.' }, { text: 'Two.' }] });
  assert.deepEqual(fromDir.result.files?.map((f) => f.n), [1, 2]);
  assert.notEqual(writer.calls[0]!.args.out, writer.calls[1]!.args.out, 'each line has a folder of its own');
  // An address: fetched, checked.
  const linker = fakeHost(() => ({ content: [{ type: 'text', text: `Success. Image URLs: ['${files.origin}/a.png']` }] }));
  const imageMap: MediaToolMap = { image: { args: { prompt: '{prompt}' }, result: { from: ['url'] } } };
  const fromUrl = await runOnce(toolSource(imageMap, ['image'], { tool: { server: 'studio', name: 'draw' } }), linker.host, { kind: 'image', prompt: 'A dot' }, files.fetch);
  assert.deepEqual(readFileSync(join(fromUrl.dir, fromUrl.result.files![0]!.path)), PNG);
  assert.ok(files.hits.includes('/a.png'));
  // Not `url` in the mapping: an address is not fetched.
  const unasked = await assert.rejects(runOnce(toolSource({ image: { args: { prompt: '{prompt}' } } }, ['image']), linker.host, { kind: 'image', prompt: 'A dot' }, files.fetch), /made no picture/);
  void unasked;
});

test('a path outside the folder made for the call, or a link out of it, is refused', async () => {
  const outside = join(tempDir('open-artifacts-outside-'), 'secret.wav');
  writeFileSync(outside, WAV);
  const named = fakeHost(() => ({ content: [{ type: 'text', text: 'saved' }], structuredContent: { path: outside } }));
  const map = speechMap({ result: { from: ['dir'], paths: ['structuredContent.path'] } });
  await assert.rejects(runOnce(toolSource(map), named.host, { kind: 'speech', lines: [{ text: 'One.' }] }), (error: MediaFailure) => error.code === 'upstream_error' && /outside the folder/.test(error.message));
  const dotted = fakeHost(() => ({ content: [], structuredContent: { path: '../../../secret.wav' } }));
  await assert.rejects(runOnce(toolSource(map), dotted.host, { kind: 'speech', lines: [{ text: 'One.' }] }), /outside the folder|not there/);
  if (process.platform === 'win32') return; // making a link needs a privilege there
  const linking = fakeHost((_tool, args) => {
    symlinkSync(outside, join(String(args.out), 'speech.wav'));
    return { content: [], structuredContent: { path: join(String(args.out), 'speech.wav') } };
  });
  await assert.rejects(runOnce(toolSource(map), linking.host, { kind: 'speech', lines: [{ text: 'One.' }] }), /outside the folder/);
  // Found by looking through the folder, a link is passed over.
  const quiet = fakeHost((_tool, args) => {
    symlinkSync(outside, join(String(args.out), 'speech.wav'));
    return { content: [] };
  });
  const run = await runOnce(toolSource(speechMap()), quiet.host, { kind: 'speech', lines: [{ text: 'One.' }] });
  assert.equal(run.result.files?.length, 0);
  assert.match(run.result.failed?.[0]?.message ?? '', /made no audio/);
});

test('speech once a line: a line the tool fails is named, the rest are kept; an error first fails the call', async () => {
  let n = 0;
  const flaky = fakeHost(() => (++n === 2 ? { isError: true, content: [{ type: 'text', text: 'Quota exceeded.' }] } : { content: [{ type: 'audio', data: WAV.toString('base64'), mimeType: 'audio/wav' }] }));
  const { result } = await runOnce(toolSource(speechMap()), flaky.host, { kind: 'speech', lines: [{ text: 'A.' }, { text: 'B.' }, { text: 'C.' }] });
  assert.deepEqual(result.files?.map((f) => f.n), [1, 3]);
  assert.deepEqual(result.failed, [{ n: 2, code: 'upstream_error', message: 'Quota exceeded.' }]);
  const down = fakeHost(() => {
    throw Object.assign(new Error('The connector is not running.'), { code: 'server_unavailable' });
  });
  await assert.rejects(runOnce(toolSource(speechMap()), down.host, { kind: 'speech', lines: [{ text: 'A.' }] }), (error: MediaFailure) => error.code === 'upstream_error' && /not running/.test(error.message));
});

test('transcripts and pictures: text from where the mapping says, pictures up to the count', async () => {
  const hearer = fakeHost(() => ({ content: [{ type: 'text', text: '{"text":"Hello there.","language":"en"}' }] }));
  const transcriptMap: MediaToolMap = { transcript: { args: { file: '{audio}' }, result: { text: ['json[*].text'], language: ['json[*].language'] } } };
  const dir = tempDir();
  const input = join(dir, 'in.wav');
  writeFileSync(input, WAV);
  const run = await runToolSource({
    name: 'studio',
    config: toolSource(transcriptMap, ['transcript'], { tool: { server: 'studio', name: 'hear' } }),
    request: { kind: 'transcript', audio: 'ref' },
    inputs: [{ name: 'audio', path: input, mime: 'audio/wav' }],
    dir: tempDir(),
    host: hearer.host,
    signal: new AbortController().signal,
    timeoutMs: 5000,
    label: 'Studio',
  });
  assert.equal(run.text, 'Hello there.');
  assert.equal(run.language, 'en');
  const handed = String(hearer.calls[0]!.args.file);
  assert.notEqual(handed, input, "the tool is handed a copy in the run folder, never the artifact's file");
  const drawer = fakeHost(() => ({ content: [1, 2, 3].map(() => ({ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' })) }));
  const pictures = await runOnce(toolSource({ image: { args: { prompt: '{prompt}', n: '{count}' }, caps: { maxCount: 2 } } }, ['image'], { tool: { server: 'studio', name: 'draw' } }), drawer.host, { kind: 'image', prompt: 'Dots', count: 2 });
  assert.equal(pictures.result.files?.length, 2);
  assert.equal(drawer.calls[0]!.args.n, 2);
});

test('what a tool source can do: its mapping, the least where it says nothing; voices from the tool its mapping names', async () => {
  const lister = fakeHost((tool) => (tool === 'voices' ? { content: [{ type: 'text', text: '[{"id":"v1","name":"Ada"}]' }] } : { content: [] }));
  const config = toolSource(speechMap({ voices: { tool: 'voices', items: ['json[*]'], id: 'id', name: 'name' } }), ['speech']);
  const described = await describeToolSource('studio', config, lister.host);
  assert.equal(described.speech?.timestamps, false);
  assert.equal(described.speech?.instructions, false);
  assert.deepEqual(described.speech?.voices, [{ id: 'v1', name: 'Ada' }]);
  assert.equal(described.remote, true);
  const drawn = await describeToolSource('studio', toolSource({ image: { args: { prompt: '{prompt}' } } }, ['image'], { tool: { server: 'studio', name: 'draw' } }), lister.host);
  assert.deepEqual([drawn.image?.references, drawn.image?.transparent, drawn.image?.maxCount], [false, false, 1]);
  await assert.rejects(describeToolSource('studio', toolSource(speechMap(), ['speech'], { tool: { server: 'studio', name: 'gone' } }), lister.host), /no tool named gone/);
  const missing = fakeHost(() => ({ content: [] }), { problem: 'connectors.json sets up no connector named "studio"' });
  await assert.rejects(describeToolSource('studio', config, missing.host), /no connector named/);
});

/** The gateway with a tool source bound to a fake connector. */
function gateway(config: MediaConfig, host: MediaToolHost | undefined, fetch?: MediaFetchOptions) {
  const dir = tempDir('open-artifacts-media-tools-');
  const file = join(dir, 'models.json');
  writeModels({ providers: {}, media: config }, file);
  const usage = new UsageLog({ file: join(dir, 'usage', 'models.jsonl') });
  const logs: string[] = [];
  const stored = join(dir, 'stored');
  const media = new MediaService({ usage, log: (line) => logs.push(line), env: { PATH: process.env.PATH }, modelsFile: file, tmpRoot: dir, ...(host ? { tools: host } : {}), ...(fetch ? { toolFetch: fetch } : {}) });
  const context = (extra: Partial<MediaCallContext> = {}): MediaCallContext => ({
    artifactId: 'art_tool_test',
    typeId: 'motion',
    input: async (ref) => ({ path: ref, mime: 'audio/wav', bytes: readFileSync(ref).length }),
    store: async (made) => {
      const bytes = readFileSync(made.path);
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      mkdirSync(stored, { recursive: true });
      copyFileSync(made.path, join(stored, `${id}-${made.name}`));
      return `/_blob/${id}`;
    },
    ...extra,
  });
  return { media, usage, logs, stored, context };
}

test('through the gateway: stored as an upload, counted without the text or the arguments, only the bound tool called', async () => {
  const studio = fakeHost((tool, args) => {
    if (tool === 'voices') return { content: [{ type: 'text', text: '[{"id":"v1"}]' }] };
    writeFileSync(join(String(args.out), 'speech.wav'), WAV);
    return { content: [{ type: 'text', text: 'Saved.' }] };
  });
  const source = toolSource(speechMap({ voices: { tool: 'voices', items: ['json[*]'], id: 'id' } }), ['speech'], { speech: { voice: 'v1', model: 'studio-tts' } });
  const g = gateway({ sources: { studio: source }, default: { speech: 'studio' } }, studio.host);
  const result = (await g.media.call(g.context(), { kind: 'speech', lines: [{ text: 'The lighthouse keeper waits.' }] })) as SpeechResult;
  assert.equal(result.clips.length, 1);
  assert.match(result.clips[0]!.ref, /^\/_blob\/[0-9a-f]{32}$/);
  assert.equal(result.clips[0]!.dur, 1);
  assert.equal(result.model, 'studio-tts');
  assert.ok(existsSync(g.stored));
  assert.deepEqual([...new Set(studio.calls.map((c) => c.tool))].sort(), ['say', 'voices']);
  const call = studio.calls.find((c) => c.tool === 'say')!;
  assert.equal(call.artifact, 'art_tool_test', "the call is the artifact's, counted as its connector calls are");
  assert.equal(call.args.voice, 'v1', 'the saved voice');
  g.usage.settle(true);
  const raw = readFileSync(g.usage.file, 'utf8');
  const record = JSON.parse(raw.trim().split('\n').at(-1)!);
  assert.deepEqual([record.kind, record.provider, record.code], ['speech', 'studio', 'ok']);
  for (const leak of ['lighthouse', String(call.args.out), 'Saved.']) {
    assert.ok(!raw.includes(leak), `the usage record has no ${leak}`);
    assert.ok(!g.logs.join('\n').includes(leak), `the log has no ${leak}`);
  }
});

test('a cached description cannot make an app tool available after the app stops lending it', async () => {
  const studio = fakeHost(() => ({ content: [] }));
  const source = { ...toolSource(speechMap()), tool: { server: 'host:studio', name: 'say' } };
  let lending = true;
  studio.host.tools = async () => ({ tools: lending ? [{ name: 'say' }] : [] });
  const g = gateway({ sources: { studio: source }, default: { speech: 'studio' } }, studio.host);
  assert.equal((await g.media.offers('art_tool_test')).speech?.available, true);
  lending = false;
  const gone = (await g.media.offers('art_tool_test')).speech;
  assert.equal(gone?.available, false);
  assert.match(gone?.reason ?? '', /host:studio.*say/);
  lending = true;
  assert.equal((await g.media.offers('art_tool_test')).speech?.available, true);
  assert.equal(studio.calls.length, 0);
});

test('a connector that is missing, turned off or not lent: unavailable with the reason, and a call says it', async () => {
  const source = toolSource(speechMap());
  const gone = fakeHost(() => ({ content: [] }), { problem: 'No connected agent app lends the MCP server eleven (host:eleven).' });
  const g = gateway({ sources: { studio: { ...source, tool: { server: 'host:eleven', name: 'say' } } }, default: { speech: 'studio' } }, gone.host);
  const offers = await g.media.offers('art_tool_test');
  assert.equal(offers.speech?.available, false);
  assert.match(offers.speech?.reason ?? '', /No connected agent app lends/);
  const view = (await g.media.list()).sources.find((s) => s.name === 'studio')!;
  assert.deepEqual(view.tool, { server: 'host:eleven', name: 'say' });
  assert.equal(view.available, false);
  assert.match(view.reason ?? '', /host:eleven/);
  await assert.rejects(g.media.call(g.context(), { kind: 'speech', lines: [{ text: 'Hi.' }] }), (error: MediaFailure) => error.code === 'upstream_error' && /No connected agent app lends/.test(error.message));
  assert.equal(gone.calls.length, 0, 'nothing was called');
  // No connectors reached at all (a gateway without them).
  const none = gateway({ sources: { studio: source }, default: { speech: 'studio' } }, undefined);
  assert.match((await none.media.offers('art_tool_test')).speech?.reason ?? '', /not reached/);
});

test('music, sound effects and video map as any kind: a must-have only when the mapping hands it over, the first frame by its own path', async () => {
  const host = fakeHost(() => ({ content: [] })).host;
  const kinds = async (map: MediaToolMap, kind: 'music' | 'sfx' | 'video') => (await describeToolSource('studio', toolSource(map, [kind]), host))[kind] as unknown as Record<string, unknown>;
  // Said in caps but not handed to the tool: not promised (nor more clips than one when the tool is not told how many).
  const music = await kinds({ music: { args: { prompt: '{prompt}' }, caps: { instrumental: true, maxCount: 3 } } }, 'music');
  assert.equal(music.instrumental, false);
  assert.equal(music.maxCount, 1);
  assert.equal((await kinds({ music: { args: { prompt: '{prompt}', n: '{count}' }, caps: { maxCount: 3 } } }, 'music')).maxCount, 3);
  assert.equal((await kinds({ music: { args: { prompt: '{prompt}', instrumental: '{instrumental}' }, caps: { instrumental: true } } }, 'music')).instrumental, true);
  assert.equal((await kinds({ sfx: { args: { prompt: '{prompt}' } } }, 'sfx')).maxCount, 1, 'one clip a call unless said');
  assert.equal((await kinds({ sfx: { args: { prompt: '{prompt}', loop: '{loop}' }, caps: { loop: true } } }, 'sfx')).loop, true);
  const video = await kinds({ video: { args: { prompt: '{prompt}' }, caps: { firstFrame: true, references: true, maxReferences: 4, silent: true, audio: true } } }, 'video');
  assert.deepEqual([video.firstFrame, video.references, video.maxReferences, video.silent, video.audio], [false, false, undefined, false, true]);

  // A video call: the first frame and the references as paths in the call's own folder, apart; `audio` as asked.
  const dir = tempDir('open-artifacts-tool-video-');
  const pictures = tempDir('open-artifacts-tool-pictures-');
  writeFileSync(join(pictures, 'start.png'), PNG);
  writeFileSync(join(pictures, 'look.png'), PNG);
  const studio = fakeHost(() => ({ content: [{ type: 'text', text: 'Queued.' }] }));
  const map: MediaToolMap = { video: { args: { prompt: '{prompt}', start: '{firstFrame}', refs: '{references}', sound: '{audio}', out: '{outDir}' }, caps: { firstFrame: true, references: true, silent: true } } };
  await assert.rejects(
    runToolSource({
      name: 'studio',
      config: toolSource(map, ['video']),
      request: { kind: 'video', prompt: 'A paper boat.', firstFrame: 'first-frame', references: ['reference-1'], audio: false },
      inputs: [
        { name: 'first-frame', path: join(pictures, 'start.png'), mime: 'image/png' },
        { name: 'reference-1', path: join(pictures, 'look.png'), mime: 'image/png' },
      ],
      dir,
      host: studio.host,
      signal: new AbortController().signal,
      timeoutMs: 10_000,
      label: 'Studio',
    }),
    /made no video/,
  );
  const args = studio.calls[0]!.args;
  assert.ok(String(args.start).startsWith(dir) && String(args.start).endsWith('first-frame.png'), 'the first frame is a copy in the run folder');
  assert.deepEqual((args.refs as string[]).map((path) => path.slice(dir.length).replace(/\\/g, '/')), ['/in/reference-1.png']);
  assert.equal(args.sound, false);

  // Music through the gateway: stored and answered as any source's clips.
  const maker = fakeHost((_tool, called) => {
    writeFileSync(join(String(called.out), 'cue.wav'), WAV);
    return { content: [] };
  });
  const g = gateway({ sources: { studio: toolSource({ music: { args: { prompt: '{prompt}', out: '{outDir}' } } }, ['music']) }, default: { music: 'studio' } }, maker.host);
  const made = (await g.media.call(g.context(), { kind: 'music', prompt: 'A calm piano phrase.' })) as MusicResult;
  assert.equal(made.clips.length, 1);
  assert.match(made.clips[0]!.ref, /^\/_blob\/[0-9a-f]{32}$/);
  assert.equal(made.clips[0]!.mime, 'audio/wav');
});

test('models.json: a tool source is checked when saved, viewed with its binding, and sends by its mapping', () => {
  const start: MediaConfig = { sources: {} };
  const saved = applyMediaSet(start, { name: 'eleven', source: { kinds: ['speech'], tool: { server: 'eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech' } });
  assert.equal(saved.media.default?.speech, 'eleven');
  assert.match(saved.said.join(' '), /tool text_to_speech of eleven/);
  assert.throws(() => applyMediaSet(start, { name: 'x', source: { kinds: ['speech'], tool: { server: 'eleven', name: 'say' }, preset: 'elevenlabs-speech' } }), /for a tool named text_to_speech/);
  assert.throws(() => applyMediaSet(start, { name: 'x', source: { kinds: ['speech'], tool: { server: 'eleven', name: 'say' }, preset: 'nope' } }), /No shipped mapping/);
  assert.throws(() => applyMediaSet(start, { name: 'x', source: { kinds: ['image'], tool: { server: 'eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech' } }), /nothing of image/);
  assert.throws(() => applyMediaSet(start, { name: 'x', source: { kinds: ['speech'], tool: { server: 'eleven', name: 'say' }, map: speechMap(), apiKey: 'sk-x' } as MediaSourceConfig }), /apiKey/);
  const view = mediaSourceView('eleven', saved.media.sources.eleven!, {});
  assert.equal(view.label, 'ElevenLabs (MCP)');
  assert.equal(view.preset, 'elevenlabs-speech');
  assert.equal(view.hasKey, false);
  assert.equal(remoteOf(saved.media.sources.eleven!), true);
});

test("the doctor's words for a tool source: set up, turned off, missing, lent", () => {
  const file = join(tempDir(), 'connectors.json');
  const source = toolSource(speechMap());
  assert.equal(toolSourceDoctor(source, file).ok, false, 'no connectors.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { studio: { command: 'node', args: ['x.mjs'] }, off: { command: 'node', disabled: true } } }));
  assert.deepEqual(toolSourceDoctor(source, file), { ok: true, message: `studio is set up in ${file}` });
  assert.match(toolSourceDoctor({ ...source, tool: { server: 'off', name: 'say' } }, file).message, /turned off/);
  assert.match(toolSourceDoctor({ ...source, tool: { server: 'elsewhere', name: 'say' } }, file).message, /no connector named "elsewhere"/);
  assert.match(toolSourceDoctor({ ...source, tool: { server: 'host:eleven', name: 'say' } }, file).message, /lends eleven/);
  assert.match(toolSourceDoctor({ ...source, preset: 'nope' }, file).message, /No shipped mapping/);
});

test('a picture through the gateway from an address', async (t) => {
  const files = await fileServer();
  t.after(() => files.server.close());
  const studio = fakeHost(() => ({ content: [{ type: 'text', text: `Success. Image URLs: ['${files.origin}/a.png']` }] }));
  const g = gateway({ sources: { studio: toolSource({ image: { args: { prompt: '{prompt}' }, result: { from: ['url'] } } }, ['image'], { tool: { server: 'studio', name: 'draw' } }) }, default: { image: 'studio' } }, studio.host, files.fetch);
  const result = (await g.media.call(g.context(), { kind: 'image', prompt: 'A dot' })) as ImageResult;
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0]!.w, 1);
  void ({} as TranscriptResult);
});

test('music and sound effects in several calls: perCall, each clip read from the result, a clip that fails leaves the others', async () => {
  const host = fakeHost(() => ({ content: [] })).host;
  const sfx = async (entry: MediaToolMap[string]) => (await describeToolSource('studio', toolSource({ sfx: entry }, ['sfx']), host)).sfx!;
  assert.equal((await sfx({ args: { p: '{prompt}' }, perCall: 1 })).maxCount, 4, 'one a call, as many calls as asked');
  assert.equal((await sfx({ args: { p: '{prompt}' }, perCall: 1, caps: { maxCount: 2 } })).maxCount, 2);
  assert.deepEqual((await sfx({ args: { p: '{prompt}' }, caps: { seconds: { min: 0.5, max: 5 } } })).seconds, { min: 0.5, max: 5 });
  assert.equal((await sfx({ args: { p: '{prompt}' }, caps: { seconds: { min: 5, max: 1 } } })).seconds, undefined, 'a range that is not one is left out');

  // Three clips, two a call: the first call says which clip its file is and which failed; the second answers an error.
  let calls = 0;
  const studio = fakeHost((_tool, args) => {
    calls += 1;
    if (calls === 2) return { content: [{ type: 'text', text: 'Quota reached for now.' }], isError: true };
    writeFileSync(join(String(args.out), 'whoosh.wav'), WAV);
    return { content: [], structuredContent: { clips: [{ n: 2, file: 'whoosh.wav' }], failed: [{ n: 1, message: 'Too loud to keep.' }] } };
  });
  const map: MediaToolMap = { sfx: { args: { prompt: '{prompt}', count: '{count}', first: '{n}', out: '{outDir}' }, perCall: 2, result: { n: ['structuredContent.clips[*].n'], failed: ['structuredContent.failed[*]'] } } };
  const { result } = await runOnce(toolSource(map, ['sfx']), studio.host, { kind: 'sfx', prompt: 'A paper whoosh.', count: 3 });
  assert.deepEqual(studio.calls.map((c) => [c.args.count, c.args.first]), [[2, 1], [1, 3]]);
  assert.deepEqual(result.files?.map((f) => f.n), [2]);
  assert.deepEqual(result.failed, [
    { n: 1, code: 'upstream_error', message: 'Too loud to keep.' },
    { n: 3, code: 'upstream_error', message: 'Quota reached for now.' },
  ]);

  // Through the gateway: the clips kept and the failed ones named, as any source's.
  let rounds = 0;
  const maker = fakeHost((_tool, args) => {
    rounds += 1;
    if (rounds === 2) return { content: [{ type: 'text', text: 'Nothing came out.' }] };
    writeFileSync(join(String(args.out), `cue-${rounds}.wav`), WAV);
    return { content: [] };
  });
  const g = gateway({ sources: { studio: toolSource({ sfx: { args: { prompt: '{prompt}', out: '{outDir}' }, perCall: 1 } }, ['sfx']) }, default: { sfx: 'studio' } }, maker.host);
  const cues = (await g.media.call(g.context(), { kind: 'sfx', prompt: 'A soft click.', count: 3 })) as SfxResult;
  assert.deepEqual(cues.clips.map((c) => c.n), [1, 3]);
  assert.deepEqual(cues.failed?.map((f) => [f.n, f.message]), [[2, 'Nothing came out.']]);
  // One call refused: the source makes no loops, so a loop is not asked of it.
  await assert.rejects(g.media.call(g.context(), { kind: 'sfx', prompt: 'Rain.', loop: true }), (error: MediaFailure) => error.code === 'unsupported' && /seamless loops/.test(error.message));
  assert.equal(rounds, 3, 'the refused call reached no tool');
  // Nothing made at all: the call fails with what the tool said.
  const none = fakeHost(() => ({ content: [{ type: 'text', text: 'Busy.' }], isError: true }));
  await assert.rejects(runOnce(toolSource({ music: { args: { prompt: '{prompt}' } } }, ['music']), none.host, { kind: 'music', prompt: 'A theme.' }), /Studio: Busy\./);
});

test('a length within the range the mapping gives, in seconds or ms; the closest of the lengths a tool takes', async () => {
  const studio = fakeHost((_tool, args) => {
    writeFileSync(join(String(args.out), 'a.wav'), WAV);
    return { content: [] };
  });
  const map: MediaToolMap = {
    sfx: { args: { prompt: '{prompt}', s: '{seconds}', ms: '{ms}', out: '{outDir}' }, caps: { seconds: { min: 0.5, max: 5 } } },
    music: { args: { prompt: '{prompt}', d: { $from: 'seconds', nearest: [6, 10] }, out: '{outDir}' } },
  };
  await runOnce(toolSource(map, ['sfx', 'music']), studio.host, { kind: 'sfx', prompt: 'Thunder.', seconds: 9 });
  await runOnce(toolSource(map, ['sfx', 'music']), studio.host, { kind: 'sfx', prompt: 'Tick.', seconds: 0.1 });
  await runOnce(toolSource(map, ['sfx', 'music']), studio.host, { kind: 'music', prompt: 'Theme.', seconds: 9 });
  await runOnce(toolSource(map, ['sfx', 'music']), studio.host, { kind: 'music', prompt: 'Theme.' });
  assert.deepEqual(studio.calls.map((c) => [c.args.s, c.args.ms, c.args.d]), [
    [5, 5000, undefined],
    [0.5, 500, undefined],
    [undefined, undefined, 10],
    [undefined, undefined, undefined],
  ]);
});

test('a long job: asked after with the one tool the mapping names, every few seconds (5 at least), until it is done', async () => {
  // Straight: pending twice, then done; asked every 5 s though the mapping says 2 (its checks refuse less; this is a guard).
  let clock = 0;
  const slept: number[] = [];
  const asked: Array<Record<string, unknown>> = [];
  const answers: MediaToolResultLike[] = [
    { content: [{ type: 'text', text: 'Still working on it.' }] },
    { content: [{ type: 'text', text: 'still working' }] },
    { content: [{ type: 'text', text: 'Done: https://cdn.example/v.mp4' }] },
  ];
  const done = await waitForJob({
    wait: { tool: 'status', args: { id: '{task}', out: '{outDir}' }, task: { after: 'Job ' }, pending: { text: ['Still working'] }, every: 2 },
    first: { content: [{ type: 'text', text: 'Started. Job j-7, ask later.' }] },
    values: { outDir: '/run/out', prompt: 'never handed over' },
    ask: async (args) => (asked.push(args), answers.shift()!),
    callMaxMs: 600_000,
    deadline: 60_000,
    signal: new AbortController().signal,
    label: 'Studio',
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
  });
  assert.match(String((done.content as Array<{ text: string }>)[0]!.text), /^Done/);
  assert.deepEqual(slept, [5000, 5000, 5000]);
  assert.deepEqual(asked, [{ id: 'j-7', out: '/run/out' }, { id: 'j-7', out: '/run/out' }, { id: 'j-7', out: '/run/out' }]);

  const base = {
    wait: { tool: 'status', args: { id: '{task}' }, task: { after: 'Job ' }, pending: { text: ['working'] } },
    first: { content: [{ type: 'text', text: 'Job j-8' }] },
    values: {},
    callMaxMs: 600_000,
    signal: new AbortController().signal,
    label: 'Studio',
  };
  // The time limit: no question after it, and the call fails.
  let t = 0;
  let questions = 0;
  await assert.rejects(
    waitForJob({ ...base, deadline: 25_000, now: () => t, sleep: async (ms) => void (t += ms), ask: async () => (questions++, { content: [{ type: 'text', text: 'working' }] }) }),
    (error: MediaFailure) => error.code === 'upstream_error' && /did not finish within the time allowed for it; it is no longer asked after\. The service may still make it, and charge for it\./.test(error.message),
  );
  assert.equal(questions, 2, 'asked at 10 s and 20 s, not after 25 s');
  // No job's id, an error answer.
  await assert.rejects(waitForJob({ ...base, first: { content: [{ type: 'text', text: 'Failed to generate video: no credit' }] }, deadline: Date.now() + 600_000, ask: async () => ({ content: [] }), sleep: async () => {} }), /answered no job to wait for: Failed to generate video: no credit/);
  await assert.rejects(waitForJob({ ...base, deadline: Date.now() + 600_000, ask: async () => ({ content: [{ type: 'text', text: 'Job lost.' }], isError: true }), sleep: async () => {} }), /Studio: Job lost\./);
  // Cancelled (the page's call, or the daemon stopping): the sleep ends at once and nothing more is asked.
  const stop = new AbortController();
  let after = 0;
  const waiting = waitForJob({ ...base, signal: stop.signal, deadline: Date.now() + 600_000, ask: async () => (after++, { content: [] }) });
  setTimeout(() => stop.abort(), 20);
  const started = Date.now();
  await assert.rejects(waiting, (error: MediaFailure) => error.code === 'cancelled');
  assert.ok(Date.now() - started < 2000, 'the real sleep stopped when the call was cancelled');
  assert.equal(after, 0);
  await assert.rejects(sleepFor(10, AbortSignal.abort()), (error: MediaFailure) => error.code === 'cancelled');
});

test('the shipped mappings for music, sound effects and video: the arguments their tools take, the video asked after', async () => {
  const sleeps: number[] = [];
  const studio = fakeHost((tool, args) => {
    const out = String(args.output_directory ?? '');
    if (tool === 'text_to_sound_effects' || tool === 'compose_music') {
      const file = join(out, `${tool}.mp3`);
      writeFileSync(file, WAV);
      return { content: [{ type: 'text', text: `Success. File saved as: ${file}` }] };
    }
    if (tool === 'generate_video') return { content: [{ type: 'text', text: 'Success. Video generation task submitted: Task ID: 3141592. Please use `query_video_generation` tool to check the status of the task and get the result.' }] };
    if (tool === 'query_video_generation') {
      if (sleeps.length < 3) return { content: [{ type: 'text', text: `Video generation task is still processing: Task ID: ${args.task_id}` }] };
      const file = join(out, `video_${args.task_id}.mp4`);
      writeFileSync(file, Buffer.from('not a real clip'));
      return { content: [{ type: 'text', text: `Success. Video saved as: ${file}` }] };
    }
    return { content: [], isError: true };
  }, { tools: ['text_to_sound_effects', 'compose_music', 'generate_video', 'query_video_generation'] });
  const bound = (name: string, preset: string, kinds: MediaSourceConfig['kinds']): MediaSourceConfig => ({ kinds, tool: { server: 'vendor', name }, preset });
  const run = async (config: MediaSourceConfig, request: Parameters<typeof runToolSource>[0]['request'], inputs: Parameters<typeof runToolSource>[0]['inputs'] = []) => {
    const dir = tempDir('open-artifacts-tool-preset-');
    const result = await runToolSource({ name: 'vendor', config, request, inputs, dir, host: studio.host, signal: new AbortController().signal, timeoutMs: 600_000, label: 'Vendor', sleep: async (ms) => void sleeps.push(ms) });
    return { result, dir };
  };

  const sfx = bound('text_to_sound_effects', 'elevenlabs-sfx', ['sfx']);
  const sfxCaps = (await describeToolSource('vendor', sfx, studio.host)).sfx!;
  assert.deepEqual([sfxCaps.loop, sfxCaps.maxCount, sfxCaps.seconds], [true, 4, { min: 0.5, max: 5 }]);
  const cues = await run(sfx, { kind: 'sfx', prompt: 'A door creaks.', seconds: 8, loop: true, count: 2 });
  assert.deepEqual(cues.result.files?.map((f) => f.n), [1, 2]);
  const sfxCalls = studio.calls.filter((c) => c.tool === 'text_to_sound_effects');
  assert.equal(sfxCalls.length, 2, 'one sound a call');
  assert.deepEqual({ ...sfxCalls[0]!.args, output_directory: 'dir' }, { text: 'A door creaks.', duration_seconds: 5, loop: true, output_directory: 'dir' });

  const music = bound('compose_music', 'elevenlabs-music', ['music']);
  const musicCaps = (await describeToolSource('vendor', music, studio.host)).music!;
  assert.deepEqual([musicCaps.instrumental, musicCaps.seconds], [true, { min: 3, max: 600 }]);
  await run(music, { kind: 'music', prompt: 'A calm theme.', seconds: 30, instrumental: true });
  const composed = studio.calls.find((c) => c.tool === 'compose_music')!.args;
  assert.deepEqual({ ...composed, output_directory: 'dir' }, { prompt: 'A calm theme.', music_length_ms: 30_000, force_instrumental: true, output_directory: 'dir' });

  const video = bound('generate_video', 'minimax-video', ['video']);
  const videoCaps = (await describeToolSource('vendor', video, studio.host)).video!;
  assert.deepEqual([videoCaps.firstFrame, videoCaps.references, videoCaps.audio, videoCaps.seconds], [true, false, false, { min: 6, max: 10 }]);
  const pictures = tempDir('open-artifacts-tool-start-');
  writeFileSync(join(pictures, 'start.png'), PNG);
  const shot = await run(video, { kind: 'video', prompt: 'A kite over the dunes.', seconds: 9, firstFrame: 'first-frame' }, [{ name: 'first-frame', path: join(pictures, 'start.png'), mime: 'image/png' }]);
  const submitted = studio.calls.find((c) => c.tool === 'generate_video')!.args;
  assert.equal(submitted.async_mode, true);
  assert.equal(submitted.duration, 10, 'the closest length the model takes');
  assert.ok(String(submitted.first_frame_image).startsWith(shot.dir), 'the first frame by its copy in the run folder');
  const queries = studio.calls.filter((c) => c.tool === 'query_video_generation');
  assert.equal(queries.length, 3);
  assert.deepEqual(queries.map((c) => c.args.task_id), ['3141592', '3141592', '3141592']);
  assert.equal(queries[0]!.args.output_directory, submitted.output_directory, 'the clip is written in the folder made for the call');
  assert.deepEqual(sleeps, [20_000, 20_000, 20_000]);
  assert.equal(shot.result.files?.length, 1);
  assert.equal(shot.result.files?.[0]?.mime, 'video/mp4');
  // Only the bound tools, and the one tool the video's mapping asks after: nothing else of the server.
  assert.deepEqual([...new Set(studio.calls.map((c) => c.tool))].sort(), ['compose_music', 'generate_video', 'query_video_generation', 'text_to_sound_effects']);
  // A server without the tool asked after: the source says so before anything is spent.
  const lacking = fakeHost(() => ({ content: [] }), { tools: ['generate_video'] });
  await assert.rejects(describeToolSource('vendor', video, lacking.host), /no tool named query_video_generation/);
  assert.equal(toolSourceWords(video, 'video'), 'tool generate_video of vendor, then query_video_generation until done, mapping minimax-video');
});

test('a video through the gateway: a must-have the mapping does not hand over is refused before the tool is called', async () => {
  const studio = fakeHost(() => ({ content: [] }), { tools: ['generate_video', 'query_video_generation'] });
  const g = gateway({ sources: { mm: { kinds: ['video'], tool: { server: 'vendor', name: 'generate_video' }, preset: 'minimax-video' } }, default: { video: 'mm' } }, studio.host);
  await assert.rejects(g.media.call(g.context(), { kind: 'video', prompt: 'A kite.', audio: true }), (error: MediaFailure) => error.code === 'unsupported' && /without sound/.test(error.message));
  await assert.rejects(g.media.call(g.context(), { kind: 'video', prompt: 'A kite.', references: ['/_blob/0123456789abcdef0123456789abcdef'] }), (error: MediaFailure) => error.code === 'unsupported' && /pictures to follow/.test(error.message));
  assert.equal(studio.calls.length, 0);
  g.usage.settle(true);
  assert.ok(!existsSync(g.usage.file) || !readFileSync(g.usage.file, 'utf8').includes('A kite'), 'no prompt in the usage records');
});

/**
 * A tool host that ends a call the way each kind of server does: a connector's client at the `timeoutMs` it is given
 * (saying so), a lent server's app at its own limit only, never at the one given; both stop when the call is stopped.
 */
function slowHost(after: (tool: string) => number | 'never' = () => 'never') {
  const seen: Array<{ server: string; tool: string; timeoutMs: number }> = [];
  const host: MediaToolHost = {
    problem: () => null,
    tools: async () => ({ tools: [{ name: 'draw' }, { name: 'film' }] }),
    call: (server, tool, _args, call) => {
      seen.push({ server, tool, timeoutMs: call.timeoutMs });
      const answerIn = after(tool);
      return new Promise((resolve, reject) => {
        const timers: NodeJS.Timeout[] = [];
        const end = (fn: () => void): void => {
          for (const t of timers) clearTimeout(t);
          fn();
        };
        if (answerIn !== 'never') timers.push(setTimeout(() => end(() => resolve({ content: [] })), answerIn));
        if (!server.startsWith('host:')) timers.push(setTimeout(() => end(() => reject(new Error(`${server} did not answer tools/call within ${Math.round(call.timeoutMs / 1000)} s.`))), call.timeoutMs));
        call.signal.addEventListener('abort', () => end(() => reject(Object.assign(new Error('The call was cancelled.'), { code: 'cancelled' }))), { once: true });
      });
    },
    servers: async () => [],
  };
  return { host, seen };
}

const imageMap: MediaToolMap = { image: { args: { prompt: '{prompt}', out: '{outDir}' } } };
const videoMap: MediaToolMap = { video: { args: { prompt: '{prompt}', out: '{outDir}' } } };

/** A call's time limit to the whole second above it: what is left of a run, a few milliseconds after it began. */
const toSecond = (ms: number | undefined): number | undefined => (ms === undefined ? undefined : Math.ceil(ms / 1000) * 1000);

test("one call's time: the kind's, at most a connector's 10 minutes or a lent server's 2; a call that runs out says which, and that the service may have made it", async () => {
  assert.equal(MEDIA_TOOL_CALL_MAX_MS, MCP_CALL_TIMEOUT.maxMs, "a connector's client limit");
  assert.equal(MEDIA_TOOL_LENT_CALL_MAX_MS, HARNESS_MCP_CALL_TIMEOUT_MS, "an agent app's limit for a lent server");
  assert.deepEqual([durationWords(600_000), durationWords(60_000), durationWords(90_000), durationWords(300)], ['10 minutes', '1 minute', '90 seconds', '0.3 seconds']);
  const run = (server: string, kind: 'image' | 'video', timeoutMs: number, host: MediaToolHost, limits?: { call?: number; lent?: number }) =>
    runToolSource({
      name: 'studio',
      config: { kinds: [kind], tool: { server, name: kind === 'image' ? 'draw' : 'film' }, map: kind === 'image' ? imageMap : videoMap },
      request: kind === 'image' ? { kind, prompt: 'A pier.' } : { kind, prompt: 'A pier.' },
      inputs: [],
      dir: tempDir('open-artifacts-tool-limit-'),
      host,
      signal: new AbortController().signal,
      timeoutMs,
      label: 'Studio',
      ...(limits ? { limits } : {}),
    });

  // What each call is given: the run's time, at most 10 minutes (a connector) or 2 (a lent server: its app's).
  const quick = slowHost(() => 1);
  for (const [server, kind, ms] of [['studio', 'video', 1_800_000], ['host:studio', 'video', 1_800_000], ['studio', 'image', 5000]] as const) {
    await run(server, kind, ms, quick.host).catch(() => undefined);
  }
  // A call is given the time left of the run, so a millisecond or two may be gone by then: counted in whole seconds.
  assert.deepEqual(quick.seen.map((c) => [c.server, toSecond(c.timeoutMs)]), [['studio', 600_000], ['host:studio', 120_000], ['studio', 5000]]);

  // A connector's call ends at its limit.
  const connector = slowHost();
  await assert.rejects(run('studio', 'image', 10_000, connector.host, { call: 300 }), (error: MediaFailure) => {
    assert.equal(error.code, 'upstream_error');
    assert.equal(error.message, 'Studio did not answer within 0.3 seconds, the most one call to a connector may take. The service may already have made it, and charged for it.');
    assert.match(error.fix ?? '', /starts the job and asks after it \(wait\)/);
    return true;
  });
  // A lent server's app does not hear the limit: the call is given up here, a moment after it.
  // Keep the simulated app connected past the local deadline. Node 22 can exit with only an unref'ed timer.
  const lent = slowHost(() => 10_000);
  const started = Date.now();
  await assert.rejects(run('host:studio', 'video', 10_000, lent.host, { lent: 300 }), (error: MediaFailure) => {
    assert.equal(error.message, 'Studio did not answer within 0.3 seconds, the most an agent app waits for one call of a server it lends. The service may already have made it, and charged for it.');
    assert.match(error.fix ?? '', /connectors\.json is waited for up to 10 minutes a call/);
    return true;
  });
  assert.ok(Date.now() - started < 5000, 'given up soon after the limit');
  // The run's own limit, when it is the least.
  await assert.rejects(run('studio', 'image', 300, slowHost().host), (error: MediaFailure) => {
    assert.equal(error.message, 'Studio took longer than 0.3 seconds, the time this picture may take; it was stopped. The service may already have made it, and charged for it.');
    return true;
  });
  // An earlier HTTP timeout: the service may have charged, even if the call's deadline has not passed.
  const quiet: MediaToolHost = { ...slowHost().host, call: async () => Promise.reject(new Error('Could not reach studio (https://studio.test/mcp): Headers Timeout Error')) };
  await assert.rejects(run('studio', 'video', 1_800_000, quiet), (error: MediaFailure) => {
    assert.equal(error.message, 'The HTTP connection to Studio timed out. The service may already have made it, and charged for it.');
    return true;
  });
  // A failure before the limit is the tool's own, not a time.
  const broken: MediaToolHost = { ...slowHost().host, call: async () => Promise.reject(new Error('Boom.')) };
  await assert.rejects(run('studio', 'image', 10_000, broken, { call: 300 }), (error: MediaFailure) => error.message === 'Studio: Boom.');
});

test('through the gateway: the kind\'s time limit reaches the connector call (a video 10 minutes a call within its 30; a source\'s own less)', async () => {
  const studio = slowHost(() => 1);
  const g = gateway(
    {
      sources: {
        film: { kinds: ['video'], tool: { server: 'studio', name: 'film' }, map: videoMap },
        pics: { kinds: ['image'], tool: { server: 'studio', name: 'draw' }, map: imageMap, timeoutMs: 5000 },
      },
      default: { video: 'film', image: 'pics' },
    },
    studio.host,
  );
  const settled = async (promise: Promise<unknown>): Promise<void> => {
    const answer = (await promise.catch(() => undefined)) as { task?: string } | undefined;
    if (answer?.task) await new Promise((done) => setTimeout(done, 200));
  };
  await settled(g.media.call(g.context(), { kind: 'video', prompt: 'A pier.' }));
  await settled(g.media.call(g.context(), { kind: 'image', prompt: 'A pier.' }));
  assert.deepEqual(studio.seen.map((c) => [c.tool, toSecond(c.timeoutMs)]), [['film', 600_000], ['draw', 5000]]);
});

test('a lent server and a kind one call may not finish: said in lists, media add and the doctor', () => {
  const lent = (kinds: MediaSourceConfig['kinds'], extra: Partial<MediaSourceConfig> = {}): MediaSourceConfig => ({ kinds, tool: { server: 'host:minimax', name: 'generate_video' }, preset: 'minimax-video', ...extra });
  assert.equal(toolSourceLentLimit(lent(['video'])), '', 'the shipped video mapping waits on its job: each call is short');
  const once: MediaSourceConfig = { kinds: ['video', 'image'], tool: { server: 'host:studio', name: 'film' }, map: { ...videoMap, ...imageMap } };
  assert.match(toolSourceLentLimit(once), /^an agent app waits at most 2 minutes for one call of a server it lends, so video that takes longer fails there \(the service may still make it and charge for it\); a connector of connectors\.json is waited for up to 10 minutes a call$/);
  assert.equal(toolSourceLentLimit(once, 'image'), '', 'a picture is quick');
  assert.equal(toolSourceLentLimit({ ...once, tool: { server: 'studio', name: 'film' } }), '', 'a connector of connectors.json');
});

test("the doctor: a video made in one call of a lent server is a warning (the app's 2 minutes), the shipped one that waits is not", async () => {
  const file = join(tempDir(), 'models.json');
  const before = process.env.OPEN_ARTIFACTS_MODELS;
  process.env.OPEN_ARTIFACTS_MODELS = file;
  try {
    const check = DOCTOR_CHECKS.find((c) => c.id === 'media')!;
    const video = async (source: MediaSourceConfig) => {
      writeModels({ providers: {}, media: { sources: { film: source }, default: { video: 'film' } } }, file);
      const found = [await check.run({} as DoctorContext)].flat();
      return found.find((f) => f.message.startsWith('video: film'))!;
    };
    const once = await video({ kinds: ['video'], tool: { server: 'host:studio', name: 'film' }, map: videoMap });
    assert.equal(once.status, 'warn');
    assert.match(once.message, /but an agent app waits at most 2 minutes for one call of a server it lends/);
    assert.match(once.fix ?? '', /connectors\.json/);
    const waits = await video({ kinds: ['video'], tool: { server: 'host:minimax', name: 'generate_video' }, preset: 'minimax-video' });
    assert.equal(waits.status, 'ok');
    assert.match(waits.message, /then query_video_generation until done/);
  } finally {
    if (before === undefined) delete process.env.OPEN_ARTIFACTS_MODELS;
    else process.env.OPEN_ARTIFACTS_MODELS = before;
  }
});
