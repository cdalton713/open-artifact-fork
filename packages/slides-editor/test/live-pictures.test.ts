import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeText, pinNode, type BoxNode, type ImageNode, type Slide } from '@openartifactsai/slides-core';
import { cardFace, namedFace } from '../src/lib/card-face.ts';
import { cardDestination } from '../src/lib/cards.ts';
import { gatherPictures, pictureAsks, shortTitle, withPictures, type PictureAsk, type ShownArtifact } from '../src/lib/live-pictures.ts';

const href = 'open-artifacts://artifact/art_a1234567890';
const other = 'open-artifacts://artifact/art_b1234567890#slide-two';
const picture = 'data:image/png;base64,AAAA';
const shown: ShownArtifact = { title: 'Quarterly numbers', opens: 'http://127.0.0.1:9001/a/art_a1234567890' };
const always = (): boolean => true;
const known = (): ShownArtifact => shown;

const live = (link: string, shape: 'frame' | 'slide', rect: { x: number; y: number; w: number; h: number }): BoxNode => {
  const card = cardFace(link, shape, 'light');
  return pinNode({ ...card, artifact: { href: link, live: 'read' } }, rect) as BoxNode;
};
const frame = live(href, 'frame', { x: 100, y: 100, w: 804, h: 604 });
const whole = live(href, 'slide', { x: 0, y: 0, w: 1920, h: 1080 });
const slide = (...children: Slide['children']): Slide => ({ ...compileSlide('<section id="a"></section>', { id: 'a' }).slide, children });
const EMBED = compileSlide('<section id="a"><x-embed style="position:absolute;left:0;top:0;width:200px;height:200px"><p>Page</p></x-embed></section>', { id: 'a' }).slide.children;
const boxAt = (from: Slide, at = 0): BoxNode => {
  const node = from.children[at];
  assert.equal(node?.kind, 'box');
  return node as BoxNode;
};
const keyed = (asks: readonly PictureAsk[]): Map<string, string> => new Map(asks.map(({ key }) => [key, picture]));

describe('the pictures live cards need', () => {
  it('are of the page the card itself frames, which the host opens by the same address (`card-pictures.test.ts` of the daemon)', () => {
    const host = { origin: 'http://127.0.0.1:9001', self: 'art_self000001', nested: false, editable: false };
    const card = `${host.origin}/a/art_deck000001?toolbar=0&ask=0&open_artifacts_card=read`;
    const link = 'open-artifacts://artifact/art_deck000001';
    const framed = (to: string, type: string): string | undefined => cardDestination({ href: to, live: 'read' }, host, { title: 'Deck', type })?.frame;
    assert.equal(framed(link, 'slides'), `${card}#view-inline`);
    assert.equal(framed(link, 'data'), `${card}#view-inline`);
    assert.equal(framed(`${link}#slide-~intro`, 'slides'), `${card}#slide-~intro`);
    assert.equal(framed(link, 'docs'), card);
  });

  it('are asked for once each, at the size inside the edge of the card', () => {
    const asks = pictureAsks([slide(frame), slide(frame, live(other, 'frame', { x: 0, y: 0, w: 804, h: 604 })), slide(whole)], always);
    assert.deepEqual(asks.map(({ href: link, width, height }) => [link, width, height]), [
      [href, 800, 600], [other, 800, 600], [href, 1920, 1080],
    ]);
  });

  it('leave out links, cards inside other content and artifacts that can only be linked to', () => {
    const link = pinNode(cardFace(href, 'row', 'light'), { x: 0, y: 0, w: 640, h: 112 });
    const group: BoxNode = { kind: 'box', group: true, style: { position: 'absolute', left: '0px', top: '0px', width: '900px', height: '900px' }, children: [frame] };
    assert.deepEqual(pictureAsks([slide(link, group)], always), []);
    assert.deepEqual(pictureAsks([slide(frame)], () => false), []);
  });

  it('leave out a whole slide that also holds a page, but not a card beside one', () => {
    assert.equal(EMBED[0]?.kind, 'embed');
    assert.deepEqual(pictureAsks([slide(whole, ...EMBED)], always), []);
    assert.equal(pictureAsks([slide(frame, ...EMBED)], always).length, 1);
  });
});

describe('a live card as it leaves the editor', () => {
  const pictures = keyed(pictureAsks([slide(frame), slide(whole)], always));

  it('is its picture, linked to the original, over words nobody sees', () => {
    const before = slide(frame);
    const card = boxAt(withPictures(before, pictures, known));
    assert.equal(card.artifact, undefined);
    assert.equal(card.style['border-radius'], '24px');
    assert.deepEqual([card.style.left, card.style.width, card.style.border], [frame.style.left, frame.style.width, frame.style.border]);
    const [words, image] = card.children as [BoxNode, ImageNode];
    assert.deepEqual([image.src, image.alt, image.link, image.style['border-radius'], image.style.width], [picture, shown.title, shown.opens, '24px', '100%']);
    assert.equal(nodeText(words), shown.title);
    assert.deepEqual(words.children.map(({ style }) => style.color), ['transparent']);
    assert.equal(boxAt(before), frame);
  });

  it('has no rounded corners and no link when it is the whole slide', () => {
    const card = boxAt(withPictures(slide(whole), pictures, known));
    const image = card.children[1] as ImageNode;
    assert.deepEqual([card.style['border-radius'], image.style['border-radius'], image.link], [undefined, undefined, undefined]);
  });

  it('keeps the heading of its cover only on a slide without one', () => {
    const tagOf = (from: Slide, at: number): unknown => {
      const text = (boxAt(withPictures(from, pictures, known), at).children[0] as BoxNode).children[0];
      return text?.kind === 'text' ? text.tag : undefined;
    };
    assert.equal(tagOf(slide(whole), 0), 'h2');
    assert.equal(tagOf(slide({ kind: 'text', tag: 'h1', style: {}, runs: [{ text: 'Results' }] }, whole), 1), 'p');
  });

  it('keeps every word of a cover someone wrote', () => {
    const own = compileSlide(
      `<section id="a"><div data-live data-artifact="${href}" style="padding:128px;inset:0;position:absolute"><h2><a href="${href}">Revenue dashboard</a></h2><p>By region</p></div></section>`,
      { id: 'a' },
    ).slide;
    const asks = pictureAsks([own], always);
    assert.equal(asks.length, 1);
    assert.deepEqual(nodeText(boxAt(withPictures(own, new Map(), known))), 'Revenue dashboard\nBy region');
    const words = boxAt(withPictures(own, keyed(asks), known)).children[0]!;
    assert.equal(nodeText(words), 'Revenue dashboard\nBy region');
  });

  it('is its cover under the current name when there is no picture', () => {
    const card = boxAt(withPictures(slide(frame), new Map(), known));
    assert.deepEqual(card, { ...namedFace(frame, shown.title), artifact: frame.artifact });
    assert.match(nodeText(card), /^Quarterly numbers\nart_a1234567890/);
    const group: BoxNode = { kind: 'box', style: {}, children: [frame] };
    assert.match(nodeText(withPictures(slide(group), pictures, known).children[0]!), /^Quarterly numbers/);
  });

  it('stays as it is when nothing is known of its artifact, or it is only a link', () => {
    const before = slide(frame, pinNode(cardFace(href, 'row', 'light'), { x: 0, y: 0, w: 640, h: 112 }));
    assert.equal(withPictures(before, pictures, () => undefined), before);
    assert.equal(withPictures(before, pictures, known).children[1], before.children[1]);
  });

  it('shortens a long name and leaves the title alone when there is none', () => {
    assert.equal(shortTitle('a'.repeat(60)), 'a'.repeat(60));
    assert.equal(shortTitle('\u{1F600}'.repeat(61)), `${'\u{1F600}'.repeat(59)}\u2026`);
    assert.equal(namedFace(frame, ''), frame);
  });
});

describe('gathering pictures', () => {
  const asks = Array.from({ length: 8 }, (_, i): PictureAsk => ({ key: String(i), href, width: 10, height: 10 }));

  it('takes no more than so many at once and leaves out those that fail', async () => {
    let running = 0;
    let most = 0;
    const taken = await gatherPictures(asks, async ({ key }) => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 1));
      running--;
      if (key === '3') throw new Error('no picture');
      return `picture ${key}`;
    }, { atOnce: 3, withinMs: 5000 });
    assert.equal(most, 3);
    assert.deepEqual([...taken.keys()].sort(), ['0', '1', '2', '4', '5', '6', '7']);
    assert.equal(taken.get('4'), 'picture 4');
  });

  it('gives what it has when the time is up, and stops the rest', async () => {
    const stopped: string[] = [];
    let asked = 0;
    const taken = await gatherPictures(asks, ({ key }, timeoutMs, signal) => {
      asked++;
      assert.ok(timeoutMs <= 20, `no more than the time there is: ${timeoutMs}`);
      if (key === '0') return Promise.resolve('picture');
      return new Promise(() => signal.addEventListener('abort', () => stopped.push(key)));
    }, { atOnce: 2, withinMs: 20 });
    assert.deepEqual([...taken], [['0', 'picture']]);
    assert.deepEqual(stopped, ['1', '2']);
    assert.equal(asked, 3);
  });

  it('ends at once when the export is stopped', async () => {
    const stop = new AbortController();
    const gathered = gatherPictures(asks, () => new Promise(() => {}), { atOnce: 6, withinMs: 60_000, signal: stop.signal });
    stop.abort();
    assert.equal((await gathered).size, 0);
    assert.equal((await gatherPictures(asks, () => Promise.resolve('picture'), { atOnce: 6, withinMs: 60_000, signal: stop.signal })).size, 0);
  });
});
