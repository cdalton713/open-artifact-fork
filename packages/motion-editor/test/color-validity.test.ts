import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FilmModule } from '@openartifactsai/motion-core';
import { isPaintable } from '../src/colors/validity.ts';

const choices = (stage: string, extras: FilmModule[] = []) => {
  const modules: FilmModule[] = [
    { name: 'base.css', kind: 'css', text: ':root{--ground:#112233;--second:#aabbcc}' },
    { name: 'scenes.json', kind: 'json', text: JSON.stringify({ v: 1, stage }) },
    ...extras,
  ];
  return ['#112233', '#aabbcc', '#aaaaaa'].map((was) => isPaintable({ script: '', modules }, was, 1));
};

test('A pending color must be among the visible choices when it is written', () => {
  assert.deepEqual(choices('final'), [true, false, false]);
  assert.deepEqual(choices('rough'), [false, false, false]);
  assert.deepEqual(choices('final', [{ name: 'look.json', kind: 'json', text: '{}' }]), [false, false, false]);
});
