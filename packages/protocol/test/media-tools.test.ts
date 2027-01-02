/**
 * A media source made of one tool of a connector: the entry's checks (one of three ways, a mapping required, no key or
 * address of its own), its cleaning, the mapping a source uses (a shipped one with the person's laid over it, refused
 * when it names another tool or none is shipped by that name, every kind mapped), the arguments a request makes (a
 * value the request lacks leaves its argument out, `nearest` picks the closest number), reading a tool's answer
 * (places, voices, addresses), and a long job's wait (its checks, the job's id, whether it still runs).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanMediaSource,
  MEDIA_TOOL_PRESETS,
  mediaConfigOf,
  mediaSourceProblem,
  HARNESS_MCP_CALL_TIMEOUT_MS,
  MEDIA_TOOL_LENT_CALL_MAX_MS,
  mediaToolArgs,
  mediaToolAt,
  mediaToolLentSlowKinds,
  mediaToolMapProblem,
  mediaToolPending,
  mediaToolPick,
  mediaToolPreset,
  mediaToolPresetInfo,
  mediaToolPresetsFor,
  mediaToolResolve,
  mediaToolTaskOf,
  mediaToolUrlsIn,
  mediaToolUses,
  mediaToolVoicesOf,
  type MediaToolMap,
} from '../src/index.ts';

const own: MediaToolMap = { speech: { args: { text: '{text}', out: '{outDir}' } } };

test('a tool entry: one of three ways, a mapping required, no key or address of its own', () => {
  assert.equal(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, map: own }), null);
  assert.equal(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'host:eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech' }), null);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' } }) ?? '', /preset|map/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, map: own, provider: 'acme' }) ?? '', /one of the three/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, map: own, command: ['x'] }) ?? '', /one of the three/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, map: own, apiKey: 'sk-x' }) ?? '', /apiKey/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, map: own, baseUrl: 'https://x.example' }) ?? '', /baseUrl/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'bad server!', name: 'say' }, map: own }) ?? '', /tool.server/);
  assert.match(mediaSourceProblem({ kinds: ['speech'], tool: { server: 'voices', name: 'say', extra: 1 }, map: own }) ?? '', /server and name only/);
  assert.match(mediaSourceProblem({ kinds: ['speech'] }) ?? '', /one of the three/);
  // A provider or a program still checks as before.
  assert.equal(mediaSourceProblem({ provider: 'acme', kinds: ['speech'] }), null);
  assert.ok(mediaSourceProblem({ provider: 'acme', command: ['x'], kinds: ['speech'] }));
});

test("a mapping's checks: kinds, args, result places, origins, voices", () => {
  assert.equal(mediaToolMapProblem(own), null);
  assert.equal(mediaToolMapProblem({ music: { args: { prompt: '{prompt}' } } }), null, 'a kind this version does not know yet is allowed');
  assert.match(mediaToolMapProblem([]) ?? '', /an object/);
  assert.match(mediaToolMapProblem({ 'Bad Kind': { args: {} } }) ?? '', /kind/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, run: 'rm -rf /' } }) ?? '', /args, result, caps, voices, perCall and wait only/);
  assert.match(mediaToolMapProblem({ speech: { args: { x: { $from: 'quality', eval: 'x' } } } }) ?? '', /lookup/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, result: { from: ['file'] } } }) ?? '', /content, dir, url/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, result: { from: ['dir', 'dir'] } } }) ?? '', /from/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, result: { paths: ['/etc/passwd'] } } }) ?? '', /places/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, result: { cmd: ['x'] } } }) ?? '', /not a field/);
  assert.match(mediaToolMapProblem({ speech: { args: {}, voices: { tool: 'list', items: ['json[*]'], id: '../id' } } }) ?? '', /voices.id/);
  assert.match(mediaToolMapProblem({ speech: { args: { big: 'x'.repeat(40_000) } } }) ?? '', /bytes/);
});

test('cleaning keeps the binding, the mapping and the settings; a bad tool entry is left out as read', () => {
  const cleaned = cleanMediaSource({ kinds: ['speech'], tool: { server: 'voices', name: 'say' }, preset: 'elevenlabs-speech', map: own, label: 'Mine', speech: { voice: 'v1' } });
  assert.deepEqual(cleaned.tool, { server: 'voices', name: 'say' });
  assert.equal(cleaned.preset, 'elevenlabs-speech');
  assert.deepEqual(cleaned.map, own);
  assert.equal(cleaned.speech?.voice, 'v1');
  const config = mediaConfigOf({ sources: { good: { kinds: ['speech'], tool: { server: 'v', name: 'say' }, map: own }, bad: { kinds: ['speech'], tool: { server: 'v', name: 'say' } } } });
  assert.deepEqual(Object.keys(config.sources), ['good']);
});

test('the mapping a source uses: shipped with its own laid over, refused for another tool or an unknown name', () => {
  const shipped = mediaToolResolve({ kinds: ['speech'], tool: { server: 'eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech' });
  assert.ok(!('problem' in shipped));
  assert.equal(shipped.label, 'ElevenLabs (MCP)');
  assert.equal(shipped.remote, true);
  assert.equal(shipped.map.speech?.args?.voice_id, '{voice}');
  const laid = mediaToolResolve({ kinds: ['speech'], tool: { server: 'eleven', name: 'text_to_speech' }, preset: 'elevenlabs-speech', map: { speech: { args: { speed: 1.1 }, caps: { instructions: true } } } });
  assert.ok(!('problem' in laid));
  assert.equal(laid.map.speech?.args?.speed, 1.1);
  assert.equal(laid.map.speech?.args?.text, '{text}', "the shipped arguments stay where the person's say nothing");
  assert.equal(laid.map.speech?.caps?.instructions, true);
  assert.equal(laid.map.speech?.caps?.timestamps, false);
  const other = mediaToolResolve({ kinds: ['speech'], tool: { server: 'eleven', name: 'say' }, preset: 'elevenlabs-speech' });
  assert.match('problem' in other ? other.problem : '', /for a tool named text_to_speech/);
  const unknown = mediaToolResolve({ kinds: ['speech'], tool: { server: 'eleven', name: 'say' }, preset: 'nope' });
  assert.match('problem' in unknown ? unknown.problem : '', /No shipped mapping/);
  const unmapped = mediaToolResolve({ kinds: ['speech', 'image'], tool: { server: 'v', name: 'say' }, map: own });
  assert.match('problem' in unmapped ? unmapped.problem : '', /nothing of image/);
  const mine = mediaToolResolve({ kinds: ['speech'], tool: { server: 'v', name: 'say' }, map: own });
  assert.ok(!('problem' in mine) && mine.remote === true, "a mapping of the person's own is taken to send");
});

test('a tool with no parameters takes an explicit empty argument object', () => {
  const source = { kinds: ['image'], tool: { server: 'studio', name: 'get-tiny-image' } };
  const fixed = mediaToolResolve({ ...source, map: { image: { args: {} } } });
  assert.ok(!('problem' in fixed));
  assert.deepEqual(fixed.map.image?.args, {});
  const incomplete = mediaToolResolve({ ...source, map: { image: { result: { from: ['content'] } } } });
  assert.ok('problem' in incomplete);
  assert.match(incomplete.problem, /map\.image\.args/);
});

test('the shipped mappings: checked where they say, kinds not limited to this version', () => {
  assert.ok(MEDIA_TOOL_PRESETS.length >= 3);
  for (const preset of MEDIA_TOOL_PRESETS) {
    assert.match(preset.checked, /github\.com\//, `${preset.name} says where it was checked`);
    assert.equal(mediaToolMapProblem(preset.map), null, preset.name);
    for (const kind of preset.kinds) assert.ok(preset.map[kind]?.args, `${preset.name} maps ${kind}`);
  }
  assert.deepEqual(
    mediaToolPresetsFor('text_to_image').map((p) => p.name),
    ['minimax-image'],
  );
  assert.equal(mediaToolPreset('minimax-speech')?.tool, 'text_to_audio');
  // Music, sound effects and video: the tools read in the servers' own repositories.
  assert.deepEqual(
    ['elevenlabs-sfx', 'elevenlabs-music', 'minimax-video'].map((name) => [mediaToolPreset(name)?.tool, mediaToolPreset(name)?.kinds]),
    [
      ['text_to_sound_effects', ['sfx']],
      ['compose_music', ['music']],
      ['generate_video', ['video']],
    ],
  );
  assert.deepEqual(mediaToolPresetInfo(mediaToolPreset('minimax-video')!).waits, ['query_video_generation']);
  assert.equal(mediaToolPresetInfo(mediaToolPreset('elevenlabs-sfx')!).waits, undefined);
});

test('a mapping that makes clips in several calls, reads each clip, or waits for a long job: checked', () => {
  const wait = { tool: 'status', args: { id: '{task}' }, task: { after: 'Task ID: ' }, pending: { text: ['still working'] }, every: 5 };
  assert.equal(mediaToolMapProblem({ sfx: { args: { p: '{prompt}' }, perCall: 1, result: { n: ['structuredContent.clips[*].n'], failed: ['structuredContent.failed[*]'] } } }), null);
  assert.equal(mediaToolMapProblem({ video: { args: { p: '{prompt}' }, wait, result: { revisedPrompt: ['structuredContent.prompt'] } } }), null);
  assert.match(mediaToolMapProblem({ sfx: { args: {}, perCall: 0 } }) ?? '', /perCall/);
  assert.match(mediaToolMapProblem({ sfx: { args: {}, perCall: 5 } }) ?? '', /perCall: .*1 to 4/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, every: 2 } } }) ?? '', /every: .*5 to 600/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, tool: 'no spaces' } } }) ?? '', /wait\.tool/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, task: {} } } }) ?? '', /wait\.task/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, pending: {} } } }) ?? '', /wait\.pending/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, pending: { places: ['structuredContent.status'] } } } }) ?? '', /pending\.values/);
  assert.match(mediaToolMapProblem({ video: { args: {}, wait: { ...wait, run: 'rm -rf /' } } }) ?? '', /tool, args, task, pending and every only/);
  assert.match(mediaToolMapProblem({ video: { args: { d: { $from: 'seconds', nearest: [], map: {} } } } }) ?? '', /map or nearest|nearest/);
  assert.match(mediaToolMapProblem({ video: { args: { d: { $from: 'seconds', nearest: ['6'] } } } }) ?? '', /nearest/);
  // Laid over a shipped one: the wait and perCall whole.
  const laid = mediaToolResolve({ kinds: ['video'], tool: { server: 'mm', name: 'generate_video' }, preset: 'minimax-video', map: { video: { wait: { ...wait, tool: 'other_status' } } } });
  assert.ok(!('problem' in laid));
  assert.equal(laid.map.video?.wait?.tool, 'other_status');
  assert.equal(laid.map.video?.args?.async_mode, true, "the shipped arguments are kept");
});

test("a long job's id and whether it still runs, read from the answers", () => {
  const minimax = { task: { after: 'Task ID: ' }, pending: { text: ['still processing'] } };
  const submitted = { content: [{ type: 'text', text: 'Success. Video generation task submitted: Task ID: 106916112212032. Please use `query_video_generation` tool to check the status of the task and get the result.' }] };
  assert.equal(mediaToolTaskOf(submitted, minimax), '106916112212032');
  assert.equal(mediaToolTaskOf({ content: [{ type: 'text', text: 'Failed to generate video: invalid api key' }] }, minimax), null);
  assert.equal(mediaToolPending({ content: [{ type: 'text', text: 'Video generation task is still processing: Task ID: 1' }] }, minimax), true);
  assert.equal(mediaToolPending({ content: [{ type: 'text', text: 'Video generation FAILED for task_id: 1' }] }, minimax), false);
  assert.equal(mediaToolPending({ content: [{ type: 'text', text: 'Success. Video URL: https://cdn.example/v.mp4' }] }, minimax), false);
  // By places: the id where the answer puts it; still running while the status is one of the values.
  const placed = { task: { places: ['structuredContent.job.id', 'json[*].id'] }, pending: { places: ['structuredContent.status'], values: ['Queued', 'Running'] } };
  assert.equal(mediaToolTaskOf({ structuredContent: { job: { id: 'j-42' } } }, placed), 'j-42');
  assert.equal(mediaToolTaskOf({ content: [{ type: 'text', text: '{"id": 7}' }] }, placed), '7');
  assert.equal(mediaToolTaskOf({ structuredContent: { job: { id: 'not an id; rm' } } }, placed), null);
  assert.equal(mediaToolPending({ structuredContent: { status: 'running' } }, placed), true);
  assert.equal(mediaToolPending({ structuredContent: { status: 'done' } }, placed), false);
});

test('arguments: exact values keep their type, a missing value leaves its argument out, lookups map', () => {
  const template = {
    text: '{text}',
    n: '{count}',
    voice: '{voice}',
    greeting: 'Say: {text}',
    missing: 'Hi {nobody}',
    size: '{size.w}x{size.h}',
    area: { $from: 'quality', map: { draft: '1K', high: '4K' }, default: '2K' },
    flat: { $from: 'quality' },
    list: ['{text}', '{nobody}'],
    nested: { out: '{outDir}' },
    fixed: 3,
  };
  const args = mediaToolArgs(template, { text: 'Hello', count: 2, voice: '', quality: 'high', size: { w: 640, h: 480 }, outDir: '/run/out' });
  assert.deepEqual(args, { text: 'Hello', n: 2, greeting: 'Say: Hello', size: '640x480', area: '4K', flat: 'high', list: ['Hello'], nested: { out: '/run/out' }, fixed: 3 });
  assert.equal(mediaToolArgs(template, { text: 'x', quality: 'standard' }).area, '2K', 'a lookup without a match takes its default');
  assert.equal(mediaToolUses(template, 'voice'), true);
  assert.equal(mediaToolUses(template, 'size'), true);
  assert.equal(mediaToolUses(template, 'quality'), true);
  assert.equal(mediaToolUses(template, 'references'), false);
  // The closest of the numbers a tool takes (a tie takes the smaller); a request without the value leaves it out.
  const seconds = { duration: { $from: 'seconds', nearest: [6, 10] } };
  assert.deepEqual([4, 8, 8.5, 30].map((s) => mediaToolArgs(seconds, { seconds: s }).duration), [6, 6, 10, 10]);
  assert.deepEqual(mediaToolArgs(seconds, {}), {});
  assert.equal(mediaToolUses(seconds, 'seconds'), true);
});

test("reading a tool's answer: places, voices from JSON text, and https addresses only", () => {
  const result = {
    content: [
      { type: 'text', text: '[{"id":"v1","name":"Ada"},{"id":"v2"},{"id":"v1","name":"again"}]' },
      { type: 'text', text: "Success. Image URLs: ['https://cdn.example/a.png', 'http://cdn.example/b.png'], see https://cdn.example/c.png." },
    ],
    structuredContent: { result: [{ id: 's1', name: 'Sol' }], url: 'https://x.example/y.mp3' },
  };
  assert.deepEqual(mediaToolAt(result, 'structuredContent.url'), ['https://x.example/y.mp3']);
  assert.deepEqual(mediaToolAt(result, 'structuredContent.nothing'), []);
  assert.equal(mediaToolPick(result, ['structuredContent.nothing', 'structuredContent.url'])[0], 'https://x.example/y.mp3');
  assert.deepEqual(mediaToolVoicesOf(result, { items: ['structuredContent.result[*]', 'json[*]'], id: 'id', name: 'name' }), [{ id: 's1', name: 'Sol' }]);
  assert.deepEqual(mediaToolVoicesOf(result, { items: ['json[*]'], id: 'id', name: 'name' }), [{ id: 'v1', name: 'Ada' }, { id: 'v2' }]);
  assert.deepEqual(mediaToolUrlsIn(result.content[1]!.text), ['https://cdn.example/a.png', 'https://cdn.example/c.png']);
});

test('kinds one call of a lent server may not finish: music and video made in one call, not a mapping that waits', () => {
  assert.equal(MEDIA_TOOL_LENT_CALL_MAX_MS, HARNESS_MCP_CALL_TIMEOUT_MS);
  const once = { args: { prompt: '{prompt}' } };
  assert.deepEqual(mediaToolLentSlowKinds(['speech', 'image', 'sfx', 'music', 'video'], { speech: once, image: once, sfx: once, music: once, video: once }), ['music', 'video']);
  const resolved = mediaToolResolve({ tool: { server: 'host:minimax', name: 'generate_video' }, preset: 'minimax-video', kinds: ['video'] });
  assert.ok(!('problem' in resolved));
  assert.deepEqual(mediaToolLentSlowKinds(['video'], resolved.map), [], 'the shipped video mapping waits on its job');
});
