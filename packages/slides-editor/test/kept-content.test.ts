import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Diagnostic, type SlideNode } from '@openartifactsai/slides-core';
import { isLeftBehind, keptIn, keptInSlide, withoutStrangeContent } from '../src/lib/kept-content.ts';

const read = (html: string): { nodes: SlideNode[]; diagnostics: Diagnostic[] } => {
  const { slide, diagnostics } = compileSlide(`<section id="a">${html}</section>`, { faces: new Set(), lints: false });
  return { nodes: slide.children, diagnostics };
};
const none: ReadonlySet<string> = new Set();
const FRAME = '&lt;iframe src=&quot;https://example.com/a&quot;&gt;&lt;/iframe&gt;';

describe('content a paste cannot show', () => {
  it('goes, and the rest of the object stays', () => {
    const [box] = read(`<div data-not-shown="${FRAME}"><p>Words</p></div>`).nodes;
    assert.equal(keptIn([box!]).length, 1);
    const here = withoutStrangeContent(box!, none);
    assert.notEqual(here, box);
    assert.deepEqual(keptIn([here]), []);
    assert.ok(here.kind === 'box' && here.children[0]?.kind === 'text');
  });
  it('goes from the pictures inside a group', () => {
    const [box] = read('<div><p>Words</p><img data-unloaded="https://example.com/a.png" alt="A"></div>').nodes;
    assert.deepEqual(keptIn([box!]), ['https://example.com/a.png']);
    const here = withoutStrangeContent(box!, none);
    assert.deepEqual(keptIn([here]), []);
    assert.equal(here.kind === 'box' && here.children[1]?.kind === 'image' && here.children[1].alt, 'A');
  });
  it('stays in what was copied here', () => {
    const [box] = read(`<div data-not-shown="${FRAME}"><p>Words</p></div>`).nodes;
    assert.equal(withoutStrangeContent(box!, new Set(keptIn([box!]))), box);
  });
  it('leaves an object that shows all it holds alone', () => {
    const [box] = read('<div><p>Words</p><img alt="A"></div>').nodes;
    assert.equal(withoutStrangeContent(box!, none), box);
  });
  it('is listed for the slide too', () => {
    const { slide } = compileSlide(`<section id="a" data-not-shown="${FRAME}"><p>Words</p></section>`, { faces: new Set(), lints: false });
    assert.equal(keptInSlide(slide).length, 1);
  });
});

describe('what reading a paste says was left behind', () => {
  const left = (html: string): boolean => {
    const { nodes, diagnostics } = read(html);
    return diagnostics.some(isLeftBehind) || nodes.some((node) => withoutStrangeContent(node, none) !== node);
  };
  it('names frames, scripts and unknown elements', () => {
    assert.equal(left('<p>Hi</p><iframe src="https://example.com/a"></iframe>'), true);
    assert.equal(left('<div><p>Hi</p><script>1</script></div>'), true);
    assert.equal(left('<svg><script>1</script><rect width="10" height="10"/></svg>'), true);
    assert.equal(left('<form></form>'), true);
    const { nodes, diagnostics } = read('<p>Hi</p><iframe src="https://example.com/a"></iframe>');
    assert.deepEqual(keptIn(nodes.map((node) => withoutStrangeContent(node, none))), []);
    assert.equal(diagnostics.some(isLeftBehind), false, 'a copy that keeps it is not told so');
  });
  it('says nothing of a tidy copy', () => {
    assert.equal(left('<p>Hi <b>there</b></p><img alt="A">'), false);
  });
});
