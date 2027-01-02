import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, patchSourceSlide, readSourceSlide, serializeSlide, type EmbedNode } from '../src/index.ts';

const embed = (attrs: string, html = '<p>page</p>') => `<x-embed${attrs} style="position:absolute;left:0;top:0;width:300px;height:200px">${html}</x-embed>`;
const read = (markup: string) => {
  const { slide, diagnostics } = compileSlide(`<section id="s">${markup}</section>`, { id: 's', lints: false });
  return { node: slide.children[0] as EmbedNode, messages: diagnostics.map(({ message }) => message), written: serializeSlide(slide) };
};

describe('the scene of an embed', () => {
  it('is a number that comes back as written', () => {
    for (const n of ['0', '2', '9999']) {
      const { node, messages, written } = read(embed(` data-scene="${n}"`));
      assert.equal(node.sceneNumber, Number(n));
      assert.equal(node.scene, undefined);
      assert.deepEqual(messages, []);
      assert.match(written, new RegExp(`<x-embed data-scene="${n}" `));
    }
  });

  it('is dropped with a warning when it is not one', () => {
    for (const bad of ['x', '', '-1', '10000', '1.5']) {
      const { node, messages, written } = read(embed(` data-scene="${bad}"`));
      assert.equal(node.sceneNumber, undefined, bad);
      assert.equal(messages.length, 1);
      assert.ok(messages[0]!.endsWith(`data-scene="${bad}" — write a whole number from 0 to 9999, e.g. data-scene="2"; dropped`));
      assert.doesNotMatch(written, /data-scene/);
    }
  });

  it('makes a page of what would run as a code frame', () => {
    const code = '<script>frame({ draw() {} })</script>';
    assert.equal(read(embed('', code)).node.scene, true);
    assert.equal(read(embed(' data-scene="1"', code)).node.scene, undefined);
  });

  it('stays in a source file when the slide around it changes', () => {
    const deck = createSourceDeck('');
    const html = `<section id="s">\n<p>a</p>\n${embed(' data-scene="2"')}\n</section>\n`;
    const { slide } = readSourceSlide(html, deck, { id: 's', lints: false });
    const [first, page] = slide.children;
    assert.equal((page as EmbedNode).sceneNumber, 2);
    const next = { ...slide, children: [{ ...first!, runs: [{ text: 'b' }] } as typeof first & object, page!] };
    assert.equal(patchSourceSlide(html, slide, next, deck, { id: 's' }), html.replace('<p>a</p>', '<p>b</p>'));
  });
});
