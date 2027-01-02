import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { FileListing } from '@openartifactsai/runtime';
import type { TextNode } from '@openartifactsai/slides-core';
import { openingPreview, useOpening } from '../src/services/opening.ts';

const DECK = 'project/deck.json';
const SHEET = 'project/deck.css';
const ONE = 'project/slides/one.html';
const index = (extra: object = {}): string => JSON.stringify({ v: 5, title: 'Deck', order: ['one'], ...extra });
const CLASSED = '<section id="one"><h1 class="big">Title</h1></section>';
const CSS = '.big { color: #0000ff }';
const listing = (...paths: string[]): FileListing => Object.fromEntries(paths.map((path) => [path, { size: 1, sha256: 'x' }])) as FileListing;
const painted = (): unknown => (useOpening.getState().preview?.children[0] as TextNode | undefined)?.style.color;

/* A card in a page: it opens on the first slide, whatever was on screen last time. */
const globals = globalThis as { window?: unknown; location?: unknown };
before(() => {
  globals.window = { parent: {}, top: {} };
  globals.location = { hash: '', search: '' };
});
after(() => {
  delete globals.window;
  delete globals.location;
});
beforeEach(() => useOpening.setState({ preview: null }));

it('waits for the sheet a slide is written for, in a deck that does not name one', () => {
  const opening = openingPreview();
  opening.listing(listing(DECK, SHEET, ONE));
  opening.file(DECK, index());
  opening.file(ONE, CLASSED);
  assert.equal(useOpening.getState().preview, null);
  opening.file(SHEET, CSS);
  assert.equal(painted(), '#0000ff');
});

it('paints a slide with inline styles as it reads in the deck', () => {
  const opening = openingPreview();
  opening.listing(listing(DECK, SHEET, ONE));
  opening.file(DECK, index());
  opening.file(SHEET, 'h1 { color: #0000ff }');
  opening.file(ONE, '<section id="one"><h1 style="color:#ff0000">Title</h1></section>');
  assert.equal(painted(), '#ff0000');
});

it('paints nothing early of a deck in a format this editor does not know', () => {
  const opening = openingPreview();
  opening.listing(listing(DECK, SHEET, ONE));
  opening.file(DECK, index({ format: { v: 2, shared: [] } }));
  opening.file(SHEET, CSS);
  opening.file(ONE, CLASSED);
  assert.equal(useOpening.getState().preview, null);
});

describe('a sheet that takes a color from an installed design system', () => {
  const DESIGNED = index({ designSystems: [{ namespace: 'brand', title: 'Brand', copiedAt: '2026-01-01' }] });
  const TOKENS = JSON.stringify({ v: 1, color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'accent', value: '#0000ff' }] } });
  const open = (read: (path: string) => Promise<string>) => {
    const opening = openingPreview(read);
    opening.listing(listing(DECK, SHEET, ONE));
    opening.file(DECK, DESIGNED);
    opening.file(SHEET, '.big { color: var(--accent) }');
    opening.file(ONE, CLASSED);
    return opening;
  };

  it('is painted with that color, never without it', async () => {
    const asked: string[] = [];
    open((path) => {
      asked.push(path);
      return Promise.resolve(TOKENS);
    });
    assert.equal(useOpening.getState().preview, null);
    await setImmediate();
    assert.deepEqual(asked, ['project/ds/brand/tokens.json']);
    assert.equal(painted(), '#0000ff');
  });

  it('paints nothing once the deck itself has loaded', async () => {
    let answer!: (text: string) => void;
    const opening = open(() => new Promise((resolve) => (answer = resolve)));
    opening.close();
    answer(TOKENS);
    await setImmediate();
    assert.equal(useOpening.getState().preview, null);
  });
});
