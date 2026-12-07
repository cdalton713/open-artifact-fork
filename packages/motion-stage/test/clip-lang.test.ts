import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlaySeconds } from '@openartifactsai/motion-core';
import { isStageToHost } from '../src/protocol.ts';
import { captionCues } from '../src/runtime/captions.ts';
import { languageTag } from '../src/runtime/clips.ts';

test('a clip’s language tag is kept in its usual form, anything else left out', () => {
  assert.equal(languageTag('es'), 'es');
  assert.equal(languageTag('pt-br'), 'pt-BR');
  assert.equal(languageTag('zh-hant-tw'), 'zh-Hant-TW');
  assert.equal(languageTag('english please'), null);
  assert.equal(languageTag(3), null);
  assert.equal(languageTag(`en-${'a'.repeat(40)}`), null);
});

test('every cue of a caption in another language says which', () => {
  const words = 'una frase bastante larga '.repeat(6).trim();
  const cues = captionCues([{ at: 0 as PlaySeconds, dur: 4, text: words, lang: 'es' }]);
  assert.ok(cues.length > 1);
  assert.ok(cues.every((cue) => cue.lang === 'es'));
  assert.equal(captionCues([{ at: 0 as PlaySeconds, dur: 1, text: 'plain' }])[0]?.lang, undefined);
});

test('the stage’s words may tell the caption on show', () => {
  assert.equal(isStageToHost({ type: 'texts', nodes: [] }), true);
  assert.equal(isStageToHost({ type: 'texts', nodes: [], caption: null }), true);
  assert.equal(isStageToHost({ type: 'texts', nodes: [], caption: { text: 'Hi', x: 1, y: 2, w: 30, h: 10 } }), true);
  assert.equal(isStageToHost({ type: 'texts', nodes: [], caption: { text: 'Hi', x: 1 } }), false);
});
