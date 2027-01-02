import assert from 'node:assert/strict';
import { it } from 'node:test';
import { hasUnclosedPart, useClosedNotices } from '../src/lib/closed-notices.ts';

it('a closed notice stays away while only parts it told about are left', () => {
  const { close } = useClosedNotices.getState();
  close(['<canvas id="a">', '<canvas id="b">']);
  const closed = useClosedNotices.getState().parts;
  assert.equal(hasUnclosedPart(['<canvas id="b">'], closed), false);
  assert.equal(hasUnclosedPart(['<canvas id="b">', '<canvas id="c">'], closed), true);
  assert.equal(hasUnclosedPart([], closed), false);
});
