import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import { compileSlide, familyList, LIMITS, newDeckIndex, type DeckFace, type Slide } from '@openartifactsai/slides-core';
import type { InstalledSystem } from '../src/services/design-systems.ts';
import { lookStack, planLook, readThemeState, restyleDeck, slideInLook, slideInLooks, type LookPlan, type RestyledDeck, type ThemeState } from '../src/services/theme/look-plan.ts';
import { readThemeMemory, withThemeMemory } from '../src/services/theme/restyle.ts';
import { drawnWith, facesToShow, loadShown } from '../src/services/theme/shown-faces.ts';
import { analyzeSystem, type LookFamily } from '../src/services/theme/system.ts';
import { useDeck } from '../src/state/deck.ts';

const slide = (html: string, id: string): Slide => {
  const result = compileSlide(html.replace('<section', `<section id="${id}"`), { id });
  assert.deepEqual(result.diagnostics.filter((d) => d.level === 'error'), []);
  return result.slide;
};

const PAGES = [
  slide(
    '<section style="background:#ffffff;color:#111111;font-family:Georgia, serif"><h1 style="font-family:Arial, sans-serif">Title</h1>' +
      '<div style="background:#2563eb;padding:24px"><p style="color:#ffffff">On accent</p></div><p style="color:#6b7280">Muted</p></section>',
    's1',
  ),
  slide('<section style="background:#ffffff;color:#111111;font-family:Georgia, serif"><h2 style="font-family:Arial, sans-serif">Second</h2><p>Body</p></section>', 's2'),
].map((one) => ({ id: one.id, slide: one }));

const system = (namespace: string, heading: string, fonts: { family: string; file: string }[] = []): InstalledSystem => ({
  namespace,
  title: 'Night',
  colors: [],
  styles: [],
  look: analyzeSystem(
    namespace,
    'Night',
    normalizeTokens({
      name: 'Night',
      color: {
        themes: [{ id: 'dark', name: 'Dark' }, { id: 'light', name: 'Light' }],
        tokens: [
          { name: 'bg', value: { dark: '#0b1020', light: '#fafafa' } },
          { name: 'text', value: { dark: '#f5f5f5', light: '#121212' } },
          { name: 'text-muted', value: { dark: '#9aa3b5', light: '#5f6670' } },
          { name: 'primary', value: { dark: '#ff7a59', light: '#d9480f' } },
          { name: 'on-primary', value: { dark: '#1a0b05', light: '#ffffff' } },
        ],
      },
      type: {
        families: { display: heading, body: 'Verdana, sans-serif' },
        fonts,
        groups: [
          { name: 'Headings', family: 'display', styles: [{ name: 'Display', fontSize: 64 }] },
          { name: 'Text', family: 'body', styles: [{ name: 'Body', fontSize: 24 }] },
        ],
      },
    }).tokens,
  ),
});

const FILED = system('night', '"Acme Sans", sans-serif', [{ family: 'Acme Sans', file: 'acme.woff2' }]);
const deckOf = (pages = PAGES, faces: Record<string, DeckFace> = {}): RestyledDeck => ({ pages, held: [], faces });
const viewOf = ({ pages }: RestyledDeck, memory: ThemeState['memory'] = null): ThemeState => readThemeState(pages, memory, [FILED]);

const planned = (id: string, deck: RestyledDeck, memory: ThemeState['memory'] = null): LookPlan => {
  const plan = planLook(id, viewOf(deck, memory), deck, [FILED]);
  assert.ok(plan);
  return plan;
};
const wearing = (deck: RestyledDeck, plan: LookPlan): RestyledDeck => {
  const { slides, faces } = restyleDeck(deck, plan.colors, plan.fonts);
  return { ...deck, faces, pages: deck.pages.map(({ id, slide: own }) => ({ id, slide: slides[id] ?? own })) };
};

describe('a slide shown in a look', () => {
  it('is what the deck gets when it puts the look on', () => {
    const deck = deckOf();
    for (const id of ['night/dark', 'night/light']) {
      const plan = planned(id, deck);
      const worn = wearing(deck, plan);
      assert.deepEqual(PAGES.map((page) => slideInLook(page.slide, plan, deck)), worn.pages.map((page) => page.slide));
      assert.notEqual(worn.pages[0]!.slide, PAGES[0]!.slide);
    }
  });

  it('is the slide of before in the original look', () => {
    const plan = planned('night/dark', deckOf());
    const worn = wearing(deckOf(), plan);
    const memory = readThemeMemory(withThemeMemory(newDeckIndex('Deck'), plan.memory));
    const back = planned('', worn, memory);
    assert.deepEqual(worn.pages.map((page) => slideInLook(page.slide, back, worn)), PAGES.map((page) => page.slide));
  });

  it('keeps its typefaces where the deck has no room for the new ones', () => {
    const names = Array.from({ length: LIMITS.faces }, (_, i) => `Full ${i}`);
    const faces = Object.fromEntries(names.map((family, i) => [`full-${i}`, { family, src: `/_blob/font${i}` }]));
    const full = deckOf([...PAGES, { id: 's3', slide: { ...PAGES[1]!.slide, id: 's3', children: names.map((family) => ({ ...PAGES[1]!.slide.children[1]!, style: { 'font-family': `'${family}'` } })) } }], faces);
    const plan = planned('night/dark', full);
    const shown = slideInLook(PAGES[0]!.slide, plan, full);
    assert.equal(restyleDeck(full, plan.colors, plan.fonts).fontsDropped, true);
    assert.equal(shown.style['font-family'], 'Georgia, serif');
    assert.equal(shown.style.background, '#0b1020');
  });

  it('has no look for a deck that does not remember one, or for a system that is gone', () => {
    const deck = deckOf();
    assert.equal(planLook('', viewOf(deck), deck, [FILED]), null);
    assert.equal(planLook('gone/dark', viewOf(deck), deck, [FILED]), null);
  });
});

describe('the current slide in every look', () => {
  const load = (first: string): void =>
    useDeck.getState().load({
      title: 'Deck',
      readOnly: false,
      index: { text: JSON.stringify({ v: 5, title: 'Deck', order: ['a', 'b'] }), hash: 'i' },
      slides: { a: { text: `<section id="a" style="background:#ffffff;color:#111111"><h1>Title</h1>${first}</section>`, hash: 'a' }, b: { text: '<section id="b"><p>Body</p></section>', hash: 'b' } },
    });

  it('has the looks of the installed systems, and the original one once the deck wears another', () => {
    load('');
    const state = useDeck.getState();
    const own = slideInLooks('a', state, [FILED]);
    assert.deepEqual([...own.keys()], ['night/dark', 'night/light']);
    assert.equal(own.get('night/dark')!.of, state.slides.a!.slide);
    const deck = { pages: ['a', 'b'].map((id) => ({ id, slide: state.slides[id]!.slide })), held: [], faces: state.index.faces };
    const plan = planned('night/dark', deck);
    assert.deepEqual(own.get('night/dark')!.slide, slideInLook(state.slides.a!.slide, plan, deck));
    state.apply('Theme', { slides: restyleDeck(deck, plan.colors, plan.fonts).slides, index: withThemeMemory(state.index, plan.memory) });
    assert.deepEqual(slideInLooks('a', useDeck.getState(), [FILED]).get('')!.slide, state.slides.a!.slide);
  });

  it('is left out where the slide is very long, but not for a picture it carries', () => {
    load(`<p>${'word '.repeat(25_000)}</p>`);
    assert.equal(slideInLooks('a', useDeck.getState(), [FILED]).size, 0);
    assert.equal(slideInLooks('b', useDeck.getState(), [FILED]).size, 2);
    load(`<img src="data:image/png;base64,${'A'.repeat(120_000)}" alt="">`);
    assert.equal(slideInLooks('a', useDeck.getState(), [FILED]).size, 2);
    assert.equal(slideInLooks(null, useDeck.getState(), [FILED]).size, 0);
  });
});

describe('the typefaces a look is shown in', () => {
  const heading = (one: InstalledSystem): LookFamily => one.look.heading!;

  it('loads a font file under a name the deck does not use', () => {
    const shown = facesToShow([FILED, FILED], {});
    assert.deepEqual(shown.map((face) => face.src), ['project/ds/night/fonts/acme.woff2']);
    const stack = drawnWith(shown)(lookStack(heading(FILED)));
    assert.deepEqual(familyList(stack), ['Look Acme Sans', 'sans-serif']);
    const deck = deckOf();
    const page = slideInLook(PAGES[0]!.slide, planned('night/dark', deck), deck, drawnWith(shown));
    assert.equal(page.children[0]!.style['font-family'], stack);
    assert.equal(page.style['font-family'], 'Verdana, sans-serif');
  });

  it('asks for the deck\u2019s own faces, and for fonts without a file, by their name', () => {
    assert.deepEqual(facesToShow([FILED], { acme: { family: 'Acme Sans', src: '/_blob/acme' } }), []);
    for (const name of ['Playfair Display', 'Inter', 'Someone\u2019s Own']) {
      const plain = system('plain', `"${name}", serif`);
      const shown = facesToShow([plain], {});
      assert.deepEqual(shown, []);
      assert.deepEqual(familyList(drawnWith(shown)(lookStack(heading(plain)))), [name, 'serif']);
    }
  });

  it('takes away what it loaded', () => {
    const loaded = new Set<unknown>();
    const made: string[] = [];
    class Face {
      constructor(family: string, source: string) {
        made.push(`${family} ${source}`);
      }
    }
    const globals: { FontFace?: unknown } = globalThis;
    globals.FontFace = Face;
    try {
      const doc = { fonts: { add: (face: unknown) => loaded.add(face), delete: (face: unknown) => loaded.delete(face) } };
      const away = loadShown(facesToShow([FILED], {}), (src) => `/${src}`, doc);
      assert.deepEqual([made, loaded.size], [['Look Acme Sans url("/project/ds/night/fonts/acme.woff2")'], 1]);
      away();
      assert.equal(loaded.size, 0);
    } finally {
      delete globals.FontFace;
    }
  });
});
