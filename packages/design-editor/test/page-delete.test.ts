import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neighborPage, pageDeletedMessage, pageDeleteWarning } from '../src/lib/page-delete.ts';

const pages = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('the view goes to the page before the deleted one, else the one after', () => {
  assert.equal(neighborPage(pages, 'b'), 'a');
  assert.equal(neighborPage(pages, 'a'), 'b');
  assert.equal(neighborPage(pages, 'c'), 'b');
  assert.equal(neighborPage([{ id: 'a' }], 'a'), null);
  assert.equal(neighborPage(pages, 'x'), null);
});

test('the confirmation counts artboards and other objects apart', () => {
  const tail = (them: string) => `Undo (Z) brings ${them} back until the editor reloads.`;
  const say = (boards: number, objects: number) => pageDeleteWarning({ boards, objects }, 'Z');
  assert.equal(say(1, 0), `Its artboard will be deleted too. ${tail('it')}`);
  assert.equal(say(1, 1), `Its artboard and one other object will be deleted too. ${tail('them')}`);
  assert.equal(say(1, 3), `Its artboard and 3 other objects will be deleted too. ${tail('them')}`);
  assert.equal(say(2, 0), `Its 2 artboards will be deleted too. ${tail('them')}`);
  assert.equal(say(2, 1), `Its 2 artboards and one other object will be deleted too. ${tail('them')}`);
  assert.equal(say(2, 4), `Its 2 artboards and 4 other objects will be deleted too. ${tail('them')}`);
  assert.equal(say(0, 1), `Its one object will be deleted too. ${tail('it')}`);
  assert.equal(say(0, 5), `Its 5 objects will be deleted too. ${tail('them')}`);
});

test('the announcement leaves out what the page did not have', () => {
  const say = (boards: number, objects: number) => pageDeletedMessage('B', { boards, objects }).replace('Page \u201cB\u201d deleted', '');
  assert.equal(say(0, 0), '');
  assert.equal(say(1, 0), ' with its 1 artboard');
  assert.equal(say(2, 0), ' with its 2 artboards');
  assert.equal(say(0, 1), ' with its 1 object');
  assert.equal(say(0, 2), ' with its 2 objects');
  assert.equal(say(1, 1), ' with its 1 artboard and 1 object');
  assert.equal(say(1, 2), ' with its 1 artboard and 2 objects');
  assert.equal(say(2, 1), ' with its 2 artboards and 1 object');
  assert.equal(say(2, 2), ' with its 2 artboards and 2 objects');
});
