/** What the slide view writes for lines, items and cells. The test runner does not load .tsx files, so esbuild compiles them as they are loaded. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileSlide, type LineLook, type Slide } from '@openartifactsai/slides-core';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BuildPhase, BuildPhases } from '../src/render/SlideView.tsx';

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022', sourcefile: path });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
// The view keeps its stylesheet in the page; this one has it already.
Object.defineProperty(globalThis, 'document', { value: { getElementById: () => ({ textContent: '' }) }, configurable: true });
const { SlideView } = await import('../src/render/SlideView.tsx');

const AT = 'position:absolute;left:10px;top:10px;width:300px';
const read = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide;
const draw = (slide: Slide, builds?: BuildPhases): string => renderToStaticMarkup(createElement(SlideView, { slide, options: { mode: 'present', resolveSrc: (src) => src, builds } }));
/** The opening tags that hold a part of an object, by the number of the part. */
const pieces = (html: string): Array<[string, number, string | undefined]> =>
  [...html.matchAll(/<(\w+)((?: [\w-]+="[^"]*")*) ?data-open-artifacts-piece="(\d+)"([^>]*)>/g)]
    .map(([, tag, before, piece, after]) => [tag!, Number(piece), /class="([^"]*)"/.exec(`${before}${after}`)?.[1]]);

describe('an object that comes in part by part', () => {
  const second: BuildPhases = new Map([[0, { whole: 'shown', parts: new Map<number, BuildPhase>([[0, 'shown'], [1, 'entering'], [2, 'before']]), effect: 'fade' }]]);
  const slideOf = (body: string, lineLooks?: Array<LineLook | null>): Slide => {
    const slide = read(body);
    const node = { ...slide.children[0]!, buildIn: { effect: 'fade', by: 'lines' } } as Slide['children'][number];
    return { ...slide, children: [lineLooks && node.kind === 'text' ? { ...node, lineLooks } : node] };
  };
  const [shown, entering, before] = pieces(draw(slideOf(`<p style="${AT}">a<br>b<br>c</p>`), second)).map(([, , name]) => name);

  it('marks every line of a paragraph, also one with looks of its own', () => {
    assert.match(entering!, /open-artifacts-build-in open-artifacts-fx-fade/);
    assert.notEqual(before, shown);
    const html = draw(slideOf(`<p style="${AT}">a<br><br>c</p>`, [{ type: 'decimal' }, null, { type: 'decimal' }]), second);
    assert.deepEqual(pieces(html), [['span', 0, shown], ['span', 1, entering], ['span', 2, before]]);
    assert.match(html, /<span[^>]*piece="1"[^>]*><br\/><\/span>/);
  });

  it('marks the items of a list at every level', () => {
    const html = draw(slideOf(`<ul style="${AT}"><li>a<ol><li>b</li></ol></li><li>c</li></ul>`), second);
    assert.deepEqual(pieces(html), [['li', 0, shown], ['li', 1, entering], ['li', 2, before]]);
  });

  it('marks the paragraphs and the items of a text box', () => {
    const html = draw(slideOf(`<div data-text="40" style="${AT}"><p>a</p><ul><li>b</li><li>c</li></ul></div>`), second);
    assert.deepEqual(pieces(html), [['p', 0, shown], ['li', 1, entering], ['li', 2, before]]);
  });

  it('leaves the parts alone in one that comes in whole', () => {
    assert.deepEqual(pieces(draw(read(`<ul style="${AT}"><li>a</li></ul>`), new Map([[0, 'entering']]))), []);
  });
});

describe('words in columns', () => {
  it('flow in a paragraph, a list and a text box alike', () => {
    for (const box of [`<p data-columns="2 48" style="${AT}">a</p>`, `<ul data-columns="2 48" style="${AT}"><li>a</li></ul>`, `<div data-text data-columns="2 48" style="${AT}"><p>a</p></div>`]) {
      assert.match(draw(read(box)), /column-count:2;column-gap:48px;orphans:1;widows:1/);
    }
  });
});

describe('the marker of a line', () => {
  it('is the first thing in the line, out of the reading order', () => {
    const slide = read(`<p style="${AT}" data-lines="type:decimal | type:decimal; start:7">a<br>b</p>`);
    const lines = [...draw(slide).matchAll(/data-open-artifacts-line="\d"[^>]*><span aria-hidden="true"[^>]*>([^<]*)<\/span>(\w)/g)].map((match) => [match[1]!.trim(), match[2]]);
    assert.deepEqual(lines, [['1.', 'a'], ['7.', 'b']]);
  });

  it('is the browser\u2019s in a cell, with the number the line has', () => {
    const html = draw(read('<table><tr><td data-lines="type:decimal | | type:decimal">a<br><br>b</td></tr></table>'));
    assert.deepEqual([...html.matchAll(/<li([^>]*)>/g)].map(([, attributes]) => [/value="(\d+)"/.exec(attributes!)?.[1], attributes!.includes('role="none"')]), [['1', false], [undefined, true], ['2', false]]);
  });
});

describe('a picture beside the words of a cell', () => {
  const html = draw(read('<table><tr><td style="color:#ff0000"><x-icon name="Star" aria-label="Best"></x-icon>One</td></tr></table>'));

  it('goes on its own line only where the columns of the table say so', () => {
    assert.match(html, /flex-flow:row var\(--beside-wrap, ?nowrap\)/);
  });

  it('is an icon in the ink of the words, under its own name', () => {
    const icon = /<div role="img" aria-label="Best" style="([^"]*)"><svg([^>]*)>/.exec(html);
    assert.ok(icon);
    assert.doesNotMatch(icon[1]!, /color/);
    assert.match(icon[2]!, /stroke="currentColor"/);
  });
});
