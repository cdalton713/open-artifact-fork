import assert from 'node:assert/strict';
import { it } from 'node:test';
import { linkCardSize, normalizeElement, type LinkElement } from '@openartifactsai/whiteboard-core';
import { cardSource, linkFaceFor } from '../src/services/linked-artifacts.ts';

const origin = 'http://localhost:9000';
const host = { origin, artifactId: 'art_9876543210' };
const info = { title: 'Report', type: 'data' };
const link: LinkElement = {
  type: 'link', id: 'link1', x: 3, y: 4, href: 'open-artifacts://artifact/art_1234567890',
  preview: { editable: true, w: 570, h: 390 },
};

it('retains a saved kind until metadata arrives and keeps the local title', () => {
  const card = { ...link, kind: 'slides' as const, title: 'Draft' };
  assert.equal(linkFaceFor(card).kind, 'slides');
  for (const reply of [{}, { type: null }, { type: 'other' }]) {
    const view = linkFaceFor(card, reply);
    assert.equal('kind' in view, false);
    assert.equal(view.title, 'Draft');
  }
  assert.equal(linkFaceFor(card, { type: 'motion' }).kind, 'motion');
  assert.equal(linkFaceFor(card, { type: 'docs' }).kind, 'doc');
  assert.equal(linkFaceFor(card, { title: 'Revised' }).title, 'Revised');
  assert.equal(card.kind, 'slides');
  assert.equal(card.title, 'Draft');
});

it('requests a page height only on a local card the viewer may resize', () => {
  const page = { title: 'Chart', type: 'page' };
  const asked = (origin: string, mayEdit: boolean, fit: boolean) => {
    const view = cardSource(link, page, { origin }, mayEdit, false, fit)!;
    return new URL(view.url).searchParams.get('open_artifacts_card_fit');
  };
  assert.equal(asked(origin, true, true), '1');
  assert.equal(asked(origin, true, false), null);
  assert.equal(asked(origin, false, true), null);
  assert.equal(asked('https://example.org', true, true), null);
});

it('only displays a frame for a different known artifact on the same host', () => {
  assert.equal(cardSource(link, info, null, true, false), undefined);
  assert.equal(cardSource(link, undefined, host, true, false), undefined);
  assert.equal(cardSource(link, { ...info, type: 'design-system' }, host, true, false), undefined);
  assert.equal(cardSource(link, info, { ...host, artifactId: 'art_1234567890' }, true, false), undefined);
  assert.equal(cardSource({ ...link, href: 'https://example.com/test' }, info, host, true, false), undefined);
  const view = cardSource(link, info, host, false, false)!;
  const url = new URL(view.url);
  assert.equal(view.editing, false);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/a/art_1234567890');
  assert.equal(url.hash, '#view-inline');
  assert.equal(url.searchParams.get('open_artifacts_card'), 'read');
  const edit = cardSource(link, info, host, true, false)!;
  assert.equal(edit.editing, true);
  assert.equal(new URL(edit.url).searchParams.get('open_artifacts_card'), 'edit');
  const part = cardSource({ ...link, href: link.href + '#results' }, info, host, true, false)!;
  assert.equal(part.editing, false, 'one part of a dashboard only shows');
  assert.equal(new URL(part.url).hash, '#results');
  assert.equal(part.page, `${origin}/a/art_1234567890#results`);
  assert.equal(new URL(part.url).searchParams.get('open_artifacts_card'), 'read');
  const page = cardSource(link, { title: 'Poll', type: 'page' }, host, false, false)!;
  assert.equal(new URL(page.url).pathname, '/a/art_1234567890', 'a plain page shows in place too');
  assert.equal(new URL(page.url).searchParams.get('toolbar'), '0');
  assert.equal(page.editing, false);
  assert.equal(new URL(page.url).searchParams.get('open_artifacts_card'), 'edit', 'a page keeps what people enter in it');
});

it('shows another board in a card, one level deep', () => {
  const board = { title: 'Plans', type: 'whiteboard' };
  const read = cardSource({ ...link, preview: { editable: false, w: 570, h: 390 } }, board, host, true, false)!;
  assert.equal(new URL(read.url).searchParams.get('open_artifacts_card'), 'read');
  assert.equal(read.editing, false);
  assert.equal(cardSource(link, board, host, true, false)!.editing, true);
  assert.equal(cardSource({ ...link, href: link.href + '#page-notes' }, board, host, true, false)!.editing, true, 'one page of a board');
  const item = cardSource({ ...link, href: link.href + '#element=e12' }, board, host, true, false)!;
  assert.equal(item.editing, false, 'one item of a board only shows');
  assert.equal(new URL(item.url).hash, '#element=e12');
  assert.equal(cardSource(link, board, { ...host, artifactId: 'art_1234567890' }, true, false), undefined, 'never itself');
  assert.equal(cardSource(link, board, host, true, true), undefined, 'a board shown inside another artifact keeps its cards');
  assert.equal(cardSource(link, info, host, true, true), undefined);
});

it('preserves preview size on disk, defaults to viewing, and keeps ordinary addresses as cards', () => {
  const normalized = normalizeElement(link) as LinkElement;
  assert.deepEqual(linkCardSize(normalized), { w: 570, h: 390 });
  const blank = normalizeElement({ ...link, preview: {} }) as LinkElement;
  assert.deepEqual(blank.preview, { w: 560, h: 360, editable: false });
  const connected = normalizeElement({ ...link, preview: { ...link.preview, page: true } }) as LinkElement;
  assert.deepEqual(connected.preview, { w: 570, h: 390, editable: true, page: true }, 'a connected page stays connected through a save');
  const plain = normalizeElement({ ...link, href: 'https://example.org/' }) as LinkElement;
  assert.equal(plain.preview, undefined);
  assert.equal(linkCardSize(plain).h, 56);
});
