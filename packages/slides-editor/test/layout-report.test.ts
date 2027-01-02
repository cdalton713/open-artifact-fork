import assert from 'node:assert/strict';
import { it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { withUnshown, type LayoutFinding } from '../src/render/inspection.ts';

it('says first that a part of the slide was not drawn, and keeps what was measured', () => {
  const found: LayoutFinding[] = [{ code: 'edge', distance: 4, site: { path: [0] } }];
  const slide = (attributes: string) => compileSlide(`<section id="a"><p ${attributes}>x</p></section>`, { id: 'a', lints: false }).slide;
  assert.equal(withUnshown(slide(''), found), found);
  assert.deepEqual(withUnshown(slide('data-not-shown="&lt;canvas&gt;&lt;/canvas&gt;"'), found), [{ code: 'unshown', distance: 0, site: { path: [] } }, ...found]);
});
