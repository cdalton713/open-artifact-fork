import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { composeBoard, decomposeBoard, parseBoardContent } from '@openartifactsai/whiteboard-core';

export function writeBoard(folder, title, elements, steps = []) {
  assert.ok(folder === 'people' || folder === 'meeting');
  const root = join(import.meta.dirname, folder);
  const cli = resolve(import.meta.dirname, '../../artifact-types/whiteboard/scripts/cli.mjs');
  assert.ok(existsSync(cli), 'Build the whiteboard before generating the sample.');
  const documents = decomposeBoard({ title, content: { elements } }, undefined, undefined, () => 'demo');
  steps.forEach((step, index) => documents.set('layout/' + (index + 1), step));
  const board = parseBoardContent(composeBoard(documents, false).content);
  if (steps.length) assert.ok(composeBoard(documents, true).content.elements.length > elements.length);
  assert.deepEqual(board.elements.map(item => item.id), elements.map(item => item.id));
  // Reset also drops records added since the example was opened.
  rmSync(join(root, 'db'), { recursive: true, force: true });
  for (const [key, value] of documents) {
    const file = join(root, 'db', key + '.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value) + '\n');
  }
  execFileSync(process.execPath, [cli, 'check', root], { stdio: 'inherit' });
}
