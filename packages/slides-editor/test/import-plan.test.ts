import assert from 'node:assert/strict';
import { it } from 'node:test';
import { LIMITS, compileSlide, layoutPath, newDeckIndex, parseDeckIndex, serializeDeckIndex, slidePath } from '@openartifactsai/slides-core';
import { fileMark, importBatches, importedTitle, planImport } from '../src/import/import-plan.ts';
import { pageNames, type ImportedDeck } from '../src/import/import-model.ts';
import { buildPhases, buildSteps } from '../src/services/present.ts';

const page = compileSlide('<section id="sample"><p>One</p></section>').slide;
const input: ImportedDeck = {
  title: 'Budget', size: '4:3', slides: [page, page, page], layouts: [{ name: 'Plain', slide: page }], assets: [], notes: [],
};

it('resumes by file contents and id, retaining reorders and edits, even with a missing middle slide', async () => {
  const mark = await fileMark(new TextEncoder().encode('budget').buffer);
  const first = planImport(newDeckIndex(), input, mark, new Set(), false);
  const [a, b, c] = first.index.order;
  const template = layoutPath(first.index.layouts![0]!.id);
  assert.deepEqual(first.pages.map(p => p.path), [slidePath(a), slidePath(b), template, slidePath(c)]);
  const updated = { ...first.index, title: 'Budget edits', importing: { mark, last: c }, order: [c, b, a] };
  const saved = parseDeckIndex(serializeDeckIndex(updated)).index;
  assert.deepEqual(saved.importing, { mark, last: c });
  const resumed = planImport(saved, input, mark, new Set([slidePath(a), slidePath(c), template]), true);
  assert.deepEqual(resumed.pages.map(p => p.path), [slidePath(b)]);
  assert.deepEqual(resumed.index, updated);
  assert.throws(() => planImport(saved, input, 'wrong', new Set(), true), /other-file/);
  assert.throws(() => planImport(saved, input, mark, new Set(), false), /empty/);
  assert.throws(() => planImport(newDeckIndex(), input, mark, new Set([slidePath('slide-2')]), false), /exists/);
});

it('names slides by their place in the file', () => {
  const mark = 'a'.repeat(64);
  const plan = planImport(newDeckIndex(), input, mark, new Set(), false);
  assert.deepEqual(plan.index.order, ['slide-1', 'slide-2', 'slide-3']);
  assert.deepEqual(plan.pages.map(({ slide }) => slide.id), ['slide-1', 'slide-2', plan.index.layouts![0]!.id, 'slide-3']);
});

it('finishes a deck begun under ids that hold the mark under the same ids', () => {
  const mark = 'b'.repeat(64);
  const order = [1, 2, 3].map((n) => `s-${'b'.repeat(16)}-${n}`);
  assert.equal(pageNames(mark, order)(2), order[1]);
  assert.equal(pageNames('c'.repeat(64), order)(2), 'slide-2');
  const deck = { ...newDeckIndex(), order, importing: { mark, last: order[2]! } };
  const plan = planImport(deck, { ...input, layouts: [] }, mark, new Set([slidePath(order[0]!)]), true);
  assert.deepEqual(plan.pages.map((p) => p.path), [slidePath(order[1]!), slidePath(order[2]!)]);
});

it('imports again into a deck whose half-imported slides were all deleted, over the layouts already there', () => {
  const mark = 'e'.repeat(64);
  const begun = planImport(newDeckIndex(), input, mark, new Set(), false).index;
  const deck = { ...begun, order: [], importing: { mark, last: 'slide-3' } };
  const plan = planImport(deck, input, mark, new Set([layoutPath(begun.layouts![0]!.id)]), false);
  assert.deepEqual(plan.pages.map((p) => p.path), ['slide-1', 'slide-2', 'slide-3'].map(slidePath));
  assert.equal(plan.index.layouts!.length, 1);
});

it('takes the title of the file only for a deck nobody has named', () => {
  assert.equal(importedTitle('Untitled', 'Budget'), 'Budget');
  assert.equal(importedTitle('untitled presentation 2', 'Budget'), 'Budget');
  assert.equal(importedTitle('', 'Budget'), 'Budget');
  assert.equal(importedTitle('Untitledness', 'Budget'), 'Untitledness');
  assert.equal(importedTitle('Plan', 'Budget'), 'Plan');
  assert.equal(importedTitle('Untitled', '\u200b  Budget \n 2027\u200b '), 'Budget 2027');
  assert.equal(importedTitle('Untitled', ' \u200b '), 'Untitled');
  assert.equal(importedTitle('Untitled', 'Long '.repeat(40)), 'Long '.repeat(40).trim());
});

it('keeps existing templates on an empty deck and stops adding layouts at the deck limit', () => {
  const mark = 'd'.repeat(64);
  const custom = { id: 'mine', name: 'My layout' };
  const deck = { ...newDeckIndex(), layouts: [custom] };
  const parsed = { ...input, layouts: Array.from({ length: LIMITS.layouts }, () => input.layouts![0]!) };
  const plan = planImport(deck, parsed, mark, new Set([layoutPath('mine')]), false);
  assert.deepEqual(plan.index.layouts![0], custom);
  assert.equal(plan.index.layouts!.length, LIMITS.layouts);
  assert.equal(plan.pages.filter(p => p.layout).length, LIMITS.layouts - 1);
  assert.equal(plan.layoutsOmitted, true);
  assert.deepEqual(deck.layouts, [custom]);
});

it('limits each import write by page count and UTF-8 size, and never divides one slide', () => {
  const files = [...Array.from({ length: 9 }, () => ({ bytes: 512 })), { bytes: 2 ** 21 }, { bytes: 1 }];
  const groups = importBatches(files);
  assert.deepEqual(groups.map(group => group.length), [8, 1, 1, 1]);
  assert.deepEqual(groups.flat(), files);
});

it('waits for a click when a second object appears with the first, then exits just the first', () => {
  const slide = compileSlide(`<section id="s">
    <p data-timing="step:1;effect:fade;duration:600ms;delay:150ms;leaves:2" style="position:absolute;left:0;top:0;width:600px">A</p>
    <p data-timing="step:1;effect:fade;duration:700ms;with:true" style="position:absolute;left:0;top:200px;width:600px">B</p>
  </section>`).slide;
  const steps = buildSteps(slide);
  assert.equal(steps.length, 2);
  assert.equal(steps[0]!.auto, false);
  assert.deepEqual(steps[0]!.enter, [0, 1]);
  assert.deepEqual([...buildPhases(slide, steps, 2, false).values()], ['gone', 'shown']);
});
