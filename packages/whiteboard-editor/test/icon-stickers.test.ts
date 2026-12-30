/**
 * Tests of the icon stickers: their components and the pictures made of them. (What each role is offered and the
 * version-history wiring: `@openartifactsai/editor-kit`.)
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ICON_STICKERS } from '@openartifactsai/whiteboard-core';
import { iconShapePath, iconShapes, iconStickerColor, iconStickerPicture, spacedPath } from '../src/lib/sticker-icon-picture.ts';
import { stickerIconComponent } from '../src/lib/sticker-icons.ts';
import { PICTURE_BOX, PLATE_SHIFT, STICKER_INK } from '../src/lib/sticker-picture.ts';

describe('icon stickers', () => {
  it('have a lucide component each', () => {
    const missing = ICON_STICKERS.filter((sticker) => stickerIconComponent(sticker.icon) === undefined).map((sticker) => sticker.icon);
    assert.deepEqual(missing, []);
  });

  it('have shapes each, every one read into a picture inside the box', () => {
    const unread: string[] = [];
    const outside: string[] = [];
    for (const { icon } of ICON_STICKERS) {
      const shapes = iconShapes(icon) ?? [];
      const picture = iconStickerPicture(icon);
      const lines = picture?.marks.filter((mark) => mark.kind === 'line' && mark.color === STICKER_INK).length ?? 0;
      if (shapes.length === 0 || shapes.some((shape) => iconShapePath(shape) === undefined) || lines < shapes.length) unread.push(icon);
      const values = picture?.marks.flatMap((mark) => (mark.kind === 'line' ? mark.points : mark.kind === 'area' ? mark.rings.flat() : [])) ?? [];
      if (values.some((value) => value < 0 || value > PICTURE_BOX)) outside.push(icon);
    }
    assert.deepEqual(unread, [], 'every shape of every icon is drawn');
    assert.deepEqual(outside, []);
  });

  it('print what an icon closes in its colour, a little off the line', () => {
    const heart = iconStickerPicture('heart')!.marks;
    assert.deepEqual(
      heart.map((mark) => mark.kind),
      ['area', 'line'],
    );
    const [plate, line] = heart;
    assert.ok(plate?.kind === 'area' && line?.kind === 'line');
    assert.equal(plate.color, iconStickerColor('heart'));
    assert.equal(line.color, STICKER_INK);
    assert.equal(Math.round((plate.rings[0]![0]! - line.points[0]!) * 10) / 10, PLATE_SHIFT);
  });

  it('give a shape inside another the pale tint, and an icon that closes nothing coloured lines', () => {
    const target = iconStickerPicture('target')!.marks.filter((mark) => mark.kind === 'area').map((mark) => mark.color);
    assert.equal(target.length, 3);
    assert.equal(target[0], target[2]);
    assert.notEqual(target[0], target[1]);
    const check = iconStickerPicture('check')!.marks;
    assert.deepEqual(
      check.map((mark) => [mark.kind, mark.color]),
      [
        ['line', iconStickerColor('check')],
        ['line', STICKER_INK],
      ],
    );
  });

  it('read arc flags written without a space', () => {
    assert.equal(spacedPath('M2 3a1.5 1.5 0 00-2.474-1.561l-9 9'), 'M 2 3 a 1.5 1.5 0 0 0 -2.474 -1.561 l -9 9');
    assert.equal(spacedPath('M0 0a5 5 0 0110 0 5 5 0 01-10 0z'), 'M 0 0 a 5 5 0 0 1 10 0 5 5 0 0 1 -10 0 z');
    assert.equal(spacedPath('M0 0 oops'), 'M0 0 oops', 'what is not path data is left as it is');
  });
});

describe('icon sticker moves', () => {
  it('gives every listed icon one move the stickers know', async () => {
    const { ICON_STICKER_MOVES, iconStickerMove } = await import('../src/lib/sticker-icon-moves.ts');
    const { ICON_STICKERS, LINE_STICKER_MOVES } = await import('@openartifactsai/whiteboard-core');
    const icons = new Set(ICON_STICKERS.map((sticker) => sticker.icon));
    const seen = new Set<string>();
    for (const [move, names] of Object.entries(ICON_STICKER_MOVES)) {
      assert.ok((LINE_STICKER_MOVES as readonly string[]).includes(move), move);
      for (const name of names) {
        assert.ok(icons.has(name), `${name} is an icon sticker`);
        assert.ok(!seen.has(name), `${name} has one move`);
        seen.add(name);
        assert.equal(iconStickerMove(name), move);
      }
    }
    assert.equal(iconStickerMove('heart'), 'beat');
    assert.equal(iconStickerMove('house'), 'hop', 'an icon not listed hops');
  });

  it('counts icon stickers and drawn stickers as drawn from marks, emoji not', async () => {
    const { isPictureSticker } = await import('../src/lib/sticker-icon-picture.ts');
    const sticker = (more: Record<string, unknown>) => ({ id: 's1', type: 'sticker', x: 0, y: 0, w: 48, h: 48, glyph: '⭐', ...more }) as never;
    assert.equal(isPictureSticker(sticker({ art: 'icon-heart' })), true);
    assert.equal(isPictureSticker(sticker({ art: 'lightbulb' })), false);
    assert.equal(isPictureSticker(sticker({})), false);
    assert.equal(isPictureSticker(sticker({ title: 'A dot', strokes: ['M10 10 L90 90'] })), true);
  });
});

describe('icon sticker eyes', () => {
  it('finds every eye of the icons that have some, and takes the picture apart around them', async () => {
    const { ICON_STICKER_EYES } = await import('../src/lib/sticker-icon-picture.ts');
    for (const [icon, spec] of Object.entries(ICON_STICKER_EYES)) {
      const picture = iconStickerPicture(icon);
      assert.ok(picture?.gaze, `${icon} has eyes`);
      const { rest, eyes, where } = picture.gaze;
      assert.equal(where.eyes.length, spec.at.length, icon);
      assert.equal(where.box, PICTURE_BOX);
      assert.ok(eyes.length > 0 && rest.length > 0, icon);
      assert.equal(rest.length + eyes.length, picture.marks.length, `${icon}: nothing is drawn twice or lost`);
      for (const [left, top, right, bottom] of where.eyes) assert.ok(left >= 0 && top >= 0 && right <= PICTURE_BOX && bottom <= PICTURE_BOX && right - left < 30 && bottom - top < 30, `${icon}: ${[left, top, right, bottom]}`);
    }
    assert.equal(iconStickerPicture('heart')?.gaze, undefined, 'an icon without eyes has none to move');
  });

  it('moves the two dots of a smile and leaves its mouth and face', () => {
    const { rest, eyes, where } = iconStickerPicture('smile')!.gaze!;
    assert.deepEqual(eyes.map((mark) => mark.kind), ['line', 'line']);
    assert.ok(rest.some((mark) => mark.kind === 'area'), 'the face keeps its colour plate');
    assert.ok(Math.abs((where.eyes[0]![1] + where.eyes[0]![3]) / 2 - (where.eyes[1]![1] + where.eyes[1]![3]) / 2) < 0.5, 'the eyes are level');
    assert.equal(where.pupils, undefined, 'they blink');
    assert.equal(iconStickerPicture('eye')!.gaze!.where.pupils, true, 'a pupil in its white does not');
  });
});
