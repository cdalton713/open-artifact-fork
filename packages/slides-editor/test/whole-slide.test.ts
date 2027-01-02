import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { compileSlide, parseDeckIndex, pinnedRectOf, sectionsMap, serializeSlide, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { artifactName } from '../src/lib/artifact-words.ts';
import { cardOffers, type CardSetting } from '../src/lib/card-offers.ts';
import { cardAt, isCard, type CardNode } from '../src/lib/cards.ts';
import { cardSlideChange, coverOf, withSlideAt } from '../src/lib/whole-slide.ts';
import { configureDeck, deckOrder, useDeck } from '../src/state/deck.ts';

const other = 'art_a1234567890';
const self = 'art_1234567890';
const href = `open-artifacts://artifact/${other}`;
const WHOLE = { x: 0, y: 0, w: 1920, h: 1080 };
const card = ({ at = 'left:100px;top:100px;width:900px;height:600px', live = ' data-live="edit"', link = href } = {}): string =>
  `<div data-artifact="${link}"${live} style="position:absolute;${at}"><p>Plan</p></div>`;
const section = (id: string, body: string): string => `<section id="${id}" style="background:#102030;color:#fafafa">${body}</section>`;

function load(slides: Record<string, string>, sections: Record<string, { description: string; start: string }> = {}): void {
  const order = Object.keys(slides);
  const text = JSON.stringify({ v: 5, lists: 'css', title: 'Deck', order, sections });
  configureDeck(parseDeckIndex(text).index, null, order);
  useDeck.getState().load({
    title: 'Deck', readOnly: false, index: { text, hash: 'i' },
    slides: Object.fromEntries(Object.entries(slides).map(([id, body]) => [id, { text: section(id, body), hash: id }])),
  });
}

const slideOf = (id: string): Slide => useDeck.getState().slides[id]!.slide;
const order = (): string[] => deckOrder(useDeck.getState());
/** As the command does it, short of what it shows and says. */
function fill(id: string, path: NodePath, gap?: number): string {
  const state = useDeck.getState();
  const change = cardSlideChange(slideOf(id), path, { index: state.index, order: order(), id: 'new', gap });
  assert.ok(change);
  state.apply('Fill slide', { slides: change.slides, index: change.index }, { focus: change.shown });
  return change.shown;
}

describe('making a card a slide of its own', () => {
  beforeEach(() => load({ a: '<h1>One</h1>', b: `<h1>Two</h1>${card()}`, c: `<p></p>${card()}` }));

  it('covers its slide where it is when only empty places are there', () => {
    const before = slideOf('c');
    assert.equal(fill('c', [1]), 'c');
    assert.deepEqual(order(), ['a', 'b', 'c']);
    const after = slideOf('c').children;
    assert.equal(after.length, 2);
    assert.deepEqual(pinnedRectOf(after[1]!), WHOLE);
    assert.equal(isCard(after[1]) && after[1].artifact.live, 'edit');
    assert.equal(useDeck.getState().undo.length, 1);
    assert.deepEqual(useDeck.getState().undoStep(), { done: true, focus: 'c', spared: [] });
    assert.equal(slideOf('c'), before);
  });

  it('goes on a new slide after its own otherwise, on the same background, in one step', () => {
    const before = slideOf('b');
    assert.equal(fill('b', [1]), 'new');
    assert.deepEqual(order(), ['a', 'b', 'new', 'c']);
    assert.equal(slideOf('b').children.length, 1);
    const made = slideOf('new');
    assert.equal(made.children.length, 1);
    assert.equal(made.style.background, before.style.background);
    assert.equal(made.style.color, before.style.color);
    assert.deepEqual(pinnedRectOf(made.children[0]!), WHOLE);
    assert.equal(useDeck.getState().undo.length, 1);

    // Undo goes back to the slide it came from, redo to the new one.
    assert.deepEqual(useDeck.getState().undoStep(), { done: true, focus: 'b', spared: [] });
    assert.equal(slideOf('b'), before);
    assert.deepEqual(order(), ['a', 'b', 'c']);
    assert.deepEqual(useDeck.getState().redoStep(), { done: true, focus: 'new', spared: [] });
    assert.deepEqual(order(), ['a', 'b', 'new', 'c']);
  });

  it('goes where it was dropped, even from a slide with nothing else', () => {
    fill('c', [1], 0);
    assert.deepEqual(order(), ['new', 'a', 'b', 'c']);
    assert.equal(slideOf('c').children.length, 1);
  });

  it('is read back as it was written', () => {
    fill('b', [1]);
    const read = compileSlide(serializeSlide(slideOf('new')), { id: 'new' }).slide.children[0];
    assert.equal(isCard(read) && read.artifact.live, 'edit');
    assert.deepEqual(pinnedRectOf(read!), WHOLE);
  });

  it('shows a link live, and keeps the size of its card', () => {
    const link = cardAt(compileSlide(section('a', card({ live: '' })), { id: 'a' }).slide, [0])!;
    const cover = coverOf(link);
    assert.deepEqual(isCard(cover) && cover.artifact, { href, live: 'read', size: [900, 600] });
  });
});

describe('the section a new slide joins', () => {
  const index = parseDeckIndex(JSON.stringify({ v: 5, lists: 'css', title: 'Deck', order: ['a', 'b', 'c'], sections: sectionsMap([{ key: 'x', description: 'First', start: 'a' }, { key: 'y', description: 'Second', start: 'c' }]) })).index;
  const at = (gap: number) => withSlideAt(index, ['a', 'b', 'c'], 'new', gap);

  it('is the first one at the top of the deck, else the one of the slide before', () => {
    assert.deepEqual(at(0).order, ['new', 'a', 'b', 'c']);
    assert.equal(at(0).sections.x?.start, 'new');
    assert.deepEqual(at(2).order, ['a', 'b', 'new', 'c']);
    assert.equal(at(2).sections.y?.start, 'c');
    assert.deepEqual(at(3).order, ['a', 'b', 'c', 'new']);
    assert.equal(at(3).sections.x?.start, 'a');
  });
});

describe('the controls of a selected card', () => {
  const host = { origin: 'http://127.0.0.1:9001', self, nested: false, editable: true };
  const setting = (more: Partial<CardSetting> = {}): CardSetting => ({ host, info: { title: 'Plan', type: 'slides' }, embeds: true, crowded: false, ...more });
  const node = (options: Parameters<typeof card>[0]): CardNode => cardAt(compileSlide(section('a', card(options)), { id: 'a' }).slide, [0])!;
  const whole = { at: 'inset:0' };

  it('of a live frame: open it, make it a slide, show it as a card, allow edits', () => {
    const { opens, ownCover, ...offers } = cardOffers(node({}), setting());
    assert.equal(opens, `http://127.0.0.1:9001/a/${other}`);
    assert.equal(ownCover, true);
    assert.deepEqual(offers, { live: true, whole: false, slide: true, cover: false, display: true, edits: true });
  });

  it('of a link: make it a slide, or show it in the page', () => {
    const offers = cardOffers(node({ live: '' }), setting());
    assert.deepEqual([offers.opens, offers.slide, offers.display, offers.edits], [undefined, true, true, false]);
  });

  it('of a slide of its own: its cover', () => {
    const offers = cardOffers(node(whole), setting());
    assert.deepEqual([offers.slide, offers.cover, offers.display], [false, true, true]);
    assert.equal(cardOffers(node({ ...whole, live: '' }), setting()).cover, false);
  });

  it('without a live artifact beside another embed', () => {
    const offers = cardOffers(node(whole), setting({ crowded: true }));
    assert.deepEqual([offers.opens, offers.cover, offers.display, offers.edits], [undefined, false, true, false]);
    assert.equal(cardOffers(node({ live: '' }), setting({ crowded: true })).display, false);
    assert.equal(cardOffers(node({}), setting({ crowded: true })).slide, true);
  });

  it('of the deck itself, a page, or anything where nothing is shown live', () => {
    const itself = cardOffers(node({ link: `open-artifacts://artifact/${self}` }), setting());
    assert.deepEqual([itself.opens, itself.slide, itself.display, itself.edits], [undefined, false, true, false]);
    const page = cardOffers(node({ live: '' }), setting({ info: { title: 'Page', type: 'page' } }));
    assert.deepEqual([page.slide, page.display], [false, false]);
    const nowhere = cardOffers(node({ live: '' }), setting({ embeds: false, host: undefined }));
    assert.deepEqual([nowhere.slide, nowhere.display], [false, false]);
  });

  it('lets people edit only what can be edited where the link leads', () => {
    const edits = (type: string, place = ''): boolean => cardOffers(node({ link: href + place }), setting({ info: { title: 'Plan', type } })).edits;
    assert.equal(edits('slides', '#slide-~0123456789ab'), true);
    assert.equal(edits('slides', '#slide-~plan'), true);
    assert.equal(edits('slides', '#slide-2'), false);
    assert.equal(edits('motion'), false);
    assert.equal(edits('docs', '#heading'), true);
  });

  it('calls an artifact by its title, else by its kind', () => {
    assert.equal(artifactName({ title: ' Plan ', type: 'slides' }), 'Plan');
    assert.equal(artifactName({ title: ' ', type: 'slides' }), 'Slide deck');
    assert.equal(artifactName({ title: '', type: 'sheets' }), 'Artifact');
    assert.equal(artifactName(undefined), 'Artifact');
  });
});
