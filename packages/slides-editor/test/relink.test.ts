import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileSlide, walkNodes, type Slide } from '@openartifactsai/slides-core';
import { linkToCopies } from '../src/lib/relink.ts';

function slide(id: string, html: string): Slide {
  return compileSlide(`<section id="${id}">${html}</section>`, { id, lints: false }).slide;
}

function links(from: Slide): string[] {
  const found: string[] = [];
  walkNodes(from, (node) => {
    if (node.link) found.push(node.link);
  });
  return found;
}

test('slides copied together jump to each other\u2019s copies', () => {
  const [a, b] = linkToCopies(
    [
      slide('sa', '<div data-href="#sb"><p>B</p></div><div><p data-href="#sb">B</p><p data-href="#sc">C</p></div>'),
      slide('sb', '<p data-href="#sa">Back</p><p data-href="next">On</p><p data-href="https://example.com/#sa">Out</p>'),
    ],
    new Map([['sa', 's-1'], ['sb', 's-2']]),
  );
  assert.deepEqual(links(a!), ['#s-2', '#s-2', '#sc']);
  assert.deepEqual(links(b!), ['#s-1', 'next', 'https://example.com/#sa']);
});

test('a slide copied alone still jumps to the others', () => {
  const [a] = linkToCopies([slide('sa', '<p data-href="#sb">B</p>')], new Map([['sa', 's-1']]));
  assert.deepEqual(links(a!), ['#sb']);
});
