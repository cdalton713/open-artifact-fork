import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeCanvas } from '@openartifactsai/design-core';
import type { JsonObject } from '@openartifactsai/motion-core';
import type { DocumentMap } from '@openartifactsai/whiteboard-core';
import { designPages, docPages, motionPages, placeAt, sheetPages, whiteboardPages } from '../src/preview-pages.ts';

test('a design pages through its whole canvas, then every framed artboard by page and in reading order', () => {
  const board = (x: number, y: number, more = {}) => ({ x, y, w: 400, h: 800, ...more });
  const pages = designPages(normalizeCanvas({
    pages: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }],
    boards: {
      'late.dc.html': board(0, 0, { page: 'two', title: 'Late' }),
      'b.dc.html': board(900, 0, { page: 'one' }),
      'a.dc.html': board(0, 0, { page: 'one', title: 'Start' }),
      'wide <1>.dc.html': { x: 0, y: 2000, w: 2200, h: 1100, page: 'one' },
      'loose.dc.html': board(0, 4000, { page: 'one', frameless: true }),
    },
    order: ['late.dc.html', 'b.dc.html', 'a.dc.html', 'wide <1>.dc.html', 'loose.dc.html'],
  }));
  assert.deepEqual(pages.map(({ title, place }) => [title, place]), [
    [undefined, undefined],
    ['Start', '#artboard-a.dc.html'],
    ['b', '#artboard-b.dc.html'],
    ['wide <1>', '#artboard-wide%20%3C1%3E.dc.html'],
    ['Late', '#artboard-late.dc.html'],
  ]);
  // No larger than drawn, no wider than the card's picture; its name cannot end a script.
  assert.deepEqual([pages[1]!.shot!.width, pages[1]!.shot!.height], [400, 800]);
  assert.deepEqual([pages[3]!.shot!.width, pages[3]!.shot!.height], [1100, 550]);
  assert.match(pages[3]!.shot!.area!, /board: "wide \\u003c1>\.dc\.html"/);
  // One artboard is the canvas: nothing to turn through.
  assert.deepEqual(designPages(normalizeCanvas({ boards: { 'a.dc.html': board(0, 0) }, order: ['a.dc.html'] })), [{}]);
  assert.deepEqual(designPages(normalizeCanvas({})), [{}]);
});

test('a whiteboard pages through its pages, in their order, without the ones taken away', () => {
  const documents = new Map([['board/pages', { pages: { p2: { name: 'Details', at: 2 }, p1: { name: 'Overview', at: 1 }, p3: { name: 'Old', at: 3, gone: true } } }]]);
  assert.deepEqual(whiteboardPages(documents as unknown as DocumentMap).map(({ title, place, shot }) => [title, place, shot?.hash]), [
    ['Overview', '#page-p1', '#page-p1'], ['Details', '#page-p2', '#page-p2'],
  ]);
  assert.equal(whiteboardPages(new Map()).length, 1);
});

test('a spreadsheet pages through its visible tabs, a doc through its tabs', () => {
  assert.deepEqual(sheetPages([
    { name: 'Sales', linkFragment: '#sheet-s1' }, { name: 'Notes', linkFragment: '#sheet-s2', isHidden: true }, { name: 'Costs', linkFragment: '#sheet-s3' },
  ]).map(({ title, shot }) => [title, shot?.hash]), [['Sales', '#sheet-s1'], ['Costs', '#sheet-s3']]);
  assert.deepEqual(sheetPages(undefined), [{}]);
  const tabs: Record<string, string> = { t1: 'Plan', t2: 'Notes' };
  const store = { tabIds: () => Object.keys(tabs), tab: (id: string) => ({ name: tabs[id]! }) };
  assert.deepEqual(docPages(store as Parameters<typeof docPages>[0]).map(({ title, place }) => [title, place]), [['Plan', '#t1'], ['Notes', '#t2']]);
});

test('a film pages through its scenes as a person has cut them, each at its middle', () => {
  const film = (recut?: unknown): ReadonlyMap<string, JsonObject> => new Map<string, JsonObject>([
    ['film/script', { code: 'kit.scenes(scenes)' }],
    ['modules/scenes.json', { kind: 'json', text: JSON.stringify({ v: 1, stage: 'final', fps: 24, scenes: [
      { id: 'dawn', name: 'Dawn', dur: 4 }, { id: 'noon', name: 'Noon', dur: 6 }, { id: 'dusk', name: 'Dusk', dur: 2 },
    ] }) }],
    ...(recut ? [['modules/recut.json', { kind: 'json', text: JSON.stringify(recut) }] as const] : []),
  ]);
  const read = (documents: ReadonlyMap<string, JsonObject>) => motionPages(documents).map(({ title, place }) => [title, place]);
  assert.deepEqual(read(film()), [['Dawn', '#t2'], ['Noon', '#t7'], ['Dusk', '#t11']]);
  // Dawn is hidden, Noon trimmed to its second to fourth second and shown twice as long, Dusk renamed.
  assert.deepEqual(read(film({ v: 1, scenes: [
    { id: 'dawn', gone: { was: 4 } },
    { id: 'noon', trim: { was: 6, from: 2, to: 4 }, dur: { was: 2, v: 4 } },
    { id: 'dusk', name: { was: 'Dusk', v: 'Evening' } },
  ] })), [['Noon', '#t2'], ['Evening', '#t5']]);
  // A film that plays no scenes is one picture.
  assert.deepEqual(motionPages(new Map([['film/script', { code: 'render()' }]])), [{}]);
});

test('a page past the last is told apart from other mistakes', () => {
  assert.throws(() => placeAt([{}, {}], 3), { status: 400, code: 'no_page' });
  assert.deepEqual(placeAt([{ title: 'a' }], 1), { title: 'a' });
});
