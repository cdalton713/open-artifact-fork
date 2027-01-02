import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenForWork } from '../src/lib/follow-screen.ts';

const screen = (path: string, x: number, frameless = false) => ({ path, box: { x, y: 0, w: 400, h: 400 }, frameless });
const screens = [screen('a', 0), screen('b', 500), screen('plate', 1000, true), screen('over', 500)];
const note = (x: number) => ({ key: '#n', box: { x, y: 10, w: 50, h: 50 } });

test('a new artboard takes the screen; one with no frame sends the viewer to the canvas', () => {
  assert.equal(screenForWork(screens, { key: 'b', box: screens[1]!.box }, 'a'), 'b');
  assert.equal(screenForWork(screens, { key: 'a', box: screens[0]!.box }, 'a'), 'a');
  assert.equal(screenForWork(screens, { key: 'plate', box: screens[2]!.box }, 'a'), null);
});

test('other work goes to an artboard it lies in, the one showing first', () => {
  assert.equal(screenForWork(screens, note(510), 'a'), 'b');
  assert.equal(screenForWork(screens, note(510), 'over'), 'over');
  assert.equal(screenForWork(screens, note(1010), 'a'), null);
  assert.equal(screenForWork(screens, note(5000), 'a'), null);
});
