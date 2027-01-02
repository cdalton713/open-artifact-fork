import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, makeLayout, patchNodeStyle, pinNode, serializeSlide, updateNodeAt, type BoxNode, type Run, type Slide, type StylePatch } from '@openartifactsai/slides-core';
import { cardFace, followBackground, liveFace, reshapeCard, rowColors, shortAddress, toneOn, type CardShape, type CardTone } from '../src/lib/card-face.ts';

const href = 'open-artifacts://artifact/art_a1234567890';
const card = (shape: CardShape = 'row', tone: CardTone = 'light'): BoxNode =>
  pinNode(cardFace(href, shape, tone), { x: 40, y: 60, w: 640, h: 112 }) as BoxNode;
const on = (background: string, ...children: BoxNode[]): Slide => {
  const slide = makeLayout('blank', 'a');
  return { ...slide, style: { ...slide.style, background }, children };
};
const words = (node: BoxNode): string[] => JSON.stringify(node).match(/"text":"[^"]*"/g)!.map((part) => part.slice(8, -1));

describe('the content of an artifact card', () => {
  it('is saved and read back as it was made', () => {
    for (const shape of ['row', 'frame', 'slide'] as const) {
      for (const tone of ['light', 'dark'] as const) {
        const slide = on(tone === 'dark' ? '#101010' : '#ffffff', card(shape, tone));
        const read = compileSlide(serializeSlide(slide), { id: 'a' });
        assert.deepEqual(read.slide.children, slide.children, `${shape} ${tone}`);
        assert.deepEqual(read.diagnostics, []);
      }
    }
  });

  it('says what it is and where it leads, never the title of the artifact', () => {
    assert.deepEqual(words(card()), ['Artifact', 'art_a1234567890', '\u2197\ufe0e']);
    assert.deepEqual(words(card('slide')), ['Artifact', 'art_a1234567890']);
  });

  it('shortens a long address in the middle', () => {
    const long = shortAddress(`${href}#slide-~the-year-in-review`);
    assert.equal(long.length, 36);
    assert.equal(long, 'art_a1234567890#slide-~the-\u2026n-review');
    assert.equal(shortAddress(href), 'art_a1234567890');
  });

  it('reads on the slide it is put on', () => {
    for (const [background, tone] of [
      [undefined, 'light'], ['#ffffff', 'light'], ['#141413', 'dark'], ['rgb(20, 20, 60)', 'dark'], ['transparent', 'light'],
      ['linear-gradient(90deg, #101010 0%, #ffffff 100%)', 'dark'], ['url(/_blob/x)', 'light'], ['navy', 'dark'],
    ] as const) assert.equal(toneOn(background), tone, String(background));
  });

  it('keeps its words and colours as it turns into a cover and back', () => {
    const own = updateNodeAt(on('#ffffff', card()), [0, 1, 0], (node) => ({ ...node, style: { ...node.style, color: '#aa0000' }, runs: [{ text: 'Budget' }] }) as typeof node);
    const row = own.children[0] as BoxNode;
    const cover = reshapeCard(row, 'slide');
    assert.deepEqual(words(cover), ['Budget', 'art_a1234567890']);
    assert.deepEqual([cover.style.background, cover.style.border], [undefined, undefined]);
    assert.deepEqual(reshapeCard(cover, 'row'), row);
    assert.deepEqual(reshapeCard(reshapeCard(card('row', 'dark'), 'slide'), 'row'), card('row', 'dark'));
  });

  it('leaves a card someone rearranged alone', () => {
    const own: BoxNode = { ...card(), children: card().children.slice(1) };
    assert.equal(reshapeCard(own, 'frame'), own);
    assert.deepEqual(rowColors(own), {});
  });

  it('changes tone with the slide unless it is locked or recoloured', () => {
    const before = on('#ffffff', card(), { ...card(), locked: true }, card('slide'));
    const recoloured = updateNodeAt(before, [2, 0], (node) => patchNodeStyle({ ...before, children: [node] }, [0], { background: '#ff0000' }).children[0]!);
    const after = { ...recoloured, style: { ...recoloured.style, background: '#101010' } };
    const followed = followBackground(recoloured, after);
    assert.deepEqual(followed.children[0], card('row', 'dark'));
    assert.equal(followed.children[1], after.children[1]);
    assert.equal(followed.children[2], after.children[2]);
    assert.deepEqual(followBackground(followed, { ...followed, style: before.style }).children[0], card());
    assert.equal(followBackground(before, before), before);
    const cover = on('#ffffff', card('slide'));
    assert.deepEqual(followBackground(cover, { ...cover, style: { ...cover.style, background: '#101010' } }).children[0], card('slide', 'dark'));
  });

  describe('naming its artifact', () => {
    const made = compileSlide(serializeSlide(on('#ffffff', card())), { id: 'a' }).slide.children[0] as BoxNode;
    const withLine = (line: 0 | 1, runs: Run[], style: StylePatch = {}): BoxNode =>
      updateNodeAt(on('#ffffff', made), [0, 1, line], (node) => (node.kind === 'text' ? { ...node, runs, style: { ...node.style, ...style } } : node)).children[0] as BoxNode;
    const shown = (node: BoxNode): [string[], boolean] => {
      const face = liveFace(node, 'Overview', 'Slides');
      return [words(face.node).slice(0, -1), face.untouched];
    };

    it('replaces both lines while they are as the card was made', () => {
      assert.deepEqual(shown(made), [['Overview', 'Slides'], true]);
      assert.deepEqual(shown(withLine(0, [{ text: 'Arti' }, { text: 'fact' }])), [['Overview', 'Slides'], true]);
    });

    it('keeps the look of a line that is all in one', () => {
      const bold = liveFace(withLine(0, [{ text: 'Artifact', marks: { i: true } }], { 'font-size': '40px' }), 'Overview', 'Slides');
      const title = (bold.node.children[1] as BoxNode).children[0]!;
      assert.deepEqual(title.kind === 'text' ? [title.runs, title.style['font-size']] : [], [[{ text: 'Overview', marks: { i: true } }], '40px']);
      assert.equal(bold.untouched, false);
    });

    it('leaves each line someone wrote or gave more than one look', () => {
      assert.deepEqual(shown(withLine(0, [{ text: 'Budget' }])), [['Budget', 'Slides'], false]);
      assert.deepEqual(shown(withLine(1, [{ text: 'Read this first' }])), [['Overview', 'Read this first'], false]);
      assert.deepEqual(shown(withLine(0, [{ text: 'Arti', marks: { regular: true } }, { text: 'fact', marks: { b: true } }])), [['Arti', 'fact', 'Slides'], false]);
      assert.deepEqual(shown(withLine(1, [{ text: 'art_a1234567890', marks: { href: 'https://example.com' } }])), [['Overview', 'art_a1234567890'], false]);
    });

    it('leaves a card someone rearranged', () => {
      const own: BoxNode = { ...made, children: made.children.slice(1) };
      assert.deepEqual(liveFace(own, 'Overview', 'Slides'), { node: own, untouched: false });
    });
  });
});
