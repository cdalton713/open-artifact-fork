/**
 * Tests of stickers that look at the pointer: taking an emoji's art apart
 * into its face and eyes, where the eyes go, and whose pointers they follow.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { STICKER_EMOJI } from '@openartifactsai/whiteboard-core';
import { parsePeers, useCollabPeers } from '../src/collab/peers.ts';
import { EYE_BOX, splitEyes, STICKER_EYES, stickerEyes, type StickerEyes } from '../src/lib/sticker-eyes.ts';
import { createGazer, gazeOffset, installStickerGaze, watchGaze, type Gazer } from '../src/services/sticker-gaze.ts';
import { useCamera } from '../src/state/camera.ts';
import { usePreferences } from '../src/state/preferences.ts';

const EYES: StickerEyes = { eyes: [[36, 42, 52, 60], [76, 42, 92, 60]], reach: [9, 8] };
const FACE = '<path id="face" d="M6 64a58 58 0 1 0 116 0a58 58 0 1 0 -116 0Z" fill="#fde030"/>';
const LEFT = '<ellipse cx="44" cy="51" rx="8" ry="9" style="fill: #422b0d;"/>';
const RIGHT = '<g id="peepers"><path\n d="M76,42h16v18h-16Z" fill="#422b0d"></path></g>';
const MOUTH = '<path d="M40 80h48v12h-48Z" fill="#422b0d"/>';
const art = (...shapes: string[]): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><clipPath id="c"><path d="M0 0h128v128H0Z"/></clipPath></defs>${shapes.join('')}</svg>`;

describe('an emoji taken apart', () => {
  it('leaves the face whole without its eyes, and the eyes alone', () => {
    const parts = splitEyes(art(FACE, LEFT, RIGHT, MOUTH), EYES);
    assert.ok(parts);
    assert.ok(parts.face.includes(FACE) && parts.face.includes(MOUTH));
    assert.ok(!parts.face.includes('<ellipse') && !parts.face.includes('M76,42'));
    assert.ok(parts.open.includes(LEFT) && parts.open.includes(RIGHT));
    assert.ok(!parts.open.includes('id="face"') && !parts.open.includes('M40 80'));
  });

  it('shuts each eye about its own middle', () => {
    const lower: StickerEyes = { eyes: [[36, 42, 52, 60], [76, 62, 92, 80]], reach: [9, 8] };
    const parts = splitEyes(art(FACE, LEFT, '<rect x="76" y="62" width="16" height="18"/>'), lower);
    const middles = [...parts!.shut.matchAll(/matrix\(1 0 0 ([\d.]+) 0 ([\d.]+)\)/g)].map(([, scale, down]) => Math.round(Number(down) / (1 - Number(scale))));
    assert.deepEqual(middles, [51, 71]);
  });

  it('goes by where a turned shape is drawn', () => {
    const turned = '<ellipse cx="51" cy="-44" rx="9" ry="8" transform="rotate(90)"/>';
    assert.ok(splitEyes(art(FACE, turned, RIGHT), EYES));
  });

  it('is left as it is when an eye is not where it should be', () => {
    assert.equal(splitEyes(art(FACE, LEFT, MOUTH), EYES), undefined);
    assert.equal(splitEyes('not an svg', EYES), undefined);
  });
});

describe('the emoji that look around', () => {
  it('keep their eyes inside the art wherever they look', () => {
    for (const [emoji, { eyes, reach, ahead = [0, 0] }] of Object.entries(STICKER_EYES)) {
      for (const [left, top, right, bottom] of eyes) {
        assert.ok(left < right && top < bottom, emoji);
        assert.ok(left + ahead[0] - reach[0] > 0 && right + ahead[0] + reach[0] < EYE_BOX, emoji);
        assert.ok(top + ahead[1] - reach[1] > 0 && bottom + ahead[1] + reach[1] < EYE_BOX, emoji);
      }
    }
  });

  it('are the named faces and animals, and nothing without eyes', () => {
    for (const name of ['smiley', 'sad-face', 'surprised-face', 'thinking-face', 'eye', 'owl', 'robot', 'dog', 'cat', 'ghost', 'piggy-bank', 'fish', 'bird', 'elephant']) {
      assert.ok(stickerEyes(STICKER_EMOJI[name]), name);
    }
    assert.equal(stickerEyes('⭐'), undefined);
    assert.equal(stickerEyes('constructor'), undefined);
    assert.equal(stickerEyes(undefined), undefined);
  });
});

describe('where the eyes go', () => {
  const place = { x: 0, y: 0, w: 100, h: 100 };
  const at = (x: number, y: number, t = 0) => ({ x, y, t });

  it('is toward the pointer, farther the farther it is, and never past their reach', () => {
    const [near] = gazeOffset(place, EYES, [at(80, 42)], 0);
    const [far, down] = gazeOffset(place, EYES, [at(5000, 42)], 0);
    assert.ok(near > 0 && far > near && far < EYES.reach[0]);
    assert.ok(Math.abs(down) < 0.1);
    assert.ok(gazeOffset(place, EYES, [at(-500, 42)], 0)[0] < 0);
    assert.ok(gazeOffset(place, EYES, [at(50, 900)], 0)[1] > 0);
  });

  it('is where they are drawn when no pointer is left, and ahead of eyes drawn looking aside when one is on them', () => {
    assert.deepEqual(gazeOffset(place, EYES, [], 0), [0, 0]);
    const aside: StickerEyes = { eyes: [[54, 54, 74, 74]], reach: [10, 10], ahead: [12, 0] };
    assert.deepEqual(gazeOffset(place, aside, [at(50, 50)], 0), [12, 0]);
  });

  it('is in the sticker\'s own frame when it is turned', () => {
    const [x] = gazeOffset({ ...place, turn: 180 }, EYES, [at(900, 58)], 0);
    assert.ok(x < -5, `a sticker upside down looks to its own left: ${x}`);
  });

  it('is toward the pointer that moves rather than a nearer one that rests', () => {
    const resting = at(-100, 42, 0);
    const moving = at(400, 42, 10_000);
    assert.ok(gazeOffset(place, EYES, [resting, moving], 10_000)[0] > 0);
    assert.ok(gazeOffset(place, EYES, [{ ...resting, t: 10_000 }, moving], 10_000)[0] < 0);
  });
});

describe('the pointers stickers follow', () => {
  const frames: FrameRequestCallback[] = [];
  const saved = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
  let time = 0;
  /** Runs frames until nothing asks for another. */
  const settle = (): number => {
    let count = 0;
    for (let next = frames.shift(); next !== undefined; next = frames.shift(), count++) {
      assert.ok(count < 500, 'the eyes never come to rest');
      next((time += 16));
    }
    return count;
  };
  let gazer: Gazer;
  let node: HTMLElement;
  let stop: () => void;

  before(() => {
    globalThis.requestAnimationFrame = (callback) => frames.push(callback);
    globalThis.cancelAnimationFrame = () => void (frames.length = 0);
  });
  after(() => {
    globalThis.requestAnimationFrame = saved.request;
    globalThis.cancelAnimationFrame = saved.cancel;
    useCollabPeers.setState({ peers: new Map() });
    useCamera.getState().setPointer(null);
  });
  beforeEach(() => {
    frames.length = 0;
    useCamera.setState({ width: 800, height: 600, pointer: null, camera: { x: 0, y: 0, zoom: 1 } });
    useCollabPeers.setState({ peers: new Map() });
    usePreferences.setState({ othersCursors: true });
    gazer = createGazer({ x: 300, y: 300, w: 100, h: 100 }, EYES);
    node = { style: { transform: '' }, dataset: {} } as unknown as HTMLElement;
    const stops = [installStickerGaze(), watchGaze(gazer, node)];
    stop = () => stops.forEach((each) => each());
    settle();
  });

  it('are this person\'s, until it leaves the board', () => {
    useCamera.getState().setPointer({ x: 20, y: 342 });
    settle();
    assert.ok(gazer.x < -4);
    assert.match(node.style.transform, /^translate\(-\d/);
    useCamera.getState().setPointer({ x: 780, y: 342 });
    settle();
    assert.ok(gazer.x > 4);
    // The board moving under a pointer at rest counts as well.
    useCamera.getState().setCamera({ x: -700, y: 0, zoom: 1 });
    useCamera.getState().setCamera({ x: -390, y: 0, zoom: 1 });
    settle();
    assert.ok(gazer.x > 0 && gazer.x < 4.5, String(gazer.x));
    useCamera.getState().setPointer(null);
    settle();
    assert.equal(node.style.transform, '');
    stop();
  });

  it('are other people\'s while their cursors are shown', () => {
    const peers = parsePeers([{ id: 'p2', state: { pointer: { x: 0, y: 342 } } }] as never, 'me', Date.now());
    assert.ok([...peers.values()][0]?.pointer, 'the peer has a pointer');
    useCollabPeers.setState({ peers });
    settle();
    assert.ok(gazer.x < -4);
    usePreferences.setState({ othersCursors: false });
    settle();
    assert.equal(gazer.x, 0);
    stop();
  });

  it('move art drawn in its own box by its units, and beads a peg at a time', () => {
    stop();
    const cell = 5.625;
    const beads: StickerEyes = { eyes: [[40, 40, 45.625, 45.625], [60, 40, 65.625, 45.625]], box: 100, reach: [cell, cell], step: cell, pupils: true };
    const stepping = createGazer({ x: 300, y: 300, w: 100, h: 100 }, beads);
    const eyesNode = { style: { transform: '' }, dataset: {} } as unknown as SVGElement;
    const stops = [installStickerGaze(), watchGaze(stepping, eyesNode)];
    useCamera.getState().setPointer({ x: 780, y: 333 });
    settle();
    assert.equal(eyesNode.style.transform, 'translate(5.63px, 0px)', 'a whole peg across, none down');
    useCamera.getState().setPointer({ x: 352, y: 334 });
    settle();
    assert.equal(eyesNode.style.transform, '', 'a pointer on the eyes: they stay on their pegs');
    stops.forEach((each) => each());
  });

  it('move nothing once the sticker is gone', () => {
    stop();
    useCamera.getState().setPointer({ x: 20, y: 342 });
    assert.equal(settle(), 0);
  });
});
