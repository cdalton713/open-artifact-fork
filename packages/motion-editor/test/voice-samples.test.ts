import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { narrationChoices, SAMPLE_VOICES } from '@openartifactsai/motion-core';
import { voiceSamples } from '../src/voiceover/samples.ts';

test('every built-in voice can be heard before recording, even after a failed load', async () => {
  const local = async (file: URL) => new Response(readFileSync(file));
  assert.equal(await voiceSamples(async () => new Response(null, { status: 503 })), null);
  assert.equal(await voiceSamples(async () => new Response('<html>Unavailable</html>')), null);
  assert.equal(await voiceSamples(async (url) => url.pathname.includes('airy') ? new Response(null) : local(url)), null);
  const samples = await voiceSamples(local);
  assert.ok(samples);
  assert.equal(samples.size, 4);
  assert.equal(new Set(samples.values()).size, samples.size);
  assert.deepEqual(narrationChoices({}).voices.map(({ id }) => id), SAMPLE_VOICES);
  for (const key of SAMPLE_VOICES) {
    const clip: string = samples.get(key)!;
    assert.ok(clip.startsWith('data:audio/mpeg;base64,'));
    assert.deepEqual(Buffer.from(clip.split(',')[1]!, 'base64'), readFileSync(new URL('../src/voiceover/voice-preview-' + key + '.mp3', import.meta.url)));
  }
});

test('a film can offer a provider voice with its own recorded sample', () => {
  const choice = narrationChoices({ voice: 'Ray', voices: ['Winter', 'Ray'], voiceSamples: { Ray: 'ray.mp3' } });
  assert.deepEqual(choice, { voice: 'Ray', voices: [{ id: 'Ray', sample: 'ray.mp3' }, { id: 'Winter' }] });
});
