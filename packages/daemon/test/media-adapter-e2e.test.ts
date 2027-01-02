/**
 * An agent app's adapter as a media source (`caps.media`, `media.create`) against an in-process daemon and built
 * Whiteboard / Motion types, with a harness-kit adapter making pictures, music and video locally.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import type { DaemonState, SessionRef, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BUILTIN_TYPES = path.join(REPO, 'artifact-types');
const APP = 'e2e-media-app';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const missing = ['whiteboard', 'motion'].filter((type) => !fs.existsSync(path.join(BUILTIN_TYPES, type, 'scripts', 'cli.mjs')));
const skip = missing.length ? `not built (npm run build): ${missing.join(', ')}` : false;

function wav(seconds: number): Buffer {
  const data = Math.round(seconds * 16000) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  return b;
}
const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom', 'ascii'), Buffer.from([0, 0, 2, 0])]);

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

describe("an agent app's adapter as a media source", { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let kit: Harness;
  let workspace: string;
  let own: SessionRef;
  let other: SessionRef;
  let otherBoard: Record<string, any>;
  const asked: Array<{ request: Record<string, any>; artifact?: string; session?: string | null; outDir?: string }> = [];

  const tool = (caller: SessionRef, name: string, args: Record<string, unknown>) =>
    api<ToolCallResult & Record<string, any>>(state, 'tools.call', { name, arguments: args, caller });
  const media = (caller: SessionRef, url: string, args?: Record<string, unknown>) =>
    tool(caller, 'Artifact', { action: 'call', url, name: 'media', ...(args ? { args } : {}) });
  const cli = (args: string[]) => runTestCli(args, { cwd: workspace });

  before(async () => {
    const root = tempDir('open-artifacts-media-adapter-');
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

    kit = await createHarness({
      harness: APP,
      agentName: 'E2E Media App',
      home: TEST_HOME,
      autoStart: false,
      media: {
        image: {
          caps: { aspects: ['1:1'], maxCount: 1 },
          run: async (request, context) => {
            asked.push({ request, artifact: context.artifact, session: context.session, outDir: context.outDir });
            context.onProgress(1, 1, 'Drawn');
            fs.writeFileSync(path.join(context.outDir, 'kite.png'), PNG);
            return { files: [{ path: 'kite.png' }], model: 'e2e-image-1' };
          },
        },
        music: {
          caps: { instrumental: true, seconds: { min: 0.5, max: 10 } },
          run: async (request, context) => {
            asked.push({ request, session: context.session });
            fs.writeFileSync(path.join(context.outDir, 'bed.wav'), wav(0.5));
            return { files: [{ path: 'bed.wav', n: 1 }], model: 'e2e-music-1' };
          },
        },
        video: {
          caps: { aspects: ['16:9'], resolutions: ['360p'], seconds: { min: 2, max: 4 }, audio: true },
          run: async (request, context) => {
            asked.push({ request, session: context.session });
            context.onProgress(0, undefined, 'queued');
            fs.writeFileSync(path.join(context.outDir, 'shot.mp4'), MP4_HEAD);
            return { files: [{ path: 'shot.mp4', w: 640, h: 360, dur: 4 }], model: 'e2e-video-1', revisedPrompt: `${request.prompt}, wide` };
          },
        },
      },
    });
    own = { harness: APP, session: 'media-app-1', workspace };
    await kit.attach({ session: own.session!, workspace, title: 'Media app chat' });
    other = { harness: 'e2e', session: 'other-1', workspace };
  });

  after(async () => {
    kit?.close();
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) its own artifact: named as the image source, a picture made and kept, the usage names the app', async () => {
    const board = await tool(own, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Kite board', folder: 'kite-board', open: 'never' });
    assert.equal(board.error, undefined, JSON.stringify(board.error));
    assert.equal(board.media?.image?.name, `harness:${APP}`, JSON.stringify(board.media));
    assert.equal(board.media?.image?.via, 'app');
    assert.equal(board.media?.image?.source, 'E2E Media App');
    assert.equal(board.media?.speech, null, 'it makes no speech');

    const drawn = await media(own, board.url, { kind: 'image', prompt: 'A red kite', aspect: '16:9' });
    assert.equal(drawn.error, undefined, JSON.stringify(drawn));
    assert.equal(drawn.images.length, 1);
    assert.deepEqual([drawn.images[0].w, drawn.images[0].h], [1, 1]);
    const id = drawn.images[0].ref.match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
    assert.ok(id && fs.existsSync(path.join(board.root, '_blobs', `${id}.png`)), "the picture is one of the artifact's uploads");
    const last = asked.at(-1)!;
    assert.equal(last.request.prompt, 'A red kite');
    assert.equal(last.request.aspect, undefined, 'an aspect it does not make is dropped');
    assert.equal(last.artifact, 'Kite board');
    assert.equal(last.session, own.session);
    assert.equal(fs.existsSync(last.outDir!), false, "the call's folder is gone");
    const records = fs.readFileSync(path.join(TEST_HOME, 'usage', 'models.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const record = records.at(-1);
    assert.deepEqual([record.kind, record.provider, record.way, record.source, record.model, record.code], ['image', `harness:${APP}`, 'adapter', 'E2E Media App', 'e2e-image-1', 'ok']);
    assert.ok(!JSON.stringify(records).includes('red kite'), 'no prompt in the usage log');
  });

  it("(b) another app's artifact: not answered until the person chooses the app; list and doctor name it", async () => {
    otherBoard = await tool(other, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Other board', folder: 'other-board', open: 'never' });
    assert.equal(otherBoard.error, undefined, JSON.stringify(otherBoard.error));
    assert.equal(otherBoard.media?.image, null, "another app's quota is not offered");
    const refused = await media(other, otherBoard.url, { kind: 'image', prompt: 'x' });
    assert.equal(refused.error?.code, 'no_source', JSON.stringify(refused));
    assert.match(String(refused.error?.fix), new RegExp(`harness:${APP}`));

    const set = await api<Record<string, any>>(state, 'media.set', { name: `harness:${APP}`, makeDefault: ['image'] });
    assert.equal(set.default?.image, `harness:${APP}`, JSON.stringify(set));
    const madeAgain = await media(other, otherBoard.url, { kind: 'image', prompt: 'A blue kite' });
    assert.equal(madeAgain.error, undefined, JSON.stringify(madeAgain));
    assert.equal(asked.at(-1)!.session, undefined, 'no session of another app is handed');

    const listed = await cli(['media', 'list']);
    assert.equal(listed.code, 0, listed.stderr);
    assert.match(listed.stdout, new RegExp(`harness:${APP}: E2E Media App, the agent app's adapter, image`));
    const doctor = await cli(['doctor', '--harness', APP]);
    assert.match(doctor.stdout, /makes image, music, video for artifacts by its adapter/);
  });

  it('(d) music and video from the app: named as their source, measured, the aspect it makes, counted', async () => {
    const film = await tool(own, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Kite film', folder: 'kite-film', open: 'never' });
    assert.equal(film.error, undefined, JSON.stringify(film.error));
    assert.equal(film.media?.music?.name, `harness:${APP}`, JSON.stringify(film.media));
    assert.equal(film.media?.video?.via, 'app');
    assert.equal(film.media?.sfx, null, 'it makes no sound effects');

    const bed = await media(own, film.url, { kind: 'music', prompt: 'a calm bed', seconds: 1, instrumental: true });
    assert.equal(bed.error, undefined, JSON.stringify(bed));
    assert.deepEqual(bed.clips.map((c: { n: number; dur: number; mime: string }) => [c.n, c.dur, c.mime]), [[1, 0.5, 'audio/wav']]);
    assert.equal(bed.model, 'e2e-music-1');
    assert.equal(asked.at(-1)!.request.instrumental, true);

    const pending = await media(own, film.url, { kind: 'video', prompt: 'a kite climbing', seconds: 4, aspect: '21:9', quality: 'draft' });
    const shot = await mediaTask(pending, () => tool(own, 'Artifact', { action: 'list' }));
    assert.equal(shot.error, undefined, JSON.stringify(shot));
    assert.equal(asked.at(-1)!.request.aspect, '16:9', 'the nearest aspect it makes');
    assert.equal(asked.at(-1)!.session, own.session);
    assert.deepEqual([shot.videos[0].w, shot.videos[0].h, shot.videos[0].dur, shot.videos[0].mime], [640, 360, 4, 'video/mp4'], JSON.stringify(shot));
    assert.equal(shot.revisedPrompt, 'a kite climbing, wide');
    const records = fs.readFileSync(path.join(TEST_HOME, 'usage', 'models.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const made = records.filter((r) => r.kind === 'music' || r.kind === 'video').map((r) => [r.kind, r.way, r.model, r.units]);
    assert.deepEqual(made, [
      ['music', 'adapter', 'e2e-music-1', { seconds: 0.5 }],
      ['video', 'adapter', 'e2e-video-1', { seconds: 4, pixels: 640 * 360 }],
    ]);

    const none = await media(own, film.url, { kind: 'sfx', prompt: 'a door' });
    assert.equal(none.error?.code, 'no_source', JSON.stringify(none));
  });

  it('(c) the app goes: listed as not connected, and a call says so; no other source steps in', async () => {
    kit.close();
    let list: { sources: Array<{ name: string; available?: boolean; reason?: string }> } | undefined;
    await until(async () => {
      const current = await api<{ sources: Array<{ name: string; available?: boolean; reason?: string }> }>(state, 'media.list');
      list = current;
      return current.sources.find((s) => s.name === `harness:${APP}`)?.available === false;
    }, 15_000);
    assert.match(list!.sources.find((s) => s.name === `harness:${APP}`)!.reason!, /not connected/);
    const failed = await media(other, otherBoard.url, { kind: 'image', prompt: 'x' });
    assert.equal(failed.error?.code, 'upstream_error', JSON.stringify(failed));
    assert.match(failed.error.message, /not connected/);
  });
});
