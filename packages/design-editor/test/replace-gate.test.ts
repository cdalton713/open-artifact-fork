import assert from 'node:assert/strict';
import { alignKeyAction } from '../src/lib/text-align-keys.ts';
import { describe, it } from 'node:test';
import type { CanvasNote } from '@openartifactsai/design-core';
import type { ClipboardPayload } from '../src/lib/clipboard-data.ts';
import { unusablePicture,
  createFreshness,
  createPasteWait,
  isTouchDevice,
  lonePicture,
  menuPasteWords,
  MENU_PASTE_ONLY,
  replaceDisabledReason,
  replaceOffered,
  replaceTarget,
  type FocusWatch,
} from '../src/lib/replace-gate.ts';
import { altFromName, cleanAlt, refitCss } from '../src/lib/replace-picture.ts';
import { textAlignOfKey } from '../src/lib/text-align-keys.ts';
import type { Selection } from '../src/lib/selection.ts';

const picture = { kind: 'image', x: 0, y: 0, src: 'a.png' } as CanvasNote;
const movie = { ...picture, video: 'clip.mp4' } as CanvasNote;
const sticky = { kind: 'sticky', x: 0, y: 0, text: 'x' } as CanvasNote;
const copied = (notes: CanvasNote[], boards: unknown[] = []) => ({ kind: 'objects', notes, boards }) as ClipboardPayload;

describe('what was copied here', () => {
  const setup = () => {
    const state = { front: true, check: () => {}, drop: () => {}, watching: 0 };
    const env: FocusWatch = {
      inFront: () => state.front,
      watch(check, drop) {
        Object.assign(state, { check, drop });
        state.watching++;
        return () => void state.watching--;
      },
    };
    return { state, freshness: createFreshness(env) };
  };

  it('stays fresh until the page is left', () => {
    const { state, freshness } = setup();
    freshness.copied();
    assert.equal(freshness.fresh(), true);
    state.front = false;
    state.check();
    state.front = true;
    assert.equal(freshness.fresh(), false);
    assert.equal(state.watching, 0);
  });

  it('ends with any other copy', () => {
    const { state, freshness } = setup();
    freshness.copied();
    state.drop();
    assert.equal(freshness.fresh(), false);
    freshness.copied();
    freshness.other();
    assert.equal(freshness.fresh(), false);
  });

  it('never starts for a copy made while the page is behind', () => {
    const { state, freshness } = setup();
    state.front = false;
    freshness.copied();
    state.front = true;
    assert.equal(freshness.fresh(), false);
  });
});

describe('when the menu offers Paste to replace', () => {
  it('always offers it when the last copy was made elsewhere', () => {
    assert.equal(replaceOffered(null), true);
  });

  it('takes copied elements or one still picture', () => {
    assert.equal(replaceOffered({ kind: 'elements' } as ClipboardPayload), true);
    assert.equal(replaceOffered(copied([picture])), true);
    assert.equal(replaceOffered(copied([picture, picture])), false);
    assert.equal(replaceOffered(copied([picture], [{}])), false);
    assert.equal(replaceOffered(copied([movie])), false);
    assert.equal(replaceOffered(copied([sticky])), false);
    assert.equal(lonePicture(copied([{ ...picture, src: '{{ x }}' } as CanvasNote])), null);
  });

  it('gives one reason at a time: view only, then locked, then touch', () => {
    const state = { readOnly: true, viewOnly: 'View only', locked: true, touch: true, own: false };
    assert.equal(replaceDisabledReason(state), 'View only');
    assert.equal(replaceDisabledReason({ ...state, readOnly: false }), 'Locked: unlock first');
    assert.equal(replaceDisabledReason({ ...state, readOnly: false, locked: false }), MENU_PASTE_ONLY);
    assert.equal(replaceDisabledReason({ ...state, readOnly: false, locked: false, own: true }), null);
    assert.equal(replaceDisabledReason({ ...state, readOnly: false, locked: false, touch: false }), null);
  });

  it('calls a device touch only with a coarse pointer and touch points', () => {
    const coarse = () => ({ matches: true });
    assert.equal(isTouchDevice({ matchMedia: coarse, maxTouchPoints: 5 }), true);
    assert.equal(isTouchDevice({ matchMedia: coarse, maxTouchPoints: 0 }), false);
    assert.equal(isTouchDevice({ matchMedia: () => ({ matches: false }), maxTouchPoints: 5 }), false);
  });

  it('words a refused menu paste by device', () => {
    assert.equal(menuPasteWords(true, '\u2318V'), 'This menu can only paste right after you copy or cut here.');
    assert.equal(menuPasteWords(false, 'Ctrl+V'), 'Press Ctrl+V to paste. This menu can only paste right after you copy or cut here.');
  });
});

describe('what a selection lets a paste replace', () => {
  const notes = { p: picture, q: picture, m: movie, s: sticky };
  const objects = (ids: string[], boards: string[] = []) => ({ kind: 'objects', boards, notes: ids }) as Selection;
  const item = { tid: 3, path: [] as number[], instance: 0 };
  const elements = { kind: 'elements', board: 'a', items: [item] } as Selection;

  it('takes one still picture, or elements of one artboard', () => {
    assert.deepEqual(replaceTarget(objects(['p']), notes), { kind: 'picture', note: 'p' });
    assert.deepEqual(replaceTarget(elements, notes), { kind: 'elements', board: 'a', tids: [3] });
    assert.equal(replaceTarget(objects(['p']), notes, true), null);
  });

  it('refuses two pictures, a video, a sticky, artboards and a mixed pair', () => {
    for (const selection of [objects(['p', 'q']), objects(['m']), objects(['s']), objects([], ['a']), objects(['p'], ['a'])]) assert.equal(replaceTarget(selection, notes), null);
    const mixed = { kind: 'mixed', primary: null, boards: [], notes: ['p'], elements: [{ board: 'a', items: [item] }] } as Selection;
    assert.equal(replaceTarget(mixed, notes), null);
    const two = { kind: 'mixed', primary: null, boards: [], notes: [], elements: [{ board: 'a', items: [item] }, { board: 'b', items: [item] }] } as Selection;
    assert.equal(replaceTarget(two, notes), null);
  });
});

describe('waiting for the next paste', () => {
  it('takes it once and takes the note down', () => {
    let up = 0;
    const wait = createPasteWait(() => {
      up++;
      return () => void up--;
    });
    assert.equal(wait.take(), false);
    wait.start();
    wait.start();
    assert.equal(up, 1);
    assert.equal(wait.take(), true);
    assert.equal(up, 0);
    assert.equal(wait.take(), false);
  });
});

describe('a canvas picture’s frame around a new picture', () => {
  const note = (css?: Record<string, string>, more: object = {}) => ({ ...picture, css, ...more }) as CanvasNote;

  it('covers a frame that shows and is contained in a bare one', () => {
    assert.equal(refitCss(note({ 'border-radius': '12px' }))!['object-fit'], 'cover');
    assert.equal(refitCss(note())!['object-fit'], 'contain');
  });

  it('takes a border for a frame only when it can be seen', () => {
    const border = { 'border-width': '2px', 'border-style': 'solid' };
    assert.equal(refitCss(note({ ...border, 'border-color': '#333' }))!['object-fit'], 'cover');
    assert.equal(refitCss(note({ ...border, 'border-color': 'transparent' }))!['object-fit'], 'contain');
    assert.equal(refitCss(note({ ...border, 'border-color': 'rgba(0, 0, 0, 0)' }))!['object-fit'], 'contain');
    assert.equal(refitCss(note({ 'border-width': '2px' }))!['object-fit'], 'contain');
  });

  it('sees through a clear color however it is written', () => {
    for (const clear of ['#0000', '#33333300', 'rgb(0 0 0 / 0)', 'rgba(1,2,3,0)', 'Transparent']) assert.equal(refitCss(note({ background: clear }))!['object-fit'], 'contain', clear);
    for (const seen of ['#000', '#3338', 'rgb(0 0 0 / 0.5)', 'linear-gradient(red, blue)']) assert.equal(refitCss(note({ background: seen }))!['object-fit'], 'cover', seen);
  });

  it('leaves an uncropped scaled-down picture as it is', () => {
    assert.equal(refitCss(note({ 'object-fit': 'scale-down' }))!['object-fit'], 'scale-down');
    assert.equal(refitCss(note({ 'object-fit': 'cover' }))!['object-fit'], 'cover');
  });

  it('keeps a written fit unless the picture was cropped', () => {
    assert.equal(refitCss(note({ 'object-fit': 'none' }))!['object-fit'], 'none');
    assert.equal(refitCss(note({ 'object-fit': 'none' }, { crop: { x: 0, y: 0, w: 1, h: 1 } }))!['object-fit'], 'contain');
  });

  it('drops stock names as alternative text', () => {
    assert.equal(cleanAlt('Pasted image'), undefined);
    assert.equal(altFromName('dropped_image.png'), undefined);
    assert.equal(altFromName('team-photo.jpg'), 'team photo');
  });
});

describe('the align keys', () => {
  const press = { key: 'r', code: 'KeyR', meta: true, shift: true, alt: false };

  it('goes by where the key is, with ⌘ or Ctrl and Shift and no Alt', () => {
    assert.equal(textAlignOfKey(press), 'right');
    assert.equal(textAlignOfKey({ ...press, key: '\u043a' }), 'right');
    assert.equal(textAlignOfKey({ ...press, code: 'KeyL' }), 'left');
    assert.equal(textAlignOfKey({ ...press, code: 'KeyE' }), 'center');
    assert.equal(textAlignOfKey({ ...press, code: 'KeyJ' }), 'justify');
    assert.equal(textAlignOfKey({ ...press, code: 'KeyT' }), null);
    assert.equal(textAlignOfKey({ ...press, shift: false }), null);
    assert.equal(textAlignOfKey({ ...press, alt: true }), null);
    assert.equal(textAlignOfKey({ ...press, meta: false }), null);
  });
});

describe('the align keys', () => {
  const state = (more: Partial<Parameters<typeof alignKeyAction>[0]> = {}) => ({
    align: 'right' as const,
    elements: false,
    typing: false,
    holdsWords: () => false,
    selected: true,
    busy: false,
    elsewhere: () => false,
    ...more,
  });

  it('aligns words that are selected or being typed', () => {
    for (const align of ['left', 'center', 'right', 'justify'] as const) {
      assert.deepEqual(alignKeyAction(state({ align, elements: true, holdsWords: () => true })), { align });
      assert.deepEqual(alignKeyAction(state({ align, elements: true, typing: true })), { align });
    }
  });

  it('turns ⇧⌘R into Paste to replace when the selection has no words', () => {
    assert.equal(alignKeyAction(state()), 'replace');
    assert.equal(alignKeyAction(state({ elements: true })), 'replace');
    assert.equal(alignKeyAction(state({ align: 'left' })), null);
  });

  it('leaves the key alone with nothing selected, mid-operation or with something in front', () => {
    for (const more of [{ selected: false }, { busy: true }, { typing: true }, { elsewhere: () => true }, { align: null }]) {
      assert.equal(alignKeyAction(state(more)), null);
    }
  });

  it('names why a pasted picture can’t be used', () => {
    assert.equal(unusablePicture('It is too large.'), 'Couldn\u2019t use the pasted image: It is too large.');
  });
});
