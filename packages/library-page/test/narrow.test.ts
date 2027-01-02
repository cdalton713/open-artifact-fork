/**
 * The page in a narrow place (narrow.ts): when it is narrow, which artifacts its home lists under Recent, and which
 * types it offers as New chips.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHIP_COUNT, isNarrow, NARROW_PAGE, newChips, recentArtifacts, RECENT_COUNT, sentences } from '../src/narrow.ts';
import { NARROW_CSS, PAGE_CSS } from '../src/styles.ts';

const at = (id: string, updatedAt: string, openedAt = '2026-01-01T00:00:00.000Z', createdAt = '2026-01-01T00:00:00.000Z') => ({ id, updatedAt, openedAt, createdAt });
const tile = (id: string, scope?: 'builtin' | 'installed' | 'user') => ({ id, ...(scope ? { scope } : {}) });

describe('the narrow page', () => {
  it('is narrow below 600 pixels of its own width, and not before it is laid out', () => {
    assert.equal(NARROW_PAGE, 600);
    assert.equal(isNarrow(599), true);
    assert.equal(isNarrow(420), true);
    assert.equal(isNarrow(360), true);
    assert.equal(isNarrow(600), false);
    assert.equal(isNarrow(1280), false);
    // A page with no width yet (hidden, or not laid out) keeps the wide layout.
    assert.equal(isNarrow(0), false);
  });

  it('lists the artifacts changed last under Recent, the newest first, at most five', () => {
    const list = [
      at('old', '2026-12-01T10:00:00.000Z'),
      at('newest', '2026-12-19T10:00:00.000Z'),
      at('mid', '2026-12-10T10:00:00.000Z'),
      at('a', '2026-12-05T10:00:00.000Z'),
      at('b', '2026-12-04T10:00:00.000Z'),
      at('c', '2026-12-03T10:00:00.000Z'),
    ];
    assert.equal(RECENT_COUNT, 5);
    assert.deepEqual(recentArtifacts(list).map((a) => a.id), ['newest', 'mid', 'a', 'b', 'c']);
    assert.deepEqual(recentArtifacts(list, 2).map((a) => a.id), ['newest', 'mid']);
    assert.deepEqual(recentArtifacts(list, 0), []);
    assert.deepEqual(recentArtifacts([]), []);
    // The list given is left as it was.
    assert.equal(list[0]!.id, 'old');
  });

  it('goes by when an artifact was opened, or made, when its change time does not read', () => {
    const list = [at('changed', '2026-12-02T00:00:00.000Z'), at('opened', '', '2026-12-03T00:00:00.000Z'), at('made', 'not a time', '', '2026-12-04T00:00:00.000Z'), at('never', '', '', '')];
    assert.deepEqual(recentArtifacts(list).map((a) => a.id), ['made', 'opened', 'changed', 'never']);
    // Two changed at the same moment stay in the list's order.
    assert.deepEqual(recentArtifacts([at('x', '2026-12-02T00:00:00.000Z'), at('y', '2026-12-02T00:00:00.000Z')]).map((a) => a.id), ['x', 'y']);
  });

  it('offers four built-in types as New chips: the first ones, with nothing made yet', () => {
    const tiles = ['docs', 'slides', 'sheets', 'design', 'design-system', 'data', 'whiteboard', 'motion'].map((id) => tile(id, 'builtin'));
    assert.equal(CHIP_COUNT, 4);
    assert.deepEqual(newChips(tiles, []).map((t) => t.id), ['docs', 'slides', 'sheets', 'design']);
  });

  it('picks the types made most, and keeps them in the order given', () => {
    const tiles = ['docs', 'slides', 'sheets', 'design', 'design-system', 'data', 'whiteboard', 'motion'].map((id) => tile(id, 'builtin'));
    const made = [...Array(3).fill({ type: 'whiteboard' }), ...Array(2).fill({ type: 'slides' }), { type: 'motion' }, { type: 'talk-brief' }];
    // Whiteboard, Slides and Motion were made; Docs fills the fourth place. Each keeps its place in the row.
    assert.deepEqual(newChips(tiles, made).map((t) => t.id), ['docs', 'slides', 'whiteboard', 'motion']);
    assert.deepEqual(newChips(tiles, made, 2).map((t) => t.id), ['slides', 'whiteboard']);
    assert.deepEqual(newChips(tiles, made, 0), []);
  });

  it('leaves out templates and the person’s own types (More… has them), unless no type is built in', () => {
    const tiles = [tile('talk-brief', 'installed'), tile('docs', 'builtin'), tile('mine', 'user'), tile('slides', 'builtin')];
    assert.deepEqual(newChips(tiles, [{ type: 'talk-brief' }, { type: 'talk-brief' }]).map((t) => t.id), ['docs', 'slides']);
    // A host that does not say where types come from: the built-in ids are known.
    assert.deepEqual(newChips([tile('talk-brief'), tile('docs'), tile('slides')], []).map((t) => t.id), ['docs', 'slides']);
    // A host with none built in offers what it has.
    assert.deepEqual(newChips([tile('a', 'installed'), tile('b', 'installed')], [{ type: 'b' }]).map((t) => t.id), ['a', 'b']);
    assert.deepEqual(newChips([], []), []);
  });

  it('styles what the narrow layout draws, inside the page’s CSS', () => {
    assert.ok(PAGE_CSS.includes(NARROW_CSS));
    for (const rule of ['.oa-page[data-narrow=true] .oa-content', '.oa-nbar{', '.oa-nchip{', '.oa-ntemplate{', '.oa-nrow{', '.oa-scrim[data-panel=true]{', '.oa-pbar{', '.oa-pbody{', '.oa-pfoot{', '.oa-ppic{']) {
      assert.ok(NARROW_CSS.includes(rule), rule);
    }
    // The bar leaves room for a macOS title bar, as the heading does.
    assert.match(NARROW_CSS, /:where\(\.oa-page\)\[data-platform=darwin\] \.oa-nbar\{padding-top:var\(--oa-page-top-clearance,0px\)\}/);
  });
});

it('sentences in a row: a space between them, none after a full-width mark', () => {
  assert.equal(sentences(['A brief.', 'Based on Docs, installed.']), 'A brief. Based on Docs, installed.');
  assert.equal(sentences(['给出材料，得到一页分享简报。', '基于文档，已安装。']), '给出材料，得到一页分享简报。基于文档，已安装。');
  assert.equal(sentences(['', null, ' 基于文档，已安装。 ']), '基于文档，已安装。');
});
