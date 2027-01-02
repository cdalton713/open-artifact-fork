import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainEmbed, smallEmbed } from '../src/platform/frame.ts';

const root = (attributes: Record<string, string>) => ({
  getAttribute: (name: string) => attributes[name] ?? null,
  hasAttribute: (name: string) => name in attributes,
});

test('an embed is small unless its host gives it the full size', () => {
  assert.equal(smallEmbed(root({})), true);
  assert.equal(smallEmbed(root({ 'data-embed-size': 'small' })), true);
  assert.equal(smallEmbed(root({ 'data-embed-size': 'full' })), false);
});

test('a plain embed is one its host marks so', () => {
  assert.equal(plainEmbed(root({})), false);
  assert.equal(plainEmbed(root({ 'data-embed-plain': '' })), true);
});
