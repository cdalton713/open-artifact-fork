/** Where the offer to comment on selected text goes (client/comments-ui/offer-place.ts). */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { offerPlace } from '../src/frame/client/comments-ui/offer-place.ts';

const CARD = { width: 100, height: 32 };
const VIEW = { width: 800, height: 600 };
const at = (x: number, y: number, w: number, end = y + 20) => offerPlace({ x, y, w, end }, CARD, VIEW);

it('is over the middle of the first line, 10 px off', () => assert.deepEqual(at(300, 200, 60, 260), { left: 280, top: 158 }));

it('is under the last line where there is no room above', () => {
  assert.deepEqual(at(300, 50, 60, 90), { left: 280, top: 8 });
  assert.deepEqual(at(300, 49, 60, 90), { left: 280, top: 100 });
});

it('stays 8 px inside the page', () => {
  assert.deepEqual(at(0, 200, 20), { left: 8, top: 158 });
  assert.deepEqual(at(790, 200, 10), { left: 692, top: 158 });
  assert.deepEqual(at(300, 0, 60, 600), { left: 280, top: 560 }, 'text as tall as the page');
});
