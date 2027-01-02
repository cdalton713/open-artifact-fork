import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseDeckIndex, type DeckIndex } from '@openartifactsai/slides-core';
import { isTokensPath, readDesignColors, sheetWithDesignColors } from '../src/services/design-colors.ts';

const USES = '.big { color: var(--accent) }';
const tokens = (color: string): string => JSON.stringify({
  v: 1,
  color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'accent', value: color }] },
});
const deck = (...folders: string[]): DeckIndex =>
  parseDeckIndex(JSON.stringify({ v: 5, designSystems: folders.map((namespace) => ({ namespace, title: namespace, copiedAt: '2026-01-01' })) })).index;

function disk(files: Record<string, string>) {
  const asked: string[] = [];
  return {
    asked,
    read(path: string): Promise<string> {
      asked.push(path);
      return path in files ? Promise.resolve(files[path]!) : Promise.reject(new Error('not found'));
    },
  };
}

it('takes a color from the first installed system that has it', async () => {
  const files = disk({ 'project/ds/one/tokens.json': tokens('#ff0000'), 'project/ds/two/tokens.json': tokens('#00ff00') });
  assert.equal(await sheetWithDesignColors(USES, deck('one', 'two'), files.read), `:root{--accent:#ff0000}${USES}`);
  assert.equal(await sheetWithDesignColors(USES, deck('two', 'one'), files.read), `:root{--accent:#00ff00}${USES}`);
});

it('goes past a system whose tokens are missing or broken', async () => {
  const files = disk({ 'project/ds/broken/tokens.json': '{', 'project/ds/two/tokens.json': tokens('#00ff00') });
  assert.equal(await sheetWithDesignColors(USES, deck('gone', 'broken', 'two'), files.read), `:root{--accent:#00ff00}${USES}`);
  assert.equal(await sheetWithDesignColors(USES, deck('gone'), files.read), USES);
});

it('reads no tokens for a sheet that needs none', async () => {
  const files = disk({ 'project/ds/one/tokens.json': tokens('#ff0000') });
  assert.deepEqual(await readDesignColors(':root{--accent:#fff}.big{color:var(--accent)}', deck('one'), files.read), []);
  assert.deepEqual(await readDesignColors(USES, deck(), files.read), []);
  assert.equal(await sheetWithDesignColors(undefined, deck('one'), files.read), undefined);
  assert.deepEqual(files.asked, []);
});

it('knows a token file by its path', () => {
  assert.equal(isTokensPath('project/ds/one/tokens.json'), true);
  assert.equal(isTokensPath('project/ds/one/system.css'), false);
  assert.equal(isTokensPath('project/tokens.json'), false);
});
