import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GRIP_SHARE, Spring, bendLight, bendSheet, distanceToRect, dropDepth, gripShare, seen, shadeColor } from '../src/lib/note-peel.ts';

describe('a held note', () => {
  it('lies flat when it does not curl, its outline the whole sheet', () => {
    const sheet = bendSheet(0, 0);
    assert.ok(sheet.face.every(([, , height]) => height === 0));
    const us = sheet.face.map(([u]) => u);
    const vs = sheet.face.map(([, v]) => v);
    assert.deepEqual([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)], [-0.5, 0.5, 0, 1]);
    assert.equal(sheet.over, undefined);
  });

  it('keeps the strip by the top flat and raises the far edge, drawn shorter as it bends up', () => {
    const sheet = bendSheet(0.4, 0);
    const top = sheet.face.filter(([, v]) => v <= GRIP_SHARE);
    assert.ok(top.length > 0 && top.every(([, , height]) => height === 0));
    const far = Math.max(...sheet.face.map(([, v]) => v));
    assert.ok(far < 1, 'the bent part reaches less far down');
    assert.ok(Math.max(...sheet.face.map(([, , height]) => height)) > 0.1);
    assert.equal(sheet.over, undefined, 'a light curl does not turn over');
  });

  it('turns the far part over when it curls hard, and runs the fold askew when it swings', () => {
    const hard = bendSheet(0.9, 0);
    assert.ok(hard.over !== undefined && hard.over.length > 2);
    const swung = bendSheet(0.4, 0.8);
    assert.ok(swung.axis[0] > 0.2, 'the bend leans with the twist');
    const left = bendSheet(0.4, -0.8);
    assert.ok(left.axis[0] < -0.2);
  });

  it('draws raised parts nearer: larger and higher', () => {
    const [x, y] = seen([0.4, 1, 0.5]);
    assert.ok(x > 0.4);
    assert.ok(y < 1 + 0.2);
    assert.deepEqual(seen([0.2, 0.3, 0]), [0.2, 0.3]);
  });

  it('lights the bend as it rises and darkens it as it turns away', () => {
    assert.equal(bendLight(0), 0);
    assert.ok(bendLight(0.8) > 0.1);
    assert.ok(bendLight(2) < 0);
    assert.equal(shadeColor('#ffcc00', 0), 'rgb(255 204 0)');
    assert.equal(shadeColor('#000000', 1), 'rgb(255 255 255)');
    const deeper = shadeColor('#ffcc00', -0.5).match(/\d+/g)!.map(Number);
    assert.ok(deeper[0]! < 255 && deeper[1]! < 204);
  });

  it('springs towards its target and settles there', () => {
    const spring = new Spring(0, 380, 32);
    let value = 0;
    for (let i = 0; i < 120 && !spring.settled; i++) value = spring.step(1, 1 / 60);
    assert.equal(value, 1);
    assert.ok(spring.settled);
    assert.equal(new Spring(0, 10, 1).step(5, Infinity), 5);
  });

  it('hangs a dropped note below the pointer by its grip', () => {
    assert.equal(gripShare(180, 1), 0.1);
    assert.equal(gripShare(180, 0.05), 0.5);
    assert.equal(dropDepth(180, 1), 180 * 0.4);
    assert.ok(dropDepth(180, 4) > dropDepth(180, 1), 'zoomed in, the grip is relatively nearer the top');
    assert.equal(distanceToRect({ x: 5, y: 5 }, { left: 0, top: 0, right: 10, bottom: 10 }), 0);
    assert.equal(distanceToRect({ x: 13, y: 14 }, { left: 0, top: 0, right: 10, bottom: 10 }), 5);
  });
});
