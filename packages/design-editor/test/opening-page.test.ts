import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openingPage, resumesPrototype } from '../src/lib/opening-page.ts';

it('only resumes a matching running prototype from a valid saved view', () => {
  const file = 'Orange.dc.html';
  const saved = (plays: unknown) => JSON.stringify({ v: 1, file, plays });
  assert.ok(resumesPrototype(saved(true), file));
  assert.equal(resumesPrototype(saved(true), 'Purple.dc.html'), false);
  for (const record of [null, '', 'invalid', saved(false), saved(1), saved(undefined), saved('true')]) {
    assert.equal(resumesPrototype(record, file), false);
  }
});

const pages = [{ id: 'first', name: 'First' }, { id: 'review', name: 'Review' }, { id: 'print', name: 'Print' }];

describe('the page a canvas opens on', () => {
  it('is the linked page, else the one last viewed here, else the launch page, else the first', () => {
    const canvas = { pages, launch: { view: 'canvas' as const, page: 'review' } };
    assert.equal(openingPage(canvas, 'first', 'print'), 'first');
    assert.equal(openingPage(canvas, null, 'print'), 'print');
    assert.equal(openingPage(canvas, null, null), 'review');
    assert.equal(openingPage({ pages }, null, null), 'first');
  });

  it('passes over a remembered page that is gone', () => {
    assert.equal(openingPage({ pages, launch: { view: 'canvas', page: 'review' } }, null, 'deleted'), 'review');
    assert.equal(openingPage({ pages: [] }, null, 'deleted'), null);
  });

  it('leaves a canvas set to open on one artboard alone', () => {
    assert.equal(openingPage({ pages, launch: { view: 'focused', file: 'Main.dc.html' } }, null, 'print'), 'first');
  });
});
