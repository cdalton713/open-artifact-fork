import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EditorState, TextSelection } from 'prosemirror-state';
import { splitKeepingStyles } from '../src/editor/commands.ts';
import { schema } from '../src/editor/schema.ts';
import { isBlankDoc } from '../src/history/compare-target.ts';
import { dragCropHandle, nudgeCropHandle, panCropRect, zoomCropRect } from '../src/images/geometry.ts';
import { matchTargets } from '../src/selbar/fragments.ts';

const { nodes, marks } = schema;

describe('8-handle crop geometry, zoom, and pan', () => {
  const base = { x: 0.1, y: 0.1, w: 0.6, h: 0.6 };

  it('adjusts edges and corners cleanly for all 8 handles', () => {
    const right = dragCropHandle(base, 'e', 0.8, 0.4, base);
    assert.ok(Math.abs(right.w - 0.7) < 1e-6);
    const left = dragCropHandle(base, 'w', 0.2, 0.4, base);
    assert.ok(Math.abs(left.x - 0.2) < 1e-6 && Math.abs(left.w - 0.5) < 1e-6);
    const nw = dragCropHandle(base, 'nw', 0.2, 0.2, base);
    assert.ok(Math.abs(nw.x - 0.2) < 1e-6 && Math.abs(nw.y - 0.2) < 1e-6);
    const se = dragCropHandle(base, 'se', 0.6, 0.6, base);
    assert.ok(Math.abs(se.w - 0.5) < 1e-6 && Math.abs(se.h - 0.5) < 1e-6);
  });

  it('supports keyboard nudging, panning within [0,1], and zooming around center', () => {
    const nudged = nudgeCropHandle(base, 's', 0, 0.05);
    assert.ok(Math.abs(nudged.h - 0.65) < 1e-6);
    const panned = panCropRect(base, 0.5, 0.5);
    assert.ok(Math.abs(panned.x - 0.4) < 1e-6 && Math.abs(panned.y - 0.4) < 1e-6);
    const zoomedIn = zoomCropRect(base, 1.25);
    assert.ok(zoomedIn.rect.w < base.w && zoomedIn.rect.h < base.h);
    const zoomedOut = zoomCropRect(base, 0.5);
    assert.ok(zoomedOut.rect.w > base.w && zoomedOut.rect.h > base.h);
  });
});

describe('Enter at end of insertion suggestion', () => {
  it('exits suggestion on the last paragraph of an insertion suggestion', () => {
    const doc = nodes.doc!.create(null, [
      nodes.paragraph!.create({ bid: 'p1', suggestId: 's1', suggestOp: 'ins' }, [
        schema.text('Added line', [marks.suggestIns!.create({ suggestId: 's1' })]),
      ]),
    ]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1 + 'Added line'.length) });
    let next = state;
    const ran = splitKeepingStyles(state, tr => {
      next = state.apply(tr);
    });
    assert.equal(ran, true);
    assert.equal(next.doc.childCount, 2);
    assert.equal(next.doc.child(0).attrs.suggestId, 's1');
    assert.equal(next.doc.child(1).attrs.suggestId, null);
  });

  it('stays inside the suggestion when another paragraph of the same suggestion follows', () => {
    const doc = nodes.doc!.create(null, [
      nodes.paragraph!.create({ bid: 'p1', suggestId: 's1', suggestOp: 'ins' }, [
        schema.text('First', [marks.suggestIns!.create({ suggestId: 's1' })]),
      ]),
      nodes.paragraph!.create({ bid: 'p2', suggestId: 's1', suggestOp: 'ins' }, [
        schema.text('Second', [marks.suggestIns!.create({ suggestId: 's1' })]),
      ]),
    ]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1 + 'First'.length) });
    let next = state;
    const ran = splitKeepingStyles(state, tr => {
      next = state.apply(tr);
    });
    assert.equal(ran, true);
    assert.equal(next.doc.childCount, 3);
    assert.equal(next.doc.child(1).attrs.suggestId, 's1');
  });
});

describe('blank doc detection and instant link matching', () => {
  it('identifies blank docs accurately', () => {
    assert.equal(isBlankDoc({ rev: 1, blocks: [] }), true);
    assert.equal(isBlankDoc({ rev: 1, blocks: [{ id: 'p1', type: 'paragraph', inline: [] }] }), true);
    assert.equal(isBlankDoc({ rev: 1, blocks: [{ id: 'p1', type: 'paragraph', inline: [{ ch: 'H', id: 'c1' }] }] }), false);
  });

  it('matches heading and tab link targets with or without # or /', () => {
    const headings = [{ bid: 'h1', level: 1, text: 'Roadmap', slug: 'roadmap', pos: 0 }];
    const tabs = [{ id: 't2', name: 'Budget' }];
    assert.equal(matchTargets('road', headings, tabs).headings.length, 1);
    assert.equal(matchTargets('#road', headings, tabs).headings.length, 1);
    assert.equal(matchTargets('/bud', headings, tabs).tabs.length, 1);
    assert.equal(matchTargets('https://example.com', headings, tabs).headings.length, 0);
  });
});
