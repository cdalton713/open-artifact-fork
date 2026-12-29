/**
 * Web embeds in the board picture: which pages are drawn, within the pixel
 * budget, what the board says about the blank ones, and the picture an
 * embed sends back.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { BoardElement, HtmlElement } from '@openartifactsai/whiteboard-core';
import { EMBED_POSE_SCRIPT, readEmbedPortMessage } from '../src/elements/embed.ts';
import { missingPictures, boardPictureNotes, embedPageBox, pictureNotesTitle, planEmbedShots } from '../src/lib/embed-shots.ts';

const embed = (id: string, w = 402, h = 326, html = '<p>hi</p>'): HtmlElement => ({ type: 'html', id, x: 0, y: 0, w, h, html });

describe('embeds in the board picture', () => {
  it('draws the page inside the card, below its tab', () => {
    assert.deepEqual(embedPageBox({ x: 10, y: 20, w: 402, h: 326 }), { x: 11, y: 45, w: 400, h: 300 });
  });

  it('asks the running embeds with HTML for their pages, at the picture scale', () => {
    const elements: BoardElement[] = [embed('a'), embed('b'), embed('c', 402, 326, '  '), embed('d')];
    const { asks, embeds } = planEmbedShots(elements, 2, (id) => id !== 'b');
    assert.equal(embeds, 3);
    assert.deepEqual(asks, [
      { id: 'a', width: 800, height: 600 },
      { id: 'd', width: 800, height: 600 },
    ]);
  });

  it('asks for at most 8192 pixels a side', () => {
    assert.deepEqual(planEmbedShots([embed('wide', 9002, 326)], 1, () => true).asks, [{ id: 'wide', width: 8192, height: 300 }]);
  });

  it('stops asking once the pixels run out', () => {
    const { asks } = planEmbedShots([embed('a'), embed('b'), embed('c', 12, 36)], 1, () => true, 130_000);
    assert.deepEqual(
      asks.map((ask) => ask.id),
      ['a', 'c'],
    );
  });

  it('says what the picture leaves out', () => {
    assert.deepEqual(boardPictureNotes(0, false), []);
    assert.deepEqual(boardPictureNotes(0, true), ['The picture shows only this page.']);
    assert.deepEqual(boardPictureNotes(1, false), ['1 web embed is blank in the picture.']);
    assert.deepEqual(boardPictureNotes(2, true), ['The picture shows only this page, and 2 web embeds are blank in it.']);
    assert.equal(pictureNotesTitle([]), undefined);
    assert.equal(pictureNotesTitle(['The picture shows only this page.']), 'Export notes: The picture shows only this page.');
    assert.equal(pictureNotesTitle(['One.', 'Two.', 'Three.']), 'Export notes: One. (+2 more)');
  });

  it('takes back a picture of the size asked for, and nothing else', () => {
    const pixels = new ArrayBuffer(2 * 3 * 4);
    assert.deepEqual(readEmbedPortMessage({ kind: 'shot', shot: 1, width: 2, height: 3, pixels }), { kind: 'shot', shot: 1, width: 2, height: 3, pixels });
    assert.deepEqual(readEmbedPortMessage({ kind: 'shot', shot: 1, width: 2, height: 3, pixels: null }), { kind: 'shot', shot: 1, width: 2, height: 3, pixels: null });
    assert.equal(readEmbedPortMessage({ kind: 'shot', shot: 1, width: 2, height: 3, pixels: new ArrayBuffer(4) }), undefined);
    assert.equal(readEmbedPortMessage({ kind: 'shot', shot: 1, width: 0, height: 3, pixels: null }), undefined);
    assert.equal(readEmbedPortMessage({ kind: 'shot', shot: 1, width: 2.5, height: 3, pixels: null }), undefined);
  });
});

describe('the animations of an embed in its picture', () => {
  type Play = { state: string; ends: number; fill?: string; pseudo?: string; style?: string | null };

  /** A page with one animated element per entry, each committing `left:<index>px`. */
  function pageWith(plays: Play[]) {
    const calm = { disabled: false };
    const seen: boolean[] = [];
    const elements = plays.map((play) => {
      const attributes: { style: string | null } = { style: play.style ?? null };
      return {
        attributes,
        getAttribute: () => attributes.style,
        setAttribute: (_name: string, value: string) => void (attributes.style = value),
        removeAttribute: () => void (attributes.style = null),
        style: { setProperty: (name: string, value: string, priority: string) => void (attributes.style = `${attributes.style ?? ''}${name}:${value}!${priority};`) },
      };
    });
    const animations = plays.map((play, index) => ({
      playState: play.state,
      effect: { target: elements[index], pseudoElement: play.pseudo ?? null, getComputedTiming: () => ({ endTime: play.ends, fill: play.fill ?? 'none' }) },
      finish() {
        seen.push(calm.disabled);
        this.playState = 'finished';
      },
      commitStyles: () => void (elements[index]!.attributes.style = `${elements[index]!.attributes.style ?? ''}left:${index}px;`),
    }));
    const document = { querySelector: () => calm, getAnimations: () => animations };
    const run = <T>(code: string): T => runInNewContext(`${EMBED_POSE_SCRIPT};${code}`, { document });
    return { calm, seen, styles: () => elements.map((element) => element.attributes.style), run };
  }

  it('finishes what has an end, with the calm style off', () => {
    const page = pageWith([
      { state: 'running', ends: 1000 },
      { state: 'running', ends: Infinity },
      { state: 'paused', ends: 1000 },
    ]);
    assert.equal(page.run('freely(finishAll)'), true);
    assert.deepEqual(page.seen, [true]);
    assert.equal(page.calm.disabled, false);
    assert.equal(pageWith([{ state: 'running', ends: Infinity }]).run('freely(finishAll)'), false);
  });

  it('writes what repeats or is paused where it stands, and what keeps its last frame, then puts the styles back', () => {
    const page = pageWith([
      { state: 'running', ends: Infinity, style: 'top:1px;' },
      { state: 'paused', ends: 1000 },
      { state: 'finished', ends: 1000, fill: 'forwards' },
      { state: 'finished', ends: 1000, fill: 'none' },
      { state: 'running', ends: Infinity, pseudo: '::before' },
    ]);
    const undo = page.run<() => void>('pose()');
    assert.deepEqual(page.styles(), ['top:1px;left:0px;animation-name:none!important;', 'left:1px;animation-name:none!important;', 'left:2px;', null, 'left:4px;']);
    undo();
    assert.deepEqual(page.styles(), ['top:1px;', null, null, null, null]);
  });
});

it('counts each unavailable picture once per element and puts the warning first', () => {
  const item = { type: 'image', x: 0, y: 0, w: 48, h: 52, src: 'photo.png' } as const;
  const items = [{ ...item, id: 'x' }, { ...item, id: 'y' }, { ...item, id: 'z' }];
  const shown = new Map([['x', 'rendered']]);
  const loaded = new Map([['rendered', true]]);
  const lost = missingPictures(items, shown, loaded);
  assert.equal(lost, 2);
  assert.deepEqual(boardPictureNotes(2, true, lost), [
    '2 images couldn\u2019t be loaded, so they\u2019re blank in the picture.',
    'The picture shows only this page, and 2 web embeds are blank in it.',
  ]);
  assert.deepEqual(boardPictureNotes(0, false, 1), ['1 image couldn\u2019t be loaded, so it\u2019s blank in the picture.']);
  loaded.set('photo.png', true);
  assert.deepEqual(boardPictureNotes(0, false, missingPictures(items, shown, loaded)), []);
});
