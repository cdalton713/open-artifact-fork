import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_BOARD_ELEMENTS, applyBoardDiff, diffBoardContents, fitTextToWidth, shapeTextInsets,
  type ArrowElement, type BoardElement, type ImageElement, type LinkElement, type NoteElement,
  type ShapeElement, type StickerElement, type TableElement, type TextElement,
} from '@openartifactsai/whiteboard-core';
import { placeCopy } from '../src/lib/paste-fit.ts';
import { matchTableStyle } from '../src/lib/paste-style.ts';
import { fillSlots, hasPasteBody, selectionHasWords, slotsFor, slotsStillOpen } from '../src/lib/paste-slots.ts';

const field: ShapeElement = { type: 'shape', id: 'f', kind: 'rect', text: '', x: 40, y: 20, w: 240, h: 120, color: 'blue' };
const next = { ...field, id: 'g', x: 400 };
const source = { ...field, id: 's', x: 0, y: 0, w: 80, h: 80, color: 'yellow' } as const;
const wire: ArrowElement = { type: 'arrow', id: 'w', from: 'f', fromSide: 'right', to: 'g', head: 'end', dash: false, color: 'ink' };
const note: NoteElement = { type: 'note', id: 'note', tilt: 0, author: 'Eli', text: '**Plan**', x: 30, y: 30, w: 200, h: 150, size: 'body', color: 'white' };
const vote: StickerElement = { type: 'sticker', id: 'v', glyph: '\u{1f31f}', x: 78, y: 37, w: 24, h: 24, on: ['f', 40, 20, 78, 37] };
const words: TextElement = { type: 'text', id: 't', text: 'Build', size: 'body', color: 'ink', x: 0, y: 0 };
const picture: ImageElement = { type: 'image', id: 'p', x: 400, y: 0, w: 80, h: 120, src: '/_blob/' + 'a'.repeat(32) };
const context = { sizes: new Map(), author: { name: 'Nico', id: 'nico' } };

function replace(elements: BoardElement[], items: BoardElement[], ...ids: string[]) {
  const snapshot = slotsFor(elements, new Set(ids));
  const result = fillSlots({ elements }, { ...context, snapshot, items });
  assert.ok(result && result !== 'full');
  return result;
}

describe('the positions that accept a paste', () => {
  it('keeps a host and its riders together, excludes arrows, sections and locked groups', () => {
    const members = [field, { ...next, locked: true as const, groups: ['pair'] }, { ...note, groups: ['pair'], locked: true as const }, vote, wire];
    assert.deepEqual(slotsFor(members, new Set(members.map(item => item.id))), [[field]]);
    const mixed = [{ ...next, groups: ['pair'] }, { ...note, groups: ['pair'], locked: true as const }];
    assert.deepEqual(slotsFor(mixed, new Set(['g', 'note'])), [[mixed[0]]]);
    assert.equal(hasPasteBody([wire]), false);
    assert.equal(hasPasteBody([field, { ...field, id: 'area', type: 'container', text: 'Shelf' }]), false);
    assert.ok(selectionHasWords([{ ...words, text: '' }]));
    assert.ok(selectionHasWords([{ ...note, text: '' }]));
    assert.equal(selectionHasWords([field]), false);
    assert.equal(selectionHasWords([{ ...field, text: 'Q' }]), true);
  });

  it('checks the whole target again after a file arrives, one group at a time', () => {
    const row = [field, next, note];
    const held = slotsFor(row, new Set(row.map(el => el.id)));
    const now = [{ ...field, text: 'Elsewhere' }, { ...next }, note];
    assert.deepEqual(slotsStillOpen(held, now, 'note'), [[next]]);
    assert.equal(fillSlots({ elements: [] }, { ...context, snapshot: held, items: [words] }), undefined);
    const whole = { elements: Array(MAX_BOARD_ELEMENTS).fill(field) };
    assert.equal(fillSlots({ elements: row }, { ...context, snapshot: held, items: [source], whole }), 'full');
  });
});

describe('one paste edit', () => {
  it('fits separate copies, keeps frame ids, and undoes both in one step', () => {
    const before = { elements: [field, wire, next] };
    const result = replace(before.elements, [source], 'f', 'g');
    assert.deepEqual(result.ids, ['f', 'g']);
    const [a, arrow, b] = result.elements;
    assert.ok(a.type === 'shape' && b.type === 'shape' && arrow.type === 'arrow');
    assert.deepEqual([a.x, a.y, a.w, a.h, b.x, b.y, b.w, b.h], [100, 20, 120, 120, 460, 20, 120, 120]);
    assert.deepEqual([arrow.from, arrow.to, arrow.fromSide], ['f', 'g', 'right']);
    assert.equal(b.color, 'yellow');
    const diff = diffBoardContents(before, result)!;
    assert.deepEqual(applyBoardDiff({ elements: result.elements }, diff, 'back'), before);
  });

  it('keeps outer membership, redirects existing arrows and frees votes on removed frames', () => {
    const set = [field, next].map(el => ({ ...el, groups: ['outer'] }));
    const result = replace([...set, wire, vote], [source, { ...source, x: 90, id: 's2' }], 'f');
    assert.equal(result.ids.length, 2);
    assert.equal(new Set(result.ids).size, 2);
    assert.ok(result.elements.slice(0, 2).every(item => item.groups?.[0] === 'outer'));
    assert.ok(result.elements.some(item => item.type === 'arrow' && item.from === result.ids[0] && item.to === 'g'));
    assert.ok(result.elements.some(item => item.id === 'v' && item.type === 'sticker' && !item.on));
  });

  it('does not create a self-loop when putting back a cut item at the other end of its arrow', () => {
    const result = fillSlots({ elements: [field] }, {
      ...context, snapshot: [[field]], items: [next], cut: new Set(['g']), left: { hanging: [wire] },
    });
    assert.ok(result && result !== 'full');
    assert.equal(result.elements.length, 1);
    assert.equal(result.elements[0].id, field.id);
  });

  it('replaces just the caption of a mixed group, carrying its style and sharing credit', () => {
    const row = [note, picture].map(item => ({ ...item, groups: ['duo'] }));
    const result = replace(row, [words], 'note', 'p');
    const [label, kept] = result.elements;
    assert.ok(label.type === 'note');
    assert.equal(label.text, '**Build**');
    assert.equal(label.author, 'Eli,\u00a0Nico');
    assert.deepEqual(kept, row[1]);
    assert.deepEqual(result.ids, ['note', 'p']);
    const same = replace([note], [{ ...words, text: 'Plan' }], 'note').elements[0];
    assert.ok(same.type === 'note');
    assert.equal(same.author, 'Eli');
  });

  it('keeps a meaningful caption, removes the video, and uses the new crop and aspect ratio', () => {
    const frame: ImageElement = { ...picture, id: 'frame', w: 200, h: 100, alt: 'Desk', href: 'https://example.com/', video: '/_blob/' + 'b'.repeat(32) };
    const crop = { zoom: 1.5, x: 0.6, y: 0.4 };
    const incoming = { ...picture, w: 40, h: 40, alt: 'IMG_456.png', crop };
    const [changed] = replace([frame], [incoming], 'frame').elements;
    assert.ok(changed.type === 'image');
    assert.equal(changed.video, undefined);
    assert.deepEqual([changed.x, changed.y, changed.w, changed.h], [450, 0, 100, 100]);
    assert.deepEqual([changed.alt, changed.href, changed.crop], ['Desk', frame.href, crop]);
    const [plain] = replace([field], [incoming], 'f').elements;
    assert.ok(plain.type === 'image');
    assert.deepEqual([plain.x, plain.y, plain.w, plain.h], [40, 20, 240, 120]);
  });

  it('drops unnecessary wrapping except for a placeholder and reserves both margins on aligned labels', () => {
    const block = { ...words, wrap: 110 };
    assert.equal(fitTextToWidth(block, field, 'right', 240).wrap, undefined);
    assert.equal(fitTextToWidth({ ...block, placeholder: 'Answer' }, field, 'right', 240).wrap, 240);
    const before = shapeTextInsets('rect', 128, 64, 'left');
    const after = shapeTextInsets('rect', 128, 64, 'right');
    assert.equal(before.left, 16 / 128);
    assert.equal(before.right, 8 / 128);
    assert.equal(after.right, before.left);
    assert.equal(after.left, before.right);
  });
});

describe('pasting table formatting by position', () => {
  it('takes the shared rows and columns of a differently keyed table without changing data', () => {
    const incoming: TableElement = {
      id: 'inventory', type: 'table', x: 40, y: 20, head: false, color: 'white',
      cols: { x: { at: 1, w: 100 }, y: { at: 2, w: 100 }, z: { at: 3, w: 125 } },
      rows: { jan: { at: 1, x: 'Jan', y: '24' }, feb: { at: 2, x: 'Feb', y: '55', z: '39' } },
      fills: { jan: { z: 'blue' } }, heat: { cols: { x: 'yellow' } },
    };
    const frame: TableElement = {
      id: 'table', type: 'table', x: 225, y: 0, head: true, color: 'blue', rowH: 72.5, textAlign: 'center',
      cols: { right: { at: 2, w: 207 }, left: { at: 1, w: 86 } },
      rows: { title: { at: 1, left: 'Week' }, data: { at: 2 }, extra: { at: 3 } },
      aligns: { right: 'right' }, fills: { data: { left: 'pink' }, extra: { right: 'blue' } },
      heat: { rows: { data: 'green', extra: 'pink' } },
    };
    const styled = matchTableStyle(incoming, frame);
    assert.deepEqual(styled.rows, incoming.rows);
    assert.deepEqual([styled.head, styled.color, styled.rowH, styled.textAlign], [true, 'blue', 72.5, 'center']);
    assert.deepEqual([styled.cols.x.w, styled.cols.y.w, styled.cols.z.w], [86, 207, 125]);
    assert.deepEqual(styled.fills, { feb: { x: 'pink' } });
    assert.deepEqual(styled.heat, { rows: { feb: 'green' } });
    assert.deepEqual(styled.aligns, { y: 'right' });
    assert.equal(incoming.cols.x.w, 100);
  });
});

it('fits an interactive card to both dimensions of the target after checking its access', () => {
  const card: LinkElement = {
    type: 'link', id: 'report', href: 'open-artifacts://artifact/art_0123456789', x: 100, y: 230,
    preview: { w: 560, h: 360, editable: false },
  };
  const target = [{ ...field, x: 0, y: 0, w: 840, h: 240 }];
  const [item] = placeCopy({ items: [card], selected: new Set(['report']), sizes: new Map(), target, groups: [] });
  assert.ok(item.type === 'link');
  assert.deepEqual([item.x, item.y, item.preview?.w, item.preview?.h], [0, 0, 840, 240]);
  assert.equal(item.preview?.editable, false);
});
