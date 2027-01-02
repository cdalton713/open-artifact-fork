/**
 * Tests of the icon stickers: their components and the pictures made of them. (What each role is offered and the
 * version-history wiring: `@openartifactsai/editor-kit`.)
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ICON_STICKERS } from '@openartifactsai/whiteboard-core';
import { iconShapePath, iconShapes, iconStickerColor, iconStickerPicture, spacedPath } from '../src/lib/sticker-icon-picture.ts';
import { stickerIconComponent } from '../src/lib/sticker-icons.ts';
import { PAPER_DEPTH, PICTURE_BOX, STICKER_HUE_SHADES, STICKER_INK } from '../src/lib/sticker-picture.ts';

/** The tones only the edge of the paper is in. */
const EDGE_TONES = new Set(Object.values(STICKER_HUE_SHADES).map((shades) => shades.dark));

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
      const lines = picture?.marks.filter((mark) => mark.kind === 'line' && !EDGE_TONES.has(mark.color)).length ?? 0;
      if (shapes.length === 0 || shapes.some((shape) => iconShapePath(shape) === undefined) || lines < shapes.length) unread.push(icon);
      const values = picture?.marks.flatMap((mark) => (mark.kind === 'line' ? mark.points : mark.kind === 'area' ? mark.rings.flat() : [])) ?? [];
      if (values.some((value) => value < 0 || value > PICTURE_BOX)) outside.push(icon);
    }
    assert.deepEqual(unread, [], 'every shape of every icon is drawn');
    assert.deepEqual(outside, []);
  });

  it('cut what an icon closes from paper of its colour, with no line round it and a darker edge below', () => {
    const heart = iconStickerPicture('heart')!.marks;
    assert.deepEqual(
      heart.map((mark) => mark.kind),
      ['area', 'line', 'area', 'line'],
    );
    const [edge, edgeLine, shape, round] = heart;
    assert.ok(edge?.kind === 'area' && shape?.kind === 'area' && round?.kind === 'line');
    assert.equal(shape.color, iconStickerColor('heart'));
    assert.equal(shape.color, STICKER_HUE_SHADES.red.base, 'a heart is red');
    assert.equal(round.color, shape.color, 'the line round a shape is the shape, not an outline');
    assert.deepEqual([edge.color, edgeLine?.color], [STICKER_HUE_SHADES.red.dark, STICKER_HUE_SHADES.red.dark]);
    assert.deepEqual(
      [0, 1].map((at) => Math.round((edge.rings[0]![at]! - shape.rings[0]![at]!) * 10) / 10),
      [0, PAPER_DEPTH],
      'the edge shows straight below',
    );
    assert.ok(!heart.some((mark) => mark.color === STICKER_INK), 'nothing is outlined');
  });

  it('gives each shape a colour of its own, and only the ones that lie on nothing an edge', () => {
    const target = iconStickerPicture('target')!.marks.filter((mark) => mark.kind === 'area').map((mark) => mark.color);
    assert.equal(target.length, 4, 'one edge and three rings');
    assert.equal(target[0], STICKER_HUE_SHADES.red.dark);
    assert.equal(new Set(target).size, 4, 'no two rings share a colour');
  });

  it('draws an icon that closes nothing as thick lines of colour, one colour a shape', () => {
    const check = iconStickerPicture('check')!.marks;
    assert.deepEqual(
      check.map((mark) => [mark.kind, mark.color]),
      [
        ['line', STICKER_HUE_SHADES.green.dark],
        ['line', iconStickerColor('check')],
      ],
    );
    const cross = iconStickerPicture('x')!.marks.filter((mark) => !EDGE_TONES.has(mark.color)).map((mark) => mark.color);
    assert.equal(cross.length, 2);
    assert.notEqual(cross[0], cross[1]);
  });

  it('draws a detail on a shape in white, and in dark indigo on amber yellow or on a face', () => {
    const details = (icon: string): string[] => {
      const marks = iconStickerPicture(icon)!.marks;
      const shape = marks.findIndex((mark) => mark.kind === 'area' && !EDGE_TONES.has(mark.color));
      return [...new Set(marks.slice(shape + 2).map((mark) => mark.color))];
    };
    assert.deepEqual(details('circle-check'), ['#FFFFFF']);
    assert.deepEqual(details('triangle-alert'), [STICKER_INK]);
    assert.deepEqual(details('ghost'), [STICKER_INK]);
  });

  it('takes the colour people expect where there is one, and one of the set by name otherwise', async () => {
    const { ICON_HUES, iconStickerHue } = await import('../src/lib/sticker-icon-picture.ts');
    assert.deepEqual(['heart', 'sun', 'leaf', 'cloud'].map(iconStickerHue), ['red', 'ochre', 'green', 'blue']);
    for (const { icon } of ICON_STICKERS) assert.ok(ICON_HUES.includes(iconStickerHue(icon)), icon);
    assert.equal(iconStickerHue('house'), iconStickerHue('house'));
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
    assert.ok(rest.some((mark) => mark.kind === 'area'), 'the face keeps its shape');
    assert.ok(Math.abs((where.eyes[0]![1] + where.eyes[0]![3]) / 2 - (where.eyes[1]![1] + where.eyes[1]![3]) / 2) < 0.5, 'the eyes are level');
    assert.equal(where.pupils, undefined, 'they blink');
    assert.equal(iconStickerPicture('eye')!.gaze!.where.pupils, true, 'a pupil in its white does not');
  });
});
