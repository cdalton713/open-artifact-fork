/** A plugin's `media` (the site's own media source): how the host checks it, and `media.create` through the test kit. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPlugin, HOOK_NAMES } from '../src/contract.ts';
import { createPluginHarness } from '../src/testing.ts';

const base = { id: 'house-media', apiVersion: 1, name: 'House media', version: '1.0.0' };
const made = () => ({ files: [{ mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }], model: 'house-1' });

test('media.create is a hook name (added at the end of the list)', () => {
  assert.equal(HOOK_NAMES[HOOK_NAMES.length - 1], 'media.create');
});

test('a media source checks: its description, hourly limits by kind and time limit', () => {
  const checked = checkPlugin({ ...base, media: { label: 'House', kinds: ['image', 'speech'], image: { maxCount: 2 }, perHour: { image: 5 }, create: made } }, 'test');
  assert.deepEqual(checked.errors, []);
  const media = checked.plugin?.media;
  assert.ok(media);
  assert.deepEqual(media.description, { kinds: ['image', 'speech'], label: 'House', remote: true, image: { maxCount: 2 } });
  // The kinds it names no number for keep the protocol's own: music 10, video 4, the others 30.
  assert.deepEqual(media.perHour, { speech: 30, transcript: 30, image: 5, music: 10, sfx: 30, video: 4 });
  assert.equal(media.timeoutMs, 120_000);
  assert.ok(checked.plugin?.hooks.includes('media.create'));

  const one = checkPlugin({ ...base, media: { label: 'House', kinds: ['speech'], perHour: 30, timeoutSeconds: 9999, create: made } }, 'test');
  assert.deepEqual(one.plugin?.media?.perHour, { speech: 30, transcript: 30, image: 30, music: 30, sfx: 30, video: 30 });
  // At most ten minutes, whatever it asks.
  assert.equal(one.plugin?.media?.timeoutMs, 600_000);

  // No perHour: each kind's own; 0 is no limit, said in so many words.
  const none = checkPlugin({ ...base, media: { label: 'House', kinds: ['music', 'sfx'], create: made } }, 'test');
  assert.deepEqual(none.plugin?.media?.perHour, { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 });
  const open = checkPlugin({ ...base, media: { label: 'House', kinds: ['music'], perHour: { music: 0 }, create: made } }, 'test');
  assert.equal(open.plugin?.media?.perHour.music, 0);
});

test('a plugin that says it makes video is kept, with a warning: a site never makes video', () => {
  const checked = checkPlugin({ ...base, media: { label: 'House', kinds: ['sfx', 'video'], create: made } }, 'test');
  assert.deepEqual(checked.errors, []);
  assert.ok(checked.plugin?.media);
  assert.match(checked.warnings.join('\n'), /media\.kinds lists video, which a site does not make \(Video is not made on a site: a clip takes minutes/);
});

test('a media source that is not one is refused, with what is wrong', () => {
  const problems = (media: unknown) => checkPlugin({ ...base, media }, 'test').errors.join('\n');
  assert.match(problems('yes'), /media must be/);
  assert.match(problems({ label: '', kinds: ['speech'], create: made }), /media\.label/);
  assert.match(problems({ label: 'House', kinds: ['smell'], create: made }), /media\.kinds/);
  assert.match(problems({ label: 'House', kinds: [], create: made }), /media\.kinds/);
  assert.match(problems({ label: 'House', kinds: ['speech'] }), /media\.create must be a function/);
  assert.match(problems({ label: 'House', kinds: ['speech'], create: made, perHour: -1 }), /media\.perHour/);
  assert.match(problems({ label: 'House', kinds: ['speech'], create: made, perHour: { speech: 'many' } }), /media\.perHour\.speech/);
  assert.match(problems({ label: 'House', kinds: ['speech'], create: made, timeoutSeconds: 0 }), /media\.timeoutSeconds/);
  assert.match(problems({ label: 'House', kinds: ['speech'], create: made, speech: 'all of it' }), /media\.speech/);
  // An unknown key is a warning, not a refusal.
  const warned = checkPlugin({ ...base, media: { label: 'House', kinds: ['speech'], create: made, colour: 'blue' } }, 'test');
  assert.deepEqual(warned.errors, []);
  assert.match(warned.warnings.join('\n'), /colour/);
});

test('makeMedia: the answer must be files of bytes; a throw, a wrong shape and the time limit fail the call', async () => {
  const artifact = { title: 'Poster' };
  const from = { name: 'Ann', role: 'editor' as const };
  const request = { kind: 'image' as const, prompt: 'A lighthouse at dusk' };

  const good = createPluginHarness({ ...base, media: { label: 'House', kinds: ['image'], create: (input: { inputs: unknown[] }) => ({ ...made(), revisedPrompt: `with ${input.inputs.length} inputs` }) } });
  const answer = await good.makeMedia({ artifact: good.addArtifact(artifact), from, request });
  assert.equal(answer?.files[0]?.mime, 'image/png');
  assert.equal(answer?.revisedPrompt, 'with 0 inputs');

  const shapes = createPluginHarness({ ...base, media: { label: 'House', kinds: ['image'], create: () => ({ files: [{ mime: 'image/png', bytes: 'not bytes' }] }) } });
  assert.equal(await shapes.makeMedia({ artifact: shapes.addArtifact(artifact), from, request }), null);
  assert.deepEqual(shapes.failures.map((f) => f.reason), ['shape']);

  const throws = createPluginHarness({
    ...base,
    media: {
      label: 'House',
      kinds: ['image'],
      create: () => {
        throw new Error('out of credit');
      },
    },
  });
  assert.equal(await throws.makeMedia({ artifact: throws.addArtifact(artifact), from, request }), null);
  assert.deepEqual(throws.failures.map((f) => [f.reason, f.message]), [['threw', 'out of credit']]);

  let aborted = false;
  const slow = createPluginHarness(
    {
      ...base,
      media: {
        label: 'House',
        kinds: ['image'],
        create: (_input: unknown, ctx: { signal: AbortSignal }) =>
          new Promise(() => {
            ctx.signal.addEventListener('abort', () => (aborted = true));
          }),
      },
    },
    { timeoutMs: 30 },
  );
  assert.equal(await slow.makeMedia({ artifact: slow.addArtifact(artifact), from, request }), null);
  assert.deepEqual(slow.failures.map((f) => f.reason), ['timeout']);
  assert.equal(aborted, true, 'the plugin is told the time is up');

  const none = createPluginHarness(base);
  assert.equal(await none.makeMedia({ artifact: none.addArtifact(artifact), from, request }), null);
  assert.deepEqual(none.failures, []);
});
