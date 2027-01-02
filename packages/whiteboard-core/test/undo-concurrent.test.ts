import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_HTML_CHARS, applyBoardDiff, diffBoardContents, followTextFrame, gestureBase, pasteElements,
  type ArrowElement, type BoardContent, type BoardElement, type HtmlElement,
  type ImageElement, type ShapeElement, type StickerElement, type TableElement,
} from '../src/index.ts';

const rect: ShapeElement = { type: 'shape', id: 'a', x: 0, y: 0, w: 190, h: 120, text: 'Ask', kind: 'rect', color: 'blue' };
const rect2: ShapeElement = { ...rect, id: 'b', x: 250, text: 'Reply' };
const card: HtmlElement = { type: 'html', id: 'a', x: 10, y: 10, w: 400, h: 200, html: '<b>caf\u00e9</b>' };
const photo: ImageElement = { type: 'image', id: 'a', x: 0, y: 0, w: 200, h: 100, src: '/_blob/' + 'a'.repeat(32) };
const line: ArrowElement = { type: 'arrow', id: 'line', from: 'a', to: 'b', head: 'end', dash: false, color: 'ink' };
const board = (...elements: BoardElement[]): BoardContent => ({ elements });

function back(before: BoardContent, after: BoardContent, live: BoardContent): BoardContent {
  const diff = diffBoardContents(before, after);
  assert.ok(diff);
  return applyBoardDiff(live, diff, 'back');
}

describe('undo while a board is changing elsewhere', () => {
  it('leaves an incompatible replacement in place, including its position in the stack', () => {
    const before = board(rect, rect2);
    const after = board(rect2, { ...rect, x: 40 });
    const now = board(photo, rect2);
    const restored = back(before, after, now);
    assert.equal(restored.elements[0], photo);
    assert.equal(restored.elements[1], rect2);
    assert.deepEqual(back(board(rect), board({ ...rect, x: 40 }), board(photo)), board(photo));
  });

  it('changes only the fields being undone for a shared color edit', () => {
    const before = board(rect, rect2);
    const red = board({ ...rect, color: '#f49090' }, { ...rect2, color: '#f49090' });
    const live = board({ ...rect, x: 810, text: 'Any update?', color: '#f49090' }, { ...rect2, y: -50, color: '#f49090' });
    const undone = back(before, red, live);
    assert.deepEqual(undone, board({ ...rect, x: 810, text: 'Any update?' }, { ...rect2, y: -50 }));
  });

  it('retains another edit to the wording of a moved group', () => {
    const before = board(rect, rect2);
    const after = board({ ...rect, x: -62, y: 120 }, { ...rect2, y: 120 });
    const diff = diffBoardContents(before, after)!;
    const now = board({ ...rect, x: -62, y: 120, text: 'Late reply', color: '#f49090' }, { ...rect2, y: 120 });
    const prior = applyBoardDiff(now, diff, 'back');
    assert.deepEqual(prior, board({ ...rect, text: 'Late reply', color: '#f49090' }, rect2));
    assert.deepEqual(applyBoardDiff(prior, diff, 'forward'), now);
  });

  it('keeps a vote on the new row if another person moved it there', () => {
    const grid: TableElement = { type: 'table', id: 'grid', x: 0, y: 0, head: false, color: 'white', cols: { a: { w: 140 } }, rows: { top: { a: 'one' }, bottom: { a: 'two' } } };
    const vote: StickerElement = { type: 'sticker', id: 'star', x: 10, y: 20, w: 40, h: 40, glyph: '\u2b50', cell: ['grid', 'top', 'a'] };
    const moved: StickerElement = { ...vote, x: 110, y: 90, cell: ['grid', 'bottom', 'a'] };
    const undone = back(board(grid, vote), board(grid, { ...vote, x: 50 }), board(grid, moved));
    const result = undone.elements.find(item => item.type === 'sticker');
    assert.deepEqual([result?.x, result?.y, result?.cell], [110, 90, moved.cell]);
  });

  it('leaves a deleted endpoint and the line to it out of the board', () => {
    const undo = back(board(rect, rect2, line), board(rect, rect2), board(rect));
    assert.deepEqual(undo, board(rect));
  });
});

describe('pasted page source', () => {
  it('remembers a new paste and never transfers board access from clipboard content', () => {
    const copy = pasteElements(board(), [{ ...card, html: card.html.normalize('NFD'), board: 'change' }], 0, 0).content.elements[0];
    assert.ok(copy.type === 'html');
    assert.equal(copy.board, undefined);
    assert.equal(copy.html, card.html);
    assert.match(copy.pasted ?? '', /^[a-f0-9]{16}$/);
    const restore = back(board({ ...copy, x: 0 }), board({ ...copy, x: 50 }), board({ ...copy, pasted: undefined, html: card.html.normalize('NFD'), x: 50 }));
    const now = restore.elements[0];
    assert.ok(now.type === 'html');
    assert.equal(now.pasted, copy.pasted);
  });

  it('matches an existing page by exact code and state and limits the saved marker', () => {
    const copy = pasteElements(board(card), [{ ...card, pasted: 'not-the-origin' }], 0, 0).content.elements[1];
    assert.ok(copy.type === 'html');
    assert.equal(copy.pasted, undefined);
    const long = { ...card, html: 'x'.repeat(MAX_HTML_CHARS), pasted: 'fromtheclipboard' };
    const done = back(board(long), board({ ...long, x: 100 }), board({ ...long, x: 100, pasted: undefined }));
    const page = done.elements[0];
    assert.ok(page.type === 'html' && page.pasted === long.pasted);
  });
});

describe('typing during a shared edit', () => {
  it('moves the old anchor by the same distance as the current box and leaves the words alone', () => {
    const changed = followTextFrame(rect, { ...rect, x: 113, y: 210, text: 'Team', color: 'purple' });
    assert.ok(changed);
    const start = { ...rect, x: -20, y: 10, text: 'Draft' };
    assert.deepEqual(changed.element(start), { ...start, x: 93, y: 220, color: 'purple' });
    assert.deepEqual(changed.anchor({ x: 20, y: 3, text: 'Draft' }), { x: 133, y: 213, text: 'Draft' });
  });

  it('adopts a manual resize in full and ignores remote words alone', () => {
    const resized = { ...rect, w: 260, x: 55, y: -4 };
    const frame = followTextFrame(rect, resized);
    assert.ok(frame);
    assert.deepEqual(frame.element({ ...rect, y: 60 }), resized);
    assert.deepEqual(frame.anchor({ x: 15, y: 24, w: 122, h: 190 }), { x: 55, y: -4, w: 260, h: 120 });
    assert.equal(followTextFrame(rect, { ...rect, text: 'New' }), undefined);
    assert.equal(followTextFrame(rect, rect2), undefined);
  });

  it('keeps the current stack and mixed style changes out of a move step', () => {
    const alien = { ...rect2, id: 'z' };
    const later = { ...rect2, x: 810, turn: 45, text: 'Wider', w: 330 };
    const base = gestureBase(board(rect, alien, rect2), board(later, { ...rect, x: 360 }), 'Move');
    assert.deepEqual(base.elements, [{ ...later, x: rect2.x }, alien, rect]);
  });

  it('never puts a replaced image back just to move the frame', () => {
    const other = { ...photo, src: '/_blob/' + '2'.repeat(32), alt: 'Late', x: -50, turn: 30 };
    assert.deepEqual(gestureBase(board(photo), board(other), 'Move'), board({ ...other, x: 0 }));
    assert.deepEqual(gestureBase(board(photo), board(other), 'Turn'), board({ ...photo, src: other.src, alt: 'Late' }));
  });
});
