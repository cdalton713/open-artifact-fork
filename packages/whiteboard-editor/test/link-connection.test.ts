import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LinkElement } from '@openartifactsai/whiteboard-core';
import { connectAskScale, connectionOverlay, canEditInCard, offersConnection, withConnection } from '../src/lib/link-connection.ts';

const link = (preview?: LinkElement['preview']): LinkElement => ({ type: 'link', id: 'l1', x: 0, y: 0, href: 'open-artifacts://artifact/art_abcdef1234', ...(preview ? { preview } : {}) });
const shown = { w: 560, h: 360, editable: false };

describe('connecting a shown page to the board', () => {
  it('offers the switch for a shown plain page, or once a page asked, was turned down or is connected', () => {
    const none = { asked: false, declined: false, isolated: false };
    assert.equal(offersConnection(link(), 'page', { ...none, asked: true }), false, 'a card shows no page to connect');
    assert.equal(offersConnection(link(shown), 'page', none), true);
    assert.equal(offersConnection(link(shown), 'slides', none), false);
    assert.equal(offersConnection(link(shown), 'slides', { ...none, asked: true }), true);
    assert.equal(offersConnection(link(shown), 'slides', { ...none, declined: true }), true);
    assert.equal(offersConnection(link({ ...shown, page: true }), 'docs', none), true);
    assert.equal(offersConnection(link({ ...shown, page: true }), 'page', { asked: true, declined: true, isolated: true }), false, 'no switch while people from outside can open the board');
    assert.equal(offersConnection(link({ ...shown, page: true }), 'page', { asked: true, declined: true, isolated: undefined }), false, 'nor while that is not known');
  });

  it('asks only someone who can edit, after the page asked, until they answer; says when it is connected', () => {
    const base = { connected: false, asked: true, canEdit: true, locked: false, declined: false, isolated: false };
    assert.equal(connectionOverlay(base), 'ask');
    assert.equal(connectionOverlay({ ...base, asked: false }), undefined, 'a page that never asks is never asked about');
    assert.equal(connectionOverlay({ ...base, canEdit: false }), undefined);
    assert.equal(connectionOverlay({ ...base, locked: true }), undefined);
    assert.equal(connectionOverlay({ ...base, declined: true }), undefined, 'Not now holds');
    assert.equal(connectionOverlay({ ...base, connected: true, canEdit: false }), 'connected', 'viewers see it is connected');
    assert.equal(connectionOverlay({ ...base, connected: true, isolated: true }), 'apart');
    assert.equal(connectionOverlay({ ...base, isolated: true }), undefined, 'no question a yes could not follow');
    assert.equal(connectionOverlay({ ...base, isolated: undefined }), undefined);
    assert.equal(connectionOverlay({ ...base, connected: true, isolated: undefined }), undefined, 'nothing is said before it is known');
  });

  it('scales the question to the card, never past twice its size', () => {
    assert.equal(connectAskScale(304, 134 + 46), 1);
    assert.equal(connectAskScale(304 * 4, 2000), 2);
    assert.ok(connectAskScale(152, 400) === 0.5);
  });

  it('connects and disconnects without touching the rest of the preview', () => {
    assert.deepEqual(withConnection({ ...shown, editable: true }, true), { w: 560, h: 360, editable: true, page: true });
    assert.deepEqual(withConnection({ ...shown, page: true }, false), shown);
  });
});

it('lets an artifact be edited in its card where the card shows the whole of it, a page or a slide', () => {
  assert.equal(canEditInCard('design', undefined), true);
  assert.equal(canEditInCard('design', '#page-a1'), true);
  assert.equal(canEditInCard('design', '#artboard-x'), false);
  assert.equal(canEditInCard('slides', '#slide-~0123456789ab'), true);
  assert.equal(canEditInCard('data', undefined), true);
  assert.equal(canEditInCard('data', '#revenue'), false);
  assert.equal(canEditInCard('docs', '#plan'), true, 'a document is edited anywhere');
  assert.equal(canEditInCard('sheets', '#page=2'), true);
  assert.equal(canEditInCard('motion', undefined), false);
  assert.equal(canEditInCard('page', undefined), false);
  assert.equal(canEditInCard(undefined, undefined), false, 'not known yet');
});
