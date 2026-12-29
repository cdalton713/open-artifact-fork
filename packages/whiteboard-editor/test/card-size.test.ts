import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ARTIFACT_FRAME, cardSizeSignal, type BoardContent, type LinkElement } from '@openartifactsai/whiteboard-core';
import { fitCard, sizeForCard, waitForCardSize } from '../src/lib/card-size.ts';

it('counts equal intervals, including from zero, and waits for pointer release', () => {
  const fixed = waitForCardSize();
  assert.deepEqual([3, 3, 3, 3].map(height => fixed(height, false)), ['wait', 'wait', 'wait', 'apply']);
  const held = waitForCardSize();
  for (let i = 0; i < 5; i++) assert.equal(held(120, true), 'wait');
  assert.equal(held(120, false), 'apply');
  const watch = waitForCardSize();
  assert.equal(watch(120, false), 'wait');
  assert.equal(watch(130, false), 'wait');
  assert.equal(watch(130, false), 'wait');
  assert.equal(watch(130, true), 'wait');
  assert.equal(watch(130, false), 'apply');
  const silent = waitForCardSize();
  for (let i = 0; i < 11; i++) assert.equal(silent(0, false), 'wait');
  assert.equal(silent(0, false), 'apply');
  const emptied = waitForCardSize();
  assert.equal(emptied(160, false), 'wait');
  for (let i = 0; i < 12; i++) assert.equal(emptied(0, false), 'wait');
  assert.equal(emptied(0, false), 'apply');
  const changing = waitForCardSize();
  for (let i = 1; i <= 32; i++) assert.equal(changing(i, false), 'wait');
  assert.equal(changing(33, false), 'stop');
});

it('takes the live signal from the named local editor and height from the measured page', () => {
  const id = 'art_1234567890';
  const loaded = { openArtifacts: 'shell_hello', id, type: 'whiteboard' };
  assert.equal(cardSizeSignal(loaded, id, true), 'live');
  assert.equal(cardSizeSignal(loaded, 'other', true), undefined);
  assert.equal(cardSizeSignal(loaded, id, false), undefined);
  assert.equal(cardSizeSignal({ ...loaded, type: 'page' }, id, true), undefined);
  assert.equal(cardSizeSignal({ openArtifacts: 'embed_size', height: Infinity }, id, true), undefined);
  assert.equal(cardSizeSignal({ openArtifacts: 'embed_emit', height: 20 }, id, true), undefined);
  const tall = { shape: 2, across: 0.2, room: 0.5 };
  const reply = { openArtifacts: 'embed_size', height: 200, tall };
  assert.deepEqual(cardSizeSignal(reply, id, true), { height: 200, tall });
  assert.deepEqual(cardSizeSignal(reply, id, false), { height: 200 });
  assert.deepEqual(cardSizeSignal({ ...reply, height: null }, id, true), { height: 0 });
  assert.equal(cardSizeSignal({ ...reply, height: null }, id, false), undefined);
});

it('includes the card header and accounts for a scaled editor or an unscaled page', () => {
  const size = (height: number, scale = 1) => sizeForCard({ height }, ARTIFACT_FRAME, 304, scale);
  assert.deepEqual(size(0), { w: 560, h: 504 });
  assert.deepEqual(size(20), { w: 560, h: 140 });
  assert.deepEqual(size(240), { w: 560, h: 298 });
  assert.deepEqual(size(320, 0.625), { w: 560, h: 258 });
  assert.equal(size(298), undefined);
  assert.deepEqual(size(305), { w: 560, h: 363 });
  assert.deepEqual(size(1200), { w: 560, h: 504 });
  assert.equal(size(1200, Infinity), undefined);
});

it('uses the height after limiting it to choose the width for a tall part', () => {
  const fit = (shape: number, height: number) => sizeForCard({
    height, tall: { shape, across: 96 / 896, room: (486 - 96) / 896 },
  }, ARTIFACT_FRAME, 304, 0.625);
  assert.deepEqual(fit(2, 720), { w: 254, h: 504 });
  assert.deepEqual(fit(1.5, 720), { w: 319, h: 504 });
  assert.deepEqual(fit(10, 720), { w: 200, h: 504 });
  assert.deepEqual(fit(0.76, 720), { w: 560, h: 504 });
  assert.deepEqual(fit(1.5, 480), { w: 221, h: 358 });
});

it('grows a fresh frame and makes room, leaving locked and manually sized cards alone', () => {
  const card: LinkElement = { id: 'q', type: 'link', x: 0, y: 0, href: 'open-artifacts://artifact/art_1234567890', preview: ARTIFACT_FRAME };
  const below = { ...card, id: 'lower', y: 380 };
  const content: BoardContent = { elements: [card, below, { ...below, id: 'side', x: 700 }] };
  const grown = fitCard(content, 'q', card.href, { w: 560, h: 480 });
  assert.deepEqual(grown.elements.map(item => 'y' in item && item.y), [0, 500, 380]);
  const narrow = { w: 200, h: 480 };
  const beside: BoardContent = { elements: [card, { ...below, x: 250 }] };
  const fitted = fitCard(beside, 'q', card.href, narrow);
  assert.deepEqual((fitted.elements[0] as LinkElement).preview, { ...ARTIFACT_FRAME, ...narrow });
  assert.equal(fitted.elements[1], beside.elements[1]);
  assert.equal(fitCard(grown, 'q', card.href, narrow), grown);
  assert.equal(fitCard(content, 'q', 'another', narrow), content);
  const locked: BoardContent = { elements: [{ ...card, locked: true }] };
  assert.equal(fitCard(locked, 'q', card.href, narrow), locked);
});
