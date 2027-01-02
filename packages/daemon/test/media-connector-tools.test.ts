/**
 * A media source that binds one tool of a connector, on a daemon: an in-process daemon (in a temporary home) whose
 * connectors.json names a stdio MCP server (`e2e/fixtures/media-tools/media-mcp.mjs`, a "studio" that makes silent WAVs
 * and a tiny MP4, and answers a picture by address), and a local https server for that address (its certificate made by
 * the test, trusted by this daemon only, its name pointed at this computer for this daemon only). The person binds the
 * tools as Settings does (`media.tools`, `media.set`). Nothing reaches a service.
 *
 *  (a) `media.tools` lists the connector and its tools; a binding with a mapping that does not fit is refused.
 *  (b) The agent: speech from the tool that writes into the folder made for its call, stored as the artifact's upload
 *      with its provenance; only the bound tool and the voices tool its mapping names are called, and counted as the
 *      artifact's connector calls; the daemon's log and the usage records have neither the words nor the arguments.
 *  (c) Each place a file may come from: a result's audio block, and an https address (fetched, checked).
 *  (d) A tool that answers a path outside the folder made for its call: refused, nothing stored.
 *  (e) A source that binds a tool an agent app lends (`host:`) with no app connected: unavailable with the reason, in
 *      Settings' list and in what the agent is told, and a call says it.
 *  (g) Music, sound effects and video from bound tools: what the agent is told of each (in the status section and the
 *      offers), a music clip written in the folder made for its call, a sound effect from a result block (its length
 *      brought into the mapping's range), a video answered as a task while its job is asked after with the one tool
 *      the mapping names, then stored as an upload with its provenance (the picture it starts on kept whole); only
 *      the bound tools called; no prompt, argument or path in the usage records or the log.
 *  (h) What a request must have and the source cannot do (a seamless loop, a sound track): refused, no tool called.
 *
 * The same without a daemon or a real connector is media-tools.test.ts. (f), a page's picture from the bound tool through
 * the consent dialog, is in Chrome: `e2e/media-tools.test.mjs`.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { selfSignedCert } from '../../../e2e/lib/self-signed-cert.mjs';

const STUDIO = path.join(import.meta.dirname, '..', '..', '..', 'e2e', 'fixtures', 'media-tools', 'media-mcp.mjs');
/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const WORDS = 'The keeper climbs the stair at dusk.';
const T = { timeout: 120_000 };

const speechMap = (args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ speech: { args: { text: '{text}', ...args }, ...extra } });

/** The status section's lines, as an agent reads them in an Artifact result's instructions. */
function statusLines(read: Record<string, any>): string[] {
  const text = String(read.instructions ?? '');
  let at = text.indexOf('# What you can generate into this artifact');
  if (at < 0) at = text.indexOf('# What an artifact of this type can generate');
  assert.ok(at >= 0, 'the section is there');
  return text.slice(at).split('\n').filter((line) => line.startsWith('- '));
}

/** Something listed by its name (a source, a tool, a mapping), and a clip as a call answers it. */
type Named = { name: string } & Record<string, any>;
type Clip = Record<string, any>;

describe('a media source that binds a tool of a connector', () => {
  let daemon: Daemon;
  let state: DaemonState;
  let files: Server;
  let page: { url: string; id: string; root: string };
  let studioLog: string;
  /** Where `say_outside` writes. */
  let outside: string;
  const workspace = tempDir('open-artifacts-studio-ws-');
  /** What the daemon did: its log's lines, the artifact's connector calls, the tasks that ended. */
  const logs: string[] = [];
  const used: Array<Record<string, any>> = [];
  const tasks: Array<Record<string, any>> = [];

  const call = (args: Record<string, unknown>) => daemon.tools.call('Artifact', args, { harness: 'dsh', session: 'media-connector', workspace }) as Promise<Record<string, any>>;
  const media = (args?: Record<string, unknown>) => call({ action: 'call', url: page.url, name: 'media', ...(args ? { args } : {}) });
  const settings = (route: string, body?: Record<string, unknown>) => api<Record<string, any>>(state, route, body);
  const useSpeech = (name: string) => settings('media.set', { name, makeDefault: ['speech'] });
  /** The studio's calls so far: each tool's name and its arguments' names. */
  const studioCalls = (): Array<{ tool: string; args: string[] }> =>
    fs.existsSync(studioLog)
      ? fs.readFileSync(studioLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [];
  /** An upload of the page: a page keeps its bytes as `_blobs/<id>` (another type as `_blobs/<id>.<ext>`). */
  const blobOf = (id: string) => ['', '.wav', '.png'].map((ext) => path.join(page.root, '_blobs', `${id}${ext}`)).find((file) => fs.existsSync(file));
  const blobsOf = () => (fs.existsSync(path.join(page.root, '_blobs')) ? fs.readdirSync(path.join(page.root, '_blobs')) : []);
  /** The usage records, once one names `provider`. */
  const usageOf = async (provider: string): Promise<string> => {
    const dir = path.join(TEST_HOME, 'usage');
    const read = () => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n') : '');
    await until(() => read().includes(`"provider":"${provider}"`), 10_000);
    return read();
  };

  before(async () => {
    for (const name of Object.keys(process.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_|^MINIMAX_/.test(name)) delete process.env[name];
    for (const name of ['OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS', 'OPEN_ARTIFACTS_CONNECTORS']) delete process.env[name];
    process.env.npm_config_registry = 'http://127.0.0.1:9/';

    // The address the picture tool answers: this test's own https server, under a name only this daemon resolves.
    const { cert, key } = selfSignedCert(['files.media.test']);
    files = createServer({ cert, key }, (req, res) => {
      if (req.url === '/a.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
      return res.writeHead(404).end();
    });
    await new Promise<void>((done) => files.listen(0, '127.0.0.1', done));

    const root = tempDir('open-artifacts-studio-');
    studioLog = path.join(root, 'studio-calls.jsonl');
    outside = path.join(root, 'outside');
    const env = { MEDIA_MCP_LOG: studioLog, MEDIA_MCP_FILES: `https://files.media.test:${(files.address() as AddressInfo).port}`, MEDIA_MCP_OUTSIDE: outside };
    fs.writeFileSync(path.join(TEST_HOME, 'connectors.json'), JSON.stringify({ mcpServers: { studio: { command: process.execPath, args: [STUDIO], env } } }));
    const shellDir = path.join(root, 'shell');
    fs.mkdirSync(shellDir);
    daemon = await startDaemon({
      port: 0,
      quiet: true,
      shellDir,
      homeDir: path.join(shellDir, 'no-home'),
      harnessCli: async () => [],
      mediaToolFetch: { ca: cert, resolve: async () => [{ address: '127.0.0.1', family: 4 }], allowPrivateHosts: ['files.media.test'] },
    });
    const libraryEvent = daemon.libraryEvent.bind(daemon);
    daemon.libraryEvent = (event) => {
      if (event.type === 'mcp/used') used.push(event);
      return libraryEvent(event);
    };
    const ends = daemon as unknown as { taskEnded: (typeId: string, body: Record<string, any>) => unknown };
    const taskEnded = ends.taskEnded.bind(daemon);
    ends.taskEnded = (typeId, body) => {
      tasks.push(body);
      return taskEnded(typeId, body);
    };
    const log = daemon.log.bind(daemon);
    daemon.log = (line) => {
      logs.push(String(line));
      return log(line);
    };
    state = (await readDaemon())!;
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Lighthouse', capabilities: { media: true }, open: 'never' });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    const record = daemon.store.require(made.url);
    page = { url: made.url, id: record.id, root: record.root };
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
    files?.close();
  });

  it('(a) the connectors and their tools are listed; a binding whose mapping does not fit is refused', T, async () => {
    const listed = await settings('media.tools', {});
    const studio = listed.servers.find((s: Record<string, any>) => s.server === 'studio');
    assert.equal(studio?.kind, 'connector');
    assert.equal(studio?.available, true);
    assert.deepEqual(studio.tools.map((t: Named) => t.name), ['say_file', 'say_block', 'say_outside', 'draw_url', 'list_voices', 'compose', 'effect', 'film_start', 'film_status', 'secret']);
    assert.ok(listed.presets.some((p: Named) => p.name === 'elevenlabs-speech'));
    const unmapped = await settings('media.set', { name: 'bad', source: { kinds: ['image'], tool: { server: 'studio', name: 'say_file' }, map: speechMap({}) } });
    assert.equal(unmapped.code, 'invalid_argument', JSON.stringify(unmapped));
    assert.match(String(unmapped.message), /nothing of image/, JSON.stringify(unmapped));
    const otherTool = await settings('media.set', { name: 'bad', source: { kinds: ['speech'], tool: { server: 'studio', name: 'say_file' }, preset: 'elevenlabs-speech' } });
    assert.equal(otherTool.code, 'invalid_argument', JSON.stringify(otherTool));
    assert.match(String(otherTool.message), /for a tool named text_to_speech/, JSON.stringify(otherTool));
    assert.equal((await settings('media.list')).sources.some((s: Named) => s.name === 'bad'), false);
  });

  it('(b) the agent speaks through the bound tool: stored as an upload, only the bound tools called, no words in logs or usage', T, async () => {
    const source = { kinds: ['speech'], label: 'Studio voice', tool: { server: 'studio', name: 'say_file' }, map: speechMap({ output_directory: '{outDir}', voice_id: '{voice}' }, { voices: { tool: 'list_voices', items: ['json[*]'], id: 'id', name: 'name' } }), speech: { voice: 'studio-calm' } };
    const saved = await settings('media.set', { name: 'studio-voice', source, makeDefault: ['speech'] });
    const view = saved.sources.find((s: Named) => s.name === 'studio-voice');
    assert.deepEqual(view.tool, { server: 'studio', name: 'say_file' });
    assert.equal(view.available, true);
    // What the agent is told: the source's name and what it can do.
    const offers = await media();
    assert.equal(offers.media?.speech?.name, 'studio-voice', JSON.stringify(offers));
    assert.deepEqual(offers.media.speech.speech?.voices?.map((v: { id: string }) => v.id), ['studio-calm', 'studio-bright']);
    assert.equal(offers.media.speech.speech?.timestamps, false);
    const spoken = await media({ kind: 'speech', lines: [{ text: WORDS }, { text: 'Then the lamp turns.' }] });
    assert.equal(spoken.error, undefined, JSON.stringify(spoken));
    assert.equal(spoken.clips.length, 2);
    for (const clip of spoken.clips) {
      const id = clip.ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
      assert.ok(id, JSON.stringify(clip));
      assert.equal(clip.dur, 1);
      assert.ok(blobOf(id), "the clip is one of the artifact's uploads");
    }
    const provenance = JSON.parse(fs.readFileSync(path.join(page.root, '_blobs', 'media-provenance.json'), 'utf8'));
    assert.ok(JSON.stringify(provenance).includes('studio-voice'), 'its provenance names the source');
    const tools = new Set(studioCalls().map((c) => c.tool));
    assert.deepEqual([...tools].sort(), ['list_voices', 'say_file']);
    assert.deepEqual(studioCalls().find((c) => c.tool === 'say_file')?.args, ['output_directory', 'text', 'voice_id']);
    await until(() => used.some((e) => e.artifactId === page.id && e.server === 'studio' && e.tool === 'say_file'), 5000);
    const usage = await usageOf('studio-voice');
    for (const leak of ['keeper', 'output_directory', 'studio-calls']) {
      assert.equal(usage.includes(leak), false, `no ${leak} in the usage records`);
      assert.equal(logs.some((line) => line.includes(leak)), false, `no ${leak} in the log`);
    }
  });

  it('(c) a file from a result block, and a picture from an https address', T, async () => {
    await settings('media.set', { name: 'studio-block', source: { kinds: ['speech'], tool: { server: 'studio', name: 'say_block' }, map: speechMap({}) } });
    await useSpeech('studio-block');
    const spoken = await media({ kind: 'speech', lines: [{ text: 'From a block.' }] });
    assert.equal(spoken.error, undefined, JSON.stringify(spoken));
    assert.equal(spoken.clips[0].mime, 'audio/wav');
    await settings('media.set', { name: 'studio-pictures', source: { kinds: ['image'], tool: { server: 'studio', name: 'draw_url' }, map: { image: { args: { prompt: '{prompt}' }, result: { from: ['url'] } } } }, makeDefault: ['image'] });
    const drawn = await media({ kind: 'image', prompt: 'A dot' });
    assert.equal(drawn.error, undefined, JSON.stringify(drawn));
    const id = drawn.images[0].ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
    assert.deepEqual(fs.readFileSync(blobOf(id)!), PNG);
    assert.equal(drawn.images[0].w, 1);
  });

  it('(d) a path outside the folder made for the call is refused, and nothing is stored', T, async () => {
    await settings('media.set', { name: 'studio-outside', source: { kinds: ['speech'], tool: { server: 'studio', name: 'say_outside' }, map: speechMap({}, { result: { from: ['dir'], paths: ['structuredContent.path'] } }) } });
    await useSpeech('studio-outside');
    const before = blobsOf().length;
    const refused = await media({ kind: 'speech', lines: [{ text: 'Not from here.' }] });
    assert.equal(refused.error?.code, 'upstream_error', JSON.stringify(refused));
    assert.match(refused.error.message, /outside the folder/);
    assert.ok(fs.existsSync(path.join(outside, 'elsewhere.wav')), 'the tool did write it');
    assert.equal(blobsOf().length, before, 'nothing was stored');
  });

  it('(e) a lent tool with no app connected: unavailable with the reason, told to the agent, and a call says it', T, async () => {
    await settings('media.set', { name: 'app-voice', source: { kinds: ['speech'], tool: { server: 'host:studio-app', name: 'say_block' }, map: speechMap({}) } });
    const listed = await useSpeech('app-voice');
    const view = listed.sources.find((s: Named) => s.name === 'app-voice');
    assert.equal(view.available, false);
    assert.match(view.reason, /No connected agent app lends the MCP server studio-app/);
    const offers = await media();
    assert.equal(offers.media.speech?.name, 'app-voice');
    assert.equal(offers.media.speech?.available, false);
    assert.match(offers.media.speech?.reason ?? '', /No connected agent app lends/);
    const refused = await media({ kind: 'speech', lines: [{ text: 'Hello?' }] });
    assert.equal(refused.error?.code, 'upstream_error', JSON.stringify(refused));
    assert.match(refused.error.message, /No connected agent app lends the MCP server studio-app/);
    await useSpeech('studio-voice');
  });

  it('(g) music, sound effects and a video from bound tools: told, made, the video waited for as a task, stored', T, async () => {
    const music = { kinds: ['music'], label: 'Studio music', tool: { server: 'studio', name: 'compose' }, map: { music: { args: { prompt: '{prompt}', length_ms: '{ms}', instrumental: '{instrumental}', output_directory: '{outDir}' }, caps: { instrumental: true, seconds: { min: 1, max: 30 } }, perCall: 1 } } };
    const sfx = { kinds: ['sfx'], label: 'Studio sounds', tool: { server: 'studio', name: 'effect' }, map: { sfx: { args: { prompt: '{prompt}', seconds: '{seconds}' }, result: { from: ['content'] }, caps: { seconds: { min: 0.5, max: 5 } }, perCall: 1 } } };
    const film = {
      kinds: ['video'],
      label: 'Studio film',
      tool: { server: 'studio', name: 'film_start' },
      map: {
        video: {
          args: { prompt: '{prompt}', start: '{firstFrame}', seconds: { $from: 'seconds', nearest: [2, 4] }, output_directory: '{outDir}' },
          caps: { firstFrame: true, seconds: { min: 2, max: 4 } },
          wait: { tool: 'film_status', args: { job: '{task}', output_directory: '{outDir}' }, task: { places: ['structuredContent.job'] }, pending: { places: ['structuredContent.state'], values: ['running'] }, every: 5 },
        },
      },
    };
    await settings('media.set', { name: 'studio-music', source: music, makeDefault: ['music'] });
    await settings('media.set', { name: 'studio-sounds', source: sfx, makeDefault: ['sfx'] });
    const listed = await settings('media.set', { name: 'studio-film', source: film, makeDefault: ['video'] });
    for (const name of ['studio-music', 'studio-sounds', 'studio-film']) assert.equal(listed.sources.find((s: Named) => s.name === name)?.available, true, name);

    // What the agent is told: each kind from its tool, as from any source.
    const read = await call({ action: 'read', type_url: 'open-artifacts://type/page' });
    const lines = statusLines(read);
    const line = (kind: string) => lines.find((l) => l.startsWith(`- ${kind}:`)) ?? '';
    assert.deepEqual(['music', 'sfx', 'video'].map(line), [
      '- music: Studio music. Up to 4 clips a call; 1–30 s; can be instrumental only.',
      '- sfx: Studio sounds. Up to 4 a call; 0.5–5 s.',
      // A sound track is promised only when the mapping says so.
      '- video: Studio film. Takes minutes (answered as a task); 2–4 s; starts on a picture you give; no sound.',
    ], lines.join('\n'));
    const offers = await media();
    assert.deepEqual([offers.media.music?.name, offers.media.sfx?.name, offers.media.video?.name], ['studio-music', 'studio-sounds', 'studio-film']);
    assert.equal(offers.media.video.video?.firstFrame, true);
    assert.equal(offers.media.video.video?.audio, false);

    // Music: written in the folder made for its call, measured from its own bytes, kept as an upload.
    const theme = await media({ kind: 'music', prompt: 'A calm harbour theme', seconds: 2, instrumental: true });
    assert.equal(theme.error, undefined, JSON.stringify(theme));
    assert.deepEqual(theme.clips.map((c: Clip) => [c.n, c.dur, c.mime]), [[1, 2, 'audio/wav']]);
    assert.ok(blobOf(theme.clips[0].ref.slice('/_blob/'.length)), "the music is one of the artifact's uploads");
    // A sound effect from a result block; 9 seconds is more than the tool takes, so it gets its longest.
    const gull = await media({ kind: 'sfx', prompt: 'A gull cries over the water', seconds: 9 });
    assert.equal(gull.error, undefined, JSON.stringify(gull));
    assert.deepEqual(gull.clips.map((c: Clip) => [c.n, c.dur]), [[1, 5]]);

    // A video that starts on a picture of the page: answered as a task, its job asked after, then kept with the page.
    const still = await media({ kind: 'image', prompt: 'The lamp room at dusk' });
    assert.equal(still.error, undefined, JSON.stringify(still));
    const started = Date.now();
    const shot = await media({ kind: 'video', prompt: 'The lamp turns slowly', seconds: 3.5, firstFrame: still.images[0].ref });
    assert.equal(shot.pending, true, JSON.stringify(shot));
    assert.ok(shot.task, JSON.stringify(shot));
    // The call answers after 3 s, before its job is asked after for the first time (5 s after it began).
    assert.equal(studioCalls().some((c) => c.tool === 'film_status'), false, `answered after ${Date.now() - started} ms`);
    await until(() => tasks.some((t) => t.task === shot.task), 60_000);
    const ended = tasks.find((t) => t.task === shot.task)!;
    assert.equal(ended.error, undefined, JSON.stringify(ended.error));
    assert.ok(Date.now() - started >= 10000, 'asked after twice, 5 s apart at least');
    const clip = ended.result.videos[0];
    assert.deepEqual([clip.w, clip.h, clip.dur, clip.audio, clip.mime], [64, 36, 4, false, 'video/mp4'], JSON.stringify(clip));
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.ok(blobOf(clip.ref.slice('/_blob/'.length)), "the clip is one of the artifact's uploads");
    const provenance = JSON.parse(fs.readFileSync(path.join(page.root, '_blobs', 'media-provenance.json'), 'utf8'));
    const made = provenance.files[clip.ref];
    assert.equal(made?.kind, 'video', JSON.stringify(provenance).slice(0, 600));
    assert.equal(made.source, 'Studio film');
    assert.equal(made.request.firstFrame, still.images[0].ref, 'the picture it started on is kept whole');
    assert.equal(made.request.prompt, 'The lamp turns slowly');
    assert.equal(provenance.files[theme.clips[0].ref]?.kind, 'music');

    // Only the bound tools, and the one tool the video's mapping asks after; the video's arguments by name only.
    const calls = studioCalls();
    const film_ = calls.filter((c) => c.tool === 'film_start' || c.tool === 'film_status');
    assert.deepEqual(film_.map((c) => c.tool), ['film_start', 'film_status', 'film_status']);
    assert.deepEqual(film_[0].args, ['output_directory', 'prompt', 'seconds', 'start']);
    assert.deepEqual(film_[1].args, ['job', 'output_directory']);
    assert.equal(calls.some((c) => c.tool === 'secret'), false);
    await until(() => used.some((e) => e.artifactId === page.id && e.tool === 'film_status'), 5000);
    const usage = await usageOf('studio-film');
    const records = usage.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(records.filter((r) => r.kind === 'video').map((r) => [r.provider, r.code, r.units]), [['studio-film', 'ok', { seconds: 4, pixels: 64 * 36 }]]);
    // `open-artifacts-media-` is the folder made for a call.
    for (const leak of ['harbour', 'gull', 'lamp turns', 'output_directory', 'job-', 'open-artifacts-media-']) {
      assert.equal(usage.includes(leak), false, `no ${leak} in the usage records`);
      assert.equal(logs.some((l) => l.includes(leak)), false, `no ${leak} in the log`);
    }
  });

  it('(h) what a request must have and the source cannot do is refused before any tool is called', T, async () => {
    const before = studioCalls().length;
    const loop = await media({ kind: 'sfx', prompt: 'Rain on the roof', loop: true });
    assert.equal(loop.error?.code, 'unsupported', JSON.stringify(loop));
    assert.match(loop.error.message, /seamless loops/);
    const sound = await media({ kind: 'video', prompt: 'Waves', audio: true });
    assert.equal(sound.error?.code, 'unsupported', JSON.stringify(sound));
    assert.match(sound.error.message, /without sound/);
    assert.equal(studioCalls().length, before, 'no tool was called');
  });
});
