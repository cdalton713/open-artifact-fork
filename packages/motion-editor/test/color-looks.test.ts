import assert from 'node:assert/strict';
import test from 'node:test';
import { colorDescription, colorDescriptions, lookSwatchNames } from '../src/colors/looks.ts';

test('a swatch is named by how its color looks, with its code beside the name', () => {
  assert.equal(colorDescription('#3b6ef5'), 'Blue');
  assert.equal(colorDescription('rgba(59, 110, 245, 0.5)'), 'Blue 50%');
  assert.equal(colorDescription('not a color'), undefined);
  assert.deepEqual(lookSwatchNames(['#3b6ef5', '#ffffff']), ['Blue, #3B6EF5', 'White, #FFFFFF']);
});

test('the same look twice, or a look already taken by a named swatch, gets a number', () => {
  assert.deepEqual(colorDescriptions(['#3b6ef5', '#3a6df4', '#ffffff']), ['Blue', 'Blue 2', 'White']);
  assert.deepEqual(colorDescriptions(['#3b6ef5'], ['Blue']), ['Blue 2']);
});

test('a light red reads as light pink', () => {
  assert.equal(colorDescription('#ffc9c9'), 'Light pink');
});
