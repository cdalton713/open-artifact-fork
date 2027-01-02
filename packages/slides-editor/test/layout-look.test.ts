import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { compileSlide, LAYOUT_IDS, makeLayout, nodeText, parseDeckIndex, setSlideSize, walkNodes, type Slide, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { slideFromLayout } from '../src/services/new-slide.ts';
import { layoutInDeckLook } from '../src/services/theme/layout-look.ts';
import { configureDeck, useDeck } from '../src/state/deck.ts';

const page = (style: string, body: string, id = 'a', attrs = ''): Slide => compileSlide(`<section id="${id}" style="${style}"${attrs}>${body}</section>`, { id, lints: false }).slide;
const styleOf = (slide: Slide, kind: SlideNode['kind'], tag?: string): StyleMap => {
  let found: StyleMap | undefined;
  walkNodes(slide, (node) => {
    if (!found && node.kind === kind && (!tag || (node.kind === 'text' && node.tag === tag))) found = node.style;
  });
  assert.ok(found, `no ${tag ?? kind}`);
  return found;
};
const after = (current: Slide, layout: (typeof LAYOUT_IDS)[number] = 'title-body', slides: Slide[] = [current]): Slide => layoutInDeckLook(makeLayout(layout, 'new'), current, slides);

const titled = (style = 'left:96px;top:160px;width:1200px'): Slide => page('background:#101828;color:#ffffff', `<h2 style="position:absolute;${style}">Heading</h2>`);

describe('a layout put into a deck', () => {
  it('takes the background, and starts where the heading of the current slide does', () => {
    const { style } = after(titled());
    assert.equal(style.background, '#101828');
    assert.equal(style.color, '#ffffff');
    assert.equal(style.padding, '160px 96px 128px');
  });

  it('keeps the space right of the heading when a page can have it', () => {
    assert.equal(after(titled('left:96px;top:160px;width:1664px')).style.padding, '160px 160px 128px 96px');
    assert.equal(after(titled('right:96px;top:160px;width:1664px')).style.padding, '160px 96px 128px 160px');
  });

  it('goes by the padding of the nearest slide before it that has some', () => {
    const near = page('padding:64px 80px', '<p>One</p>', 'near');
    const plain = page('background:#ffffff', '<p>Two</p>', 'plain');
    const later = page('padding:200px', '<p>Three</p>', 'later');
    const made = after(plain, 'title-body', [near, plain, later]);
    assert.equal(made.style.padding, '64px 80px 128px');
    assert.equal(styleOf(made, 'text', 'p')['max-width'], `${Math.round((1200 * 1760) / 1664)}px`);
  });

  it('keeps its own place when no slide has one it can use', () => {
    for (const current of [titled('left:300px;top:160px'), titled('left:96px;top:400px'), titled('left:96px;top:1200px'), page('padding:300px', '<p>One</p>')]) {
      assert.equal(after(current).style.padding, '128px', JSON.stringify(current.children[0]!.style));
    }
  });

  it('leaves what the layout centers in the middle', () => {
    assert.equal(after(titled(), 'quote').style.padding, '128px');
    assert.equal(styleOf(after(titled(), 'quote'), 'text', 'h2')['max-width'], '1500px');
    assert.equal(after(titled(), 'section').style.padding, '128px 96px');
  });

  it('colors its words as the deck does on this background, where they can be read', () => {
    const current = page('background:#101828;color:#ffffff;padding:128px', '<h2 style="color:#ffd166">Heading</h2><p style="color:#c7d2fe">One</p><p style="color:#1f2937">Too dark</p>');
    const made = after(current);
    assert.equal(styleOf(made, 'text', 'h2').color, '#ffd166');
    assert.equal(styleOf(made, 'text', 'p').color, '#c7d2fe');
    assert.equal(styleOf(after(titled(), 'title'), 'text', 'p').color, undefined);
  });

  it('has words that show without the photo laid over the current slide', () => {
    const photo = '<img src="a.png" alt="" style="position:absolute;left:0px;top:0px;width:1920px;height:1080px">';
    const made = after(page('color:#ffffff', `${photo}<h1 style="position:absolute;left:96px;top:300px">Cover</h1>`));
    assert.equal(made.style.color, undefined);
    assert.equal(styleOf(made, 'text', 'h2').color, undefined);
    assert.equal(made.children.length, 2);
  });

  it('is set in the type of the deck, one it lacks made from the nearest it has', () => {
    const current = page('padding:128px', `<h2 style="font-family:Georgia, serif;font-size:56px;font-weight:500">Heading</h2><p style="font-size:28px">One</p>`);
    const made = after(current);
    assert.equal(styleOf(made, 'text', 'h2')['font-size'], '56px');
    assert.equal(styleOf(made, 'text', 'h2')['font-family'], 'Georgia, serif');
    assert.equal(styleOf(made, 'text', 'p')['font-size'], '28px');
    const title = styleOf(after(current, 'title'), 'text', 'h1');
    assert.equal(title['font-size'], '112px');
    assert.equal(title['font-weight'], '500');
  });

  it('sets a lead no smaller than the headings as body text', () => {
    const current = page('padding:128px', '<h2 style="font-size:36px">Heading</h2><p style="font-size:24px;line-height:1.5">One</p><p style="font-size:40px;line-height:1.35">Lead</p>');
    assert.equal(styleOf(after(current, 'bullets'), 'list')['font-size'], '24px');
    assert.equal(styleOf(after(current, 'title'), 'text', 'p')['font-size'], '40px');
  });

  it('sets charts and tables in the body font', () => {
    const current = page('background:#101828;color:#ffffff;padding:128px', '<p style="font-family:Georgia, serif;color:#c7d2fe">One</p>');
    const chart = page('background:#ffffff', '<x-chart kind="column" style="width:800px;height:400px"><table><tr><th></th><th>A</th></tr><tr><th>Q1</th><td>1</td></tr></table></x-chart>', 'chart');
    const made = layoutInDeckLook(chart, current, [current]);
    assert.equal(styleOf(made, 'chart')['font-family'], 'Georgia, serif');
    assert.equal(styleOf(made, 'chart').color, '#c7d2fe');
    assert.equal(styleOf(after(current, 'table'), 'table')['font-family'], 'Georgia, serif');
  });

  it('reads the way the current slide does', () => {
    const made = after(page('padding:128px', '<p>One</p>', 'a', ' dir="rtl" lang="ar"'));
    assert.deepEqual([made.dir, made.lang], ['rtl', 'ar']);
  });

  it('is the plain layout in a deck without slides', () => {
    const plain = makeLayout('title', 'new');
    assert.equal(layoutInDeckLook(plain, undefined, []), plain);
  });
});

describe('the layouts of a narrower deck', () => {
  afterEach(() => setSlideSize(undefined));

  it('fit its slides', () => {
    setSlideSize('9:16');
    assert.equal(styleOf(makeLayout('image-caption', 'a'), 'image').width, '619px');
    assert.equal(styleOf(makeLayout('image-caption', 'a'), 'image').height, '394px');
  });
});

describe('a slide added from a layout', () => {
  const footer = (words: string, top = 1820, more = ''): string => `<p style="position:absolute;left:80px;top:${top}px;width:400px"${more}>${words}</p>`;
  const load = (slides: Record<string, string>): void => {
    const text = JSON.stringify({ v: 5, title: 'Deck', order: Object.keys(slides), size: '9:16' });
    configureDeck(parseDeckIndex(text).index, undefined, Object.keys(slides));
    useDeck.getState().load({
      title: 'Deck',
      readOnly: false,
      index: { text, hash: 'h' },
      slides: Object.fromEntries(Object.entries(slides).map(([id, body]) => [id, { text: `<section id="${id}" style="background:#101828;color:#ffffff">${body}</section>`, hash: `h-${id}` }])),
    });
  };
  const pinnedWords = (slide: Slide): string[] => slide.children.filter((node) => node.style.position === 'absolute').map(nodeText);
  Object.defineProperty(globalThis, 'document', { value: { querySelector: () => null }, configurable: true });
  beforeEach(() => setSlideSize('9:16'));
  afterEach(() => setSlideSize(undefined));

  it('has the footers the current slide shares with another, by the height of its slides', () => {
    load({ a: footer('New Co') + footer('Note', 1000), b: footer('New Co') + footer('Note', 1000) + footer('Only here', 1840) });
    assert.deepEqual(pinnedWords(slideFromLayout('title-body', 'new', 'b')), ['New Co']);
  });

  it('leaves a footer that comes in while presenting', () => {
    const built = footer('New Co', 1820, ' data-build-in="fade 1"');
    load({ a: built, b: built });
    assert.deepEqual(pinnedWords(slideFromLayout('blank', 'new', 'b')), []);
  });

  it('finds one held by the lower edge', () => {
    const low = '<p style="position:absolute;left:80px;bottom:40px;width:400px;height:40px">New Co</p>';
    load({ a: low, b: low });
    assert.deepEqual(pinnedWords(slideFromLayout('blank', 'new', 'a')), ['New Co']);
  });
});
