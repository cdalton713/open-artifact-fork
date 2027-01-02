import assert from 'node:assert/strict';
import { it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { slideStylesheet } from '../src/render/css.ts';

it('keeps a slide in its own colors and letter widths, whatever the reader\u2019s display settings', () => {
  const root = /^\.[\w-]+\{([^}]*)\}/m.exec(slideStylesheet())?.[1]?.split(';') ?? [];
  assert.ok(root.includes('forced-color-adjust:none'));
  assert.ok(root.includes('text-rendering:geometricPrecision'));
});

it('starts the lines of a slide where its direction does', () => {
  assert.match(slideStylesheet(), /^\.[\w-]+\{[^}]*;text-align:start[;}]/m);
});

it('numbers a list the way it is written, in a file of its own as on the canvas', () => {
  const rules = slideStylesheet();
  for (const type of ['decimal-paren', 'decimal-parens', 'decimal-plain', 'circled-decimal', 'filled-circled-decimal']) {
    const { slide } = compileSlide(`<section class="slide"><ol style="list-style-type:${type}"><li>One</li></ol></section>`, { id: 'one', lints: false });
    assert.equal(slide.children[0]?.style['list-style-type'], type);
    assert.match(rules, new RegExp(`@counter-style ${type}\\{`));
  }
  assert.match(rules, /@counter-style decimal-parens\{[^}]*prefix:"\(";suffix:"\) "\}/);
});
