/**
 * `open-artifacts media`: what each subcommand asks the daemon, that every one but `list` is the person's (refused
 * inside an agent session before any call), that a key comes from a variable's name or standard input and never from
 * the command line, and the list's words, which never carry a key.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MediaListResponse } from '@openartifactsai/protocol';
import { mediaCommand, mediaListText, mediaToolsText, type MediaCommandIo } from '../src/cli-media.ts';

const LIST: MediaListResponse = {
  sources: [
    { name: 'voice', label: 'Voice', provider: 'acme', kinds: ['speech'], hasKey: true, keyHint: 'abcd', remote: true },
    { name: 'mine', label: 'Mine', command: ['node', '/x.mjs'], kinds: ['image'], hasKey: false, keyEnv: { name: 'MY_KEY', set: false }, remote: false },
  ],
  default: { speech: 'voice', image: 'mine' },
  limits: { speech: 30, transcript: 30, image: 0 },
  prefer: { speech: 'app', transcript: 'app', image: 'app' },
  kinds: [
    { kind: 'speech', source: 'voice', available: true, limit: 30 },
    { kind: 'transcript', source: null, available: false, limit: 30 },
    { kind: 'image', source: 'mine', available: true, limit: 0 },
  ],
  providers: [{ provider: 'acme', label: 'Acme', kinds: ['speech', 'transcript'], key: true, keyEnv: ['ACME_API_KEY'] }],
  suggestions: [],
  package: { available: true, version: '1.0.0', from: 'development' },
} as unknown as MediaListResponse;

interface Run {
  calls: Array<{ name: string; body: unknown }>;
  out: unknown[];
  refused: string[];
}

async function media(argv: string[], options: { agent?: boolean; stdin?: string } = {}): Promise<Run> {
  const run: Run = { calls: [], out: [], refused: [] };
  const [sub, ...args] = argv;
  const io: MediaCommandIo = {
    args,
    out: (value) => run.out.push(value),
    say: (line) => run.out.push(line),
    personOnly: (act, command) => {
      if (!options.agent) return;
      run.refused.push(`${act}: ${command}`);
      throw new Error('refused');
    },
    call: async <T,>(name: string, body?: unknown): Promise<T> => {
      run.calls.push({ name, body });
      return (name === 'media.tools' ? { servers: [], presets: [] } : LIST) as T;
    },
    stdin: async () => options.stdin ?? '',
    fail: (message) => {
      throw new Error(message);
    },
  };
  await mediaCommand(sub, io).catch((error: Error) => {
    if (error.message !== 'refused') throw error;
  });
  return run;
}

test('list reads, in words or JSON, and the words carry no key', async () => {
  const words = await media(['list']);
  assert.deepEqual(words.calls, [{ name: 'media.list', body: undefined }]);
  const text = String(words.out[0]);
  assert.match(text, /speech\s+voice, 30 calls per artifact per hour/);
  assert.match(text, /transcript\s+no source/);
  assert.match(text, /image\s+mine, no hourly cap/);
  assert.match(text, /key …abcd/);
  assert.match(text, /key from \$MY_KEY \(not set\)/);
  assert.equal((await media(['list', '--json'])).out[0], LIST);
  assert.equal(mediaListText(LIST).includes('sk-'), false);
});

test('add: a provider with a key variable, or a program after --; the first answers its kinds', async () => {
  const provider = await media(['add', 'voice', '--provider', 'acme', '--key-env', 'ACME_API_KEY', '--voice', 'v2', '--default']);
  const set = provider.calls.at(-1)!;
  assert.equal(set.name, 'media.set');
  assert.deepEqual(set.body, {
    name: 'voice',
    source: { kinds: ['speech', 'transcript'], provider: 'acme', apiKey: '${ACME_API_KEY}', speech: { voice: 'v2' } },
    makeDefault: ['speech', 'transcript'],
  });
  const program = await media(['add', 'mine', '--kinds', 'image', '--label', 'Mine', '--', 'node', '/x.mjs', '--fast']);
  assert.deepEqual(program.calls, [{ name: 'media.set', body: { name: 'mine', source: { kinds: ['image'], command: ['node', '/x.mjs', '--fast'], label: 'Mine' } } }]);
  const piped = await media(['add', 'voice', '--provider', 'acme', '--kinds', 'speech', '--key-stdin'], { stdin: 'sk-piped-key-1234\n' });
  assert.equal((piped.calls.at(-1)!.body as { source: { apiKey: string } }).source.apiKey, 'sk-piped-key-1234');
  assert.ok(!piped.out.join('\n').includes('sk-piped'), 'the key is not printed');
  await assert.rejects(media(['add', 'x', '--provider', 'acme', '--', 'node', 'y.mjs']), /not both/);
  await assert.rejects(media(['add', 'x', '--', 'node', 'y.mjs']), /--kinds/);
  await assert.rejects(media(['add', 'x', '--provider', 'acme', '--kinds', 'speech', '--key-env', 'not a name']), /variable name/);
  await assert.rejects(media(['add', 'x', '--provider', 'acme', '--kinds', 'speech', '--key-stdin']), /nothing came/);
});

test('use, remove and limit say what the routes take', async () => {
  assert.deepEqual((await media(['use', 'image', 'voice'])).calls[0], { name: 'media.set', body: { name: 'voice', makeDefault: ['image'] } });
  assert.deepEqual((await media(['use', 'speech', 'none'])).calls[0], { name: 'media.set', body: { unsetDefault: ['speech'] } });
  assert.deepEqual((await media(['remove', 'mine'])).calls[0], { name: 'media.remove', body: { name: 'mine' } });
  assert.deepEqual((await media(['limit', 'image', '5'])).calls[0], { name: 'media.set', body: { limits: { image: 5 } } });
  await assert.rejects(media(['use', 'hologram', 'x']), /speech\|transcript\|image\|music\|sfx\|video/);
  await assert.rejects(media(['limit', 'image', '-1']), /calls per artifact per hour/);
});

test("prefer: a kind always from the person's source, or the agent app's own tool first again; the list says which", async () => {
  assert.deepEqual((await media(['prefer', 'image', 'source'])).calls[0], { name: 'media.set', body: { prefer: { image: 'source' } } });
  assert.deepEqual((await media(['prefer', 'image', 'app'])).calls[0], { name: 'media.set', body: { prefer: { image: 'app' } } });
  await assert.rejects(media(['prefer', 'image', 'always']), /app\|source/);
  await assert.rejects(media(['prefer', 'hologram', 'source']), /speech\|transcript\|image\|music\|sfx\|video/);
  const pinned = mediaListText({ ...LIST, prefer: { speech: 'app', transcript: 'app', image: 'source' } } as MediaListResponse);
  assert.match(pinned, /image\s+mine, always this source \(not the agent app's own\), no hourly cap/);
  assert.doesNotMatch(pinned, /speech[^\n]*always this source/);
});

test('inside an agent session everything but list is refused before any call', async () => {
  for (const argv of [['add', 'x', '--provider', 'acme', '--kinds', 'speech'], ['use', 'speech', 'voice'], ['remove', 'voice'], ['limit', 'speech', '3'], ['test', 'voice'], ['install'], ['prefer', 'image', 'source']]) {
    const run = await media(argv, { agent: true });
    assert.deepEqual(run.calls, [], argv.join(' '));
    assert.match(run.refused[0] ?? '', /^media-sources: open-artifacts media /);
  }
  assert.equal((await media(['list'], { agent: true })).calls.length, 1);
});

test('add a tool of a connector: the shipped mapping picked by its name, a mapping file of your own, no key; tools lists them', async () => {
  const shipped = await media(['add', 'eleven', '--server', 'host:elevenlabs', '--tool', 'text_to_speech', '--default']);
  assert.deepEqual(shipped.calls.at(-1), {
    name: 'media.set',
    body: { name: 'eleven', source: { kinds: ['speech'], tool: { server: 'host:elevenlabs', name: 'text_to_speech' }, preset: 'elevenlabs-speech' }, makeDefault: ['speech'] },
  });
  const dir = tempDir();
  const mapFile = join(dir, 'map.json');
  writeFileSync(mapFile, JSON.stringify({ image: { args: { prompt: '{prompt}', out: '{outDir}' } } }));
  const own = await media(['add', 'pics', '--server', 'studio', '--tool', 'draw', '--map-file', mapFile, '--label', 'Studio']);
  assert.deepEqual(own.calls.at(-1)!.body, { name: 'pics', source: { kinds: ['image'], tool: { server: 'studio', name: 'draw' }, map: { image: { args: { prompt: '{prompt}', out: '{outDir}' } } }, label: 'Studio' } });
  await assert.rejects(media(['add', 'x', '--server', 'studio', '--tool', 'draw']), /no shipped mapping is for a tool named draw/);
  await assert.rejects(media(['add', 'x', '--server', 'studio']), /--server <connector> and --tool <tool>/);
  await assert.rejects(media(['add', 'x', '--server', 'studio', '--tool', 'text_to_speech', '--key-env', 'K']), /takes no key/);
  await assert.rejects(media(['add', 'x', '--server', 'studio', '--tool', 'text_to_speech', '--provider', 'acme']), /one of the three/);
  // Music, sound effects and video: the shipped mapping found by the tool's name, its kind the source's.
  for (const [tool, preset, kind] of [
    ['compose_music', 'elevenlabs-music', 'music'],
    ['text_to_sound_effects', 'elevenlabs-sfx', 'sfx'],
    ['generate_video', 'minimax-video', 'video'],
  ] as const) {
    const added = await media(['add', preset, '--server', 'vendor', '--tool', tool, '--default']);
    assert.deepEqual(added.calls.at(-1)!.body, { name: preset, source: { kinds: [kind], tool: { server: 'vendor', name: tool }, preset }, makeDefault: [kind] });
  }
  await assert.rejects(media(['add', 'x', '--server', 'vendor', '--tool', 'generate_video', '--kinds', 'music']), /no shipped mapping is for a tool named generate_video/);
  // A server an agent app lends: its app waits 2 minutes for one call, which a video made in one call may outlast.
  writeFileSync(mapFile, JSON.stringify({ video: { args: { prompt: '{prompt}', out: '{outDir}' } } }));
  const lent = await media(['add', 'film', '--server', 'host:studio', '--tool', 'film', '--map-file', mapFile]);
  assert.match(String(lent.out.at(-1)), /^Note: an agent app waits at most 2 minutes for one call of a server it lends, so video that takes longer fails there/);
  const waits = await media(['add', 'mm', '--server', 'host:minimax', '--tool', 'generate_video']);
  assert.ok(!waits.out.some((line) => String(line).startsWith('Note:')), 'the shipped video mapping waits on its job');
  const tools = await media(['tools', 'studio']);
  assert.deepEqual(tools.calls, [{ name: 'media.tools', body: { server: 'studio' } }]);
  assert.equal((await media(['tools'], { agent: true })).calls.length, 0, "listing the connectors' tools is the person's (it starts them)");
});

test("the words of the connectors' tools and of a tool source in the list", () => {
  const text = mediaToolsText({
    servers: [
      { server: 'studio', kind: 'connector', available: true, tools: [{ name: 'text_to_speech', presets: ['elevenlabs-speech'], description: 'Say it.\nMore.' }, { name: 'other' }] },
      { server: 'host:eleven', kind: 'host', available: true, lender: 'Claude Code', tools: [] },
      { server: 'off', kind: 'connector', available: false, reason: 'turned off', tools: [] },
    ],
    presets: [{ name: 'elevenlabs-speech', label: 'ElevenLabs (MCP)', tool: 'text_to_speech', kinds: ['speech'], checked: 'github.com/x' }],
  });
  assert.match(text, /^studio$/m);
  assert.match(text, /text_to_speech \[mapping: elevenlabs-speech\] — Say it\.$/m);
  assert.match(text, /host:eleven \(lent by Claude Code\)/);
  assert.match(text, /off — not available: turned off/);
  assert.match(text, /Shipped mappings: elevenlabs-speech \(tool text_to_speech, speech\)/);
  const waiting = mediaToolsText({ servers: [], presets: [{ name: 'minimax-video', label: 'MiniMax (MCP)', tool: 'generate_video', kinds: ['video'], checked: 'github.com/x', waits: ['query_video_generation'] }] });
  assert.match(waiting, /minimax-video \(tool generate_video, then asks query_video_generation until done, video\)/);
  const list = mediaListText({
    ...LIST,
    sources: [{ name: 'eleven', label: 'ElevenLabs (MCP)', kinds: ['speech'], hasKey: false, remote: true, tool: { server: 'host:eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech', available: false, reason: 'No connected agent app lends it.' }],
  } as unknown as MediaListResponse);
  assert.match(list, /eleven: ElevenLabs \(MCP\), tool text_to_speech of host:eleven \(mapping elevenlabs-speech\), speech \(not available: No connected agent app lends it\.\), sends to a service/);
  const clips = mediaListText({
    ...LIST,
    sources: [{ name: 'film', label: 'MiniMax (MCP)', kinds: ['video'], hasKey: false, remote: true, tool: { server: 'minimax', name: 'generate_video' }, preset: 'minimax-video', available: true }],
  } as unknown as MediaListResponse);
  assert.match(clips, /film: MiniMax \(MCP\), tool generate_video of minimax \(mapping minimax-video\), video, sends to a service/);
});
