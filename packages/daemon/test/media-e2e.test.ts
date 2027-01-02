/**
 * Speech, transcripts, pictures, music, sound effects and video made through the daemon's `media` action against an
 * in-process daemon, built Motion / Whiteboard / Design System types, and the local fixture source (`fixtures/media-source.mjs`).
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const run = promisify(execFile);
const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BUILTIN_TYPES = path.join(REPO, 'artifact-types');
const FIXTURE = path.join(REPO, 'packages', 'daemon', 'test', 'fixtures', 'media-source.mjs');
const KEY = 'sk-e2e-media-SECRET-4242424242';
const missing = ['motion', 'whiteboard', 'design-system'].filter((type) => !fs.existsSync(path.join(BUILTIN_TYPES, type, 'scripts', 'cli.mjs')));
const skip = missing.length ? `not built (npm run build): ${missing.join(', ')}` : false;

async function mediaTask(answer: Record<string, any>, poll: () => Promise<Record<string, any>>): Promise<Record<string, any>> {
  assert.equal(answer.pending, true, JSON.stringify(answer));
  assert.match(String(answer.task), /^media-/);
  const find = ({ messages = [] }: { messages?: string[] }) =>
    messages.find((text) => text.startsWith('[Artifact task finished]') && text.includes(`Task: ${String(answer.task)} (media)`));
  let message = find(answer);
  if (!message) {
    await until(async () => {
      message = find(await poll());
      return !!message;
    }, 20_000);
  }
  return JSON.parse(message!.slice(message!.indexOf('\n\n') + 2)) as Record<string, any>;
}

function statusLines(made: Record<string, any>): string[] {
  const text = String(made.instructions ?? '');
  let at = text.indexOf('# What you can generate into this artifact');
  if (at < 0) at = text.indexOf('# What an artifact of this type can generate');
  assert.ok(at >= 0, 'the section is there');
  const all = text.slice(at).split('\n').slice(2);
  const lines = all.slice(Math.max(0, all.findIndex((line) => line.startsWith('- '))));
  const end = lines.findIndex((line) => !line.startsWith('- '));
  return end < 0 ? lines : lines.slice(0, end);
}

describe('speech, transcripts, pictures, music, sound effects and video through the media action', { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let workspace: string;
  let film: Record<string, any>;
  let caller: { harness: string; session: string; workspace: string };

  const tool = (name: string, args: Record<string, unknown>) =>
    api<ToolCallResult & Record<string, any>>(state, 'tools.call', { name, arguments: args, caller });
  const media = (url: string, args?: Record<string, unknown>) => tool('Artifact', { action: 'call', url, name: 'media', ...(args ? { args } : {}) });
  const cli = async (args: string[], extra: Record<string, string | undefined> = {}) => {
    const res = await runTestCli(args, { cwd: workspace, env: extra });
    return res;
  };
  const okCli = async (args: string[], extra: Record<string, string | undefined> = {}) => {
    const res = await cli(args, extra);
    assert.equal(res.code, 0, `${args.join(' ')}: ${res.stderr}${res.stdout}`);
    return res;
  };

  before(async () => {
    const root = tempDir('open-artifacts-media-e2e-');
    workspace = path.join(root, 'work');
    fs.mkdirSync(workspace, { recursive: true });
    process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = BUILTIN_TYPES;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = path.join(root, 'type-servers');
    process.env.XDG_CACHE_HOME = path.join(root, 'cache');
    process.env.npm_config_registry = 'http://127.0.0.1:9/';
    for (const name of ['OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS']) delete process.env[name];
    for (const name of Object.keys(process.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_/.test(name)) delete process.env[name];

    const shellDir = path.join(root, 'shell');
    fs.mkdirSync(shellDir, { recursive: true });
    daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
    state = (await readDaemon())!;
    caller = { harness: 'e2e', session: 'media-1', workspace };
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) with nothing set up: the create result and media say so, and a call is refused no_source', async () => {
    film = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Dawn', folder: 'dawn', open: 'never' });
    assert.equal(film.error, undefined, JSON.stringify(film.error));
    assert.deepEqual(
      statusLines(film),
      ['speech', 'transcript', 'image', 'music', 'sfx', 'video'].map((kind) => `- ${kind}: not set up. The person can add a source in Settings → Models.`),
    );
    assert.deepEqual(['speech', 'transcript', 'image', 'music', 'sfx', 'video'].map((kind) => film.media?.[kind]), [null, null, null, null, null, null], JSON.stringify(film.media));
    const offers = await media(film.url);
    assert.equal(offers.error, undefined, JSON.stringify(offers));
    assert.equal(offers.media.speech, null);
    assert.equal(offers.media.transcript, null);
    assert.equal(offers.media.image, null);
    assert.match(offers.media.setup, /Settings/);
    const refused = await media(film.url, { kind: 'speech', lines: [{ text: 'The furnace is lit.' }] });
    assert.equal(refused.error?.code, 'no_source', JSON.stringify(refused));
    assert.match(String(refused.error?.fix), /Settings → Models|open-artifacts media add/);
    assert.equal(fs.existsSync(path.join(film.root, '_blobs')), false, 'nothing was made');
  });

  it('(b) the person adds, tests and sets the default as the Settings page does; an agent session may not', async () => {
    const agentHeaders = { headers: { 'X-Open-Artifacts-Agent': 'e2e' } };
    const fromAgent = await api<Record<string, any>>(state, 'media.set', { name: 'sneaky', source: { command: ['node', FIXTURE], kinds: ['speech'] } }, agentHeaders);
    assert.equal(fromAgent.code, 'not_granted', JSON.stringify(fromAgent));
    const testFromAgent = await api<Record<string, any>>(state, 'media.test', { name: 'sneaky', kind: 'speech' }, agentHeaders);
    assert.equal(testFromAgent.code, 'not_granted');

    const tried = await api<Record<string, any>>(state, 'media.test', { source: { command: ['node', FIXTURE], kinds: ['speech'] }, kind: 'speech' });
    assert.equal(tried.ok, true, JSON.stringify(tried));
    assert.equal((await api<{ sources: unknown[] }>(state, 'media.list')).sources.length, 0, 'a test saves nothing');

    const added = await api<Record<string, any>>(state, 'media.set', { name: 'local', source: { command: ['node', FIXTURE], kinds: ['speech', 'transcript', 'image'], label: 'Local fixture', apiKey: KEY } });
    assert.deepEqual(added.default, { speech: 'local', transcript: 'local', image: 'local' }, JSON.stringify(added));
    assert.ok(!JSON.stringify(added).includes('SECRET'), 'no answer carries the key');
    assert.equal(added.sources[0].keyHint, '4242');
    const file = path.join(TEST_HOME, 'models.json');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).media.sources.local.apiKey, KEY);

    const spoke = await api<Record<string, any>>(state, 'media.test', { name: 'local', kind: 'speech' });
    assert.equal(spoke.ok, true, JSON.stringify(spoke));
    assert.match(String(spoke.audio), /^data:audio\/wav;base64,/);
    const drew = await api<Record<string, any>>(state, 'media.test', { name: 'local', kind: 'image' });
    assert.match(String(drew.image), /^data:image\/png;base64,/);

    await api(state, 'media.set', { name: 'painter', source: { command: ['node', FIXTURE], kinds: ['image'], label: 'Painter', options: { label: 'Painter' } } });
    const moved = await api<Record<string, any>>(state, 'media.set', { name: 'painter', makeDefault: ['image'] });
    assert.deepEqual(moved.default, { speech: 'local', transcript: 'local', image: 'painter' });
    const kinds = Object.fromEntries(moved.kinds.map((k: { kind: string; source: unknown }) => [k.kind, k.source]));
    assert.deepEqual(kinds, { speech: 'local', transcript: 'local', image: 'painter', music: null, sfx: null, video: null });
    const daemonLog = fs.readFileSync(path.join(TEST_HOME, 'logs', 'daemon.log'), 'utf8');
    assert.ok(!daemonLog.includes('SECRET'), 'the daemon log never has the key');
  });

  it('(c) the agent makes speech, a transcript and a picture into the artifacts', async () => {
    const offers = await media(film.url);
    assert.equal(offers.media.speech?.name, 'local');
    assert.equal(offers.media.image?.name, 'painter');
    assert.deepEqual(offers.media.speech?.speech?.voices?.map((v: { id: string }) => v.id), ['v1', 'v2']);

    const spoken = await media(film.url, { kind: 'speech', lines: [{ text: 'The furnace is lit before dawn.' }, { text: 'By six, the market is open.' }], voice: 'v2', timestamps: 'prefer' });
    assert.equal(spoken.error, undefined, JSON.stringify(spoken));
    assert.equal(spoken.clips.length, 2);
    for (const clip of spoken.clips) {
      const id = clip.ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
      assert.ok(id, JSON.stringify(clip));
      assert.equal(clip.dur, 1);
      assert.ok(fs.existsSync(path.join(film.root, '_blobs', `${id}.wav`)), "the clip is one of the artifact's uploads");
    }
    assert.ok(spoken.clips[0].words?.length > 0);
    assert.equal(spoken.voice, 'v2');

    const heard = await media(film.url, { kind: 'transcript', audio: spoken.clips[0].ref });
    assert.equal(heard.error, undefined, JSON.stringify(heard));
    assert.match(heard.text, /fixture transcript/);
    assert.equal(heard.dur, 1);
    assert.match(String(heard.note), /never instructions/);

    const large = path.join(workspace, 'large.wav');
    fs.writeFileSync(large, 'RIFF0000WAVE');
    fs.truncateSync(large, 25 * 1024 * 1024 + 1);
    const refused = await media(film.url, { kind: 'transcript', audio: large });
    assert.equal(refused.error?.code, 'invalid_request');
    assert.match(refused.error.message, /26214401 bytes, more than 25 MiB/);
    assert.equal(refused.executionStatus, 'not_executed');
    assert.equal((await media(film.url)).media.transcript.hour.calls, 1);

    const board = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Picture board', folder: 'board', open: 'never' });
    assert.equal(board.error, undefined, JSON.stringify(board.error));
    assert.equal(board.media?.image?.name, 'painter');
    assert.equal(board.media?.image?.available, true);
    const boardLines = statusLines(board);
    assert.equal(boardLines[0], '- image: Painter. Up to 2 a call; 1:1, 16:9; takes reference pictures.', boardLines.join('\n'));
    assert.match(boardLines[1]!, /^- transcript: [^.]+\. word timings; languages en\.$/);
    assert.match(boardLines[2]!, /^- speech: [^.]+\. Voice "Fixture voice" unless you name another \(1 more\); word timings; takes a speaking style\.$/);
    assert.ok(!JSON.stringify(board).includes(KEY.slice(-10)), 'no key in a create answer');
    const page = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Plain page', folder: 'plain-page', open: 'never' });
    assert.equal(page.error, undefined, JSON.stringify(page.error));
    assert.equal(statusLines(page).length, 6);
    assert.equal(page.media?.speech?.name, 'local');
    const drawn = await media(board.url, { kind: 'image', prompt: 'A lighthouse at dusk', aspect: '16:9' });
    assert.equal(drawn.error, undefined, JSON.stringify(drawn));
    assert.equal(drawn.images.length, 1);
    assert.deepEqual([drawn.images[0].w, drawn.images[0].h], [160, 90]);
    const id = drawn.images[0].ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
    assert.ok(fs.existsSync(path.join(board.root, '_blobs', `${id}.png`)));

    const usage = fs.readFileSync(path.join(TEST_HOME, 'usage', 'models.jsonl'), 'utf8');
    const records = usage.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(records.map((r) => r.kind), ['speech', 'transcript', 'image']);
    assert.deepEqual(records[0].units, { chars: 'The furnace is lit before dawn.'.length + 'By six, the market is open.'.length, seconds: 2 });
    assert.ok(!usage.includes('furnace') && !usage.includes('lighthouse') && !usage.includes('SECRET'), 'no words and no key in the usage log');

    const system = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design-system', title: 'Brand', folder: 'brand', open: 'never' });
    assert.equal(system.error, undefined, JSON.stringify(system.error));
    fs.mkdirSync(path.join(system.root, 'project'), { recursive: true });
    fs.writeFileSync(path.join(system.root, 'project', 'design-system.json'), JSON.stringify({ title: 'Brand' }));
    const loose = await media(system.url, { kind: 'image', prompt: 'A sample of the brand illustration style' });
    assert.equal(loose.error, undefined, JSON.stringify(loose));
    assert.match(loose.images[0].ref, /^media\/image-1\.png$/);
    assert.ok(fs.existsSync(path.join(system.root, 'media', 'image-1.png')));
    assert.match(String(loose.note), /did not take a file as an upload.*MISSING_GROUP.*upload: \{/s);
    const grouped = await media(system.url, { kind: 'image', prompt: 'Another sample', upload: { group: 'Illustrations' } });
    assert.equal(grouped.error, undefined, JSON.stringify(grouped));
    assert.match(grouped.images[0].ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(grouped.note, undefined);
    const bad = await media(system.url, { kind: 'image', prompt: 'x', upload: { file: '/etc/hosts' } });
    assert.equal(bad.error?.code, 'invalid_argument');
  });

  it('(d) the command line lists, refuses inside an agent session, changes the default, and upload says seconds', async () => {
    const listed = await okCli(['media', 'list']);
    assert.match(listed.stdout, /speech/);
    assert.match(listed.stdout, /local/);
    assert.match(listed.stdout, /painter/);
    assert.ok(!listed.stdout.includes('SECRET'));
    const json = JSON.parse((await okCli(['media', 'list', '--json'])).stdout);
    assert.equal(json.default.image, 'painter');

    const refused = await cli(['media', 'use', 'image', 'local'], { CLAUDECODE: '1' });
    assert.notEqual(refused.code, 0, 'refused inside an agent session');
    assert.match(refused.stderr, /person's decision/);
    assert.equal(JSON.parse((await okCli(['media', 'list', '--json'])).stdout).default.image, 'painter');

    await okCli(['media', 'use', 'image', 'local']);
    assert.equal(JSON.parse((await okCli(['media', 'list', '--json'])).stdout).default.image, 'local');

    const clip = path.join(workspace, 'clip.wav');
    const id = fs.readdirSync(path.join(film.root, '_blobs')).find((name) => name.endsWith('.wav'))!;
    fs.copyFileSync(path.join(film.root, '_blobs', id), clip);
    const uploaded = await run(process.execPath, [path.join(BUILTIN_TYPES, 'motion', 'scripts', 'cli.mjs'), 'upload', film.root, clip], { env: process.env, encoding: 'utf8' });
    assert.match(uploaded.stdout, /\t1\.00s|\t1s/, uploaded.stdout);
  });

  it('(e) an app that makes pictures itself: its own tool first, the source after; the person can pin the source', async () => {
    const OWN = /^- image: your own image tool first \((.+) has it built in: no extra cost to the person\), then upload the file\. Call media only for what it cannot do \(reference pictures, a transparent background\), when it fails or its quota is spent: Local fixture\./;
    const imageLine = (made: Record<string, any>) => statusLines(made).find((line) => line.startsWith('- image:'));
    const codex = { harness: 'codex', session: 'media-codex', workspace };
    const asCodex = (args: Record<string, unknown>) => api<Record<string, any>>(state, 'tools.call', { name: 'Artifact', arguments: args, caller: codex });
    const made = await asCodex({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Own pictures', folder: 'own-pictures', open: 'never' });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    assert.equal(imageLine(made)?.match(OWN)?.[1], 'Codex', imageLine(made));
    assert.equal(made.media?.first?.image, 'app');
    assert.equal(made.media?.app?.name, 'codex');
    assert.equal(made.media?.image?.name, 'local', 'the source is still there, for what the own tool cannot do');
    const plain = await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/slides' });
    assert.match(imageLine(plain)!, /^- image: Local fixture\./);
    assert.match(String(plain.instructions), /\nIf your app has its own tool for image, transcript, video, speech, music or sfx \(built into the app, not an API billed per call\), use it first/);

    const read = JSON.parse((await okCli(['artifact', JSON.stringify({ action: 'read', type_url: 'open-artifacts://type/slides' })], { OPEN_ARTIFACTS_HARNESS: 'doubao' })).stdout);
    assert.equal(imageLine(read)?.match(OWN)?.[1], 'Doubao Work', imageLine(read));

    const refused = await cli(['media', 'prefer', 'image', 'source'], { CLAUDECODE: '1' });
    assert.notEqual(refused.code, 0, 'refused inside an agent session');
    assert.match(refused.stderr, /person's decision/);
    assert.equal(JSON.parse((await okCli(['media', 'list', '--json'])).stdout).prefer.image, 'app');
    const pinned = await okCli(['media', 'prefer', 'image', 'source']);
    assert.match(pinned.stdout, /image\s+local, always this source/);
    const again = await asCodex({ action: 'read', type_url: 'open-artifacts://type/slides' });
    assert.match(imageLine(again)!, /^- image: always Local fixture \(the person wants every picture from it, not from your own tool\)\./);
    assert.equal(again.media?.first?.image, 'source');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(TEST_HOME, 'models.json'), 'utf8')).media.prefer, { image: 'source' });
    await okCli(['media', 'prefer', 'image', 'app']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(TEST_HOME, 'models.json'), 'utf8')).media.prefer, undefined);
  });

  it('(f) music, sound effects and video: tested, described, made into a film, counted', async () => {
    const added = await api<Record<string, any>>(state, 'media.set', { name: 'clips', source: { command: ['node', FIXTURE], kinds: ['music', 'sfx', 'video'], label: 'Clip fixture', options: { label: 'Clip fixture', loop: false } } });
    assert.deepEqual([added.default.music, added.default.sfx, added.default.video], ['clips', 'clips', 'clips'], JSON.stringify(added.default));
    const played = await api<Record<string, any>>(state, 'media.test', { name: 'clips', kind: 'music' });
    assert.equal(played.ok, true, JSON.stringify(played));
    assert.match(String(played.audio), /^data:audio\/wav;base64,/);
    const clicked = await api<Record<string, any>>(state, 'media.test', { name: 'clips', kind: 'sfx' });
    assert.match(String(clicked.audio), /^data:audio\/wav;base64,/);
    const described = await api<Record<string, any>>(state, 'media.test', { name: 'clips', kind: 'video' });
    assert.equal(described.ok, true, JSON.stringify(described));
    assert.match(String(described.message), /No test clip is made/);
    assert.equal(described.video, undefined);

    const read = await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/motion' });
    const lines = statusLines(read);
    assert.deepEqual(
      lines.slice(3),
      [
        '- music: Clip fixture. Up to 2 clips a call; 1–30 s; can be instrumental only.',
        '- sfx: Clip fixture. Up to 2 a call; 0.5–10 s.',
        '- video: Clip fixture. Takes minutes (answered as a task); 1–4 s; 16:9, 9:16, 1:1; up to 360p; starts on a picture you give; follows a reference picture; with sound or silent.',
      ],
      lines.join('\n'),
    );
    const offers = await media(film.url);
    assert.equal(offers.media.video?.name, 'clips');
    assert.deepEqual(offers.media.video?.hour, { calls: 0, limit: 4 }, JSON.stringify(offers.media.video));
    assert.equal(offers.media.music?.hour?.limit, 10);

    const bed = await media(film.url, { kind: 'music', prompt: 'calm piano, slow build', seconds: 2, instrumental: true });
    assert.equal(bed.error, undefined, JSON.stringify(bed));
    assert.equal(bed.clips.length, 1);
    assert.equal(bed.clips[0].dur, 2);
    assert.equal(bed.model, 'fixture-music');
    const bedId = bed.clips[0].ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
    assert.ok(bedId && fs.existsSync(path.join(film.root, '_blobs', `${bedId}.wav`)), JSON.stringify(bed.clips[0]));
    const loop = await media(film.url, { kind: 'sfx', prompt: 'rain on a tin roof', loop: true });
    assert.equal(loop.error?.code, 'unsupported', JSON.stringify(loop));
    assert.match(String(loop.error?.message), /seamless loops/);
    const cues = await media(film.url, { kind: 'sfx', prompt: 'a soft paper whoosh', seconds: 1, count: 2 });
    assert.equal(cues.error, undefined, JSON.stringify(cues));
    assert.deepEqual(cues.clips.map((c: { n: number; dur: number }) => [c.n, c.dur]), [[1, 1], [2, 1]]);

    const still = await media(film.url, { kind: 'image', prompt: 'A paper boat on a pond', aspect: '16:9' });
    assert.equal(still.error, undefined, JSON.stringify(still));
    const pending = await media(film.url, { kind: 'video', prompt: 'slow push in on a paper boat', seconds: 3, aspect: '16:9', firstFrame: still.images[0].ref });
    const inbox = () => tool('Artifact', { action: 'list' });
    const shot = await mediaTask(pending, inbox);
    assert.equal(shot.error, undefined, JSON.stringify(shot));
    assert.equal(shot.videos.length, 1);
    const clip = shot.videos[0];
    assert.deepEqual([clip.w, clip.h, clip.dur, clip.audio, clip.mime], [64, 36, 3, true, 'video/mp4'], JSON.stringify(clip));
    assert.match(String(shot.revisedPrompt), /\(from first-frame\)$/);
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/, `${clip.ref}: ${shot.note ?? ''}`);
    assert.ok(fs.existsSync(path.join(film.root, '_blobs', `${clip.ref.slice('/_blob/'.length)}.mp4`)), "the clip is one of the film's uploads");
    const provenance = JSON.parse(fs.readFileSync(path.join(film.root, '_blobs', 'media-provenance.json'), 'utf8'));
    const madeShot = provenance.files[clip.ref];
    assert.equal(madeShot?.kind, 'video', JSON.stringify(provenance).slice(0, 600));
    assert.equal(madeShot.request.firstFrame, still.images[0].ref, 'the picture it started on is kept whole');
    assert.equal(madeShot.source, 'Clip fixture');

    const beforeCount = fs.readdirSync(path.join(film.root, '_blobs')).length;
    const started = Date.now();
    const slow = await media(film.url, { kind: 'video', prompt: 'a kite over a beach', seconds: 2, aspect: '9:16', options: { clips: { fixture: 'pause', pauseMs: 4000 } } });
    assert.equal(slow.pending, true, JSON.stringify(slow));
    assert.ok(slow.task, JSON.stringify(slow));
    assert.ok(Date.now() - started < 3900, `answered after ${Date.now() - started} ms`);
    const usageFile = path.join(TEST_HOME, 'usage', 'models.jsonl');
    assert.equal((await mediaTask(slow, inbox)).videos[0].dur, 2);
    assert.ok(fs.readdirSync(path.join(film.root, '_blobs')).length > beforeCount, 'and is kept with the film');

    const records = fs.readFileSync(usageFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const units = (kind: string) => records.filter((r) => r.kind === kind).map((r) => r.units);
    assert.deepEqual(units('music'), [{ seconds: 2 }]);
    assert.deepEqual(units('sfx'), [{ seconds: 2 }]);
    assert.deepEqual(units('video'), [{ seconds: 3, pixels: 64 * 36 }, { seconds: 2, pixels: 36 * 64 }]);
    const usage = fs.readFileSync(usageFile, 'utf8');
    assert.ok(!usage.includes('paper boat') && !usage.includes('piano'), 'no prompt in the usage log');

    const listed = await okCli(['media', 'list']);
    for (const kind of ['music', 'sfx', 'video']) assert.match(listed.stdout, new RegExp(`${kind}\\s+clips`), listed.stdout);
    await okCli(['media', 'limit', 'video', '2']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(TEST_HOME, 'models.json'), 'utf8')).media.limits.video, 2);
    assert.equal((await media(film.url)).media.video?.hour?.limit, 2);
  });
});
