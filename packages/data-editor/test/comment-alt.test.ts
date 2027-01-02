import assert from 'node:assert/strict';
import { test } from 'node:test';
import { altAlone } from '../src/app/comment-targets.ts';
import { isAltCommentFree, NO_SHOWN_INPUTS, type ShownInputs } from '../src/state/shown.ts';

const press = (keys: Partial<Pick<MouseEvent, 'altKey' | 'ctrlKey' | 'metaKey'>>) => ({ altKey: false, ctrlKey: false, metaKey: false, ...keys });

test('Alt alone asks for a comment; with Ctrl or Command it is someone else\u2019s shortcut', () => {
  assert.equal(altAlone(press({ altKey: true })), true);
  assert.equal(altAlone(press({})), false);
  assert.equal(altAlone(press({ altKey: true, ctrlKey: true })), false);
  assert.equal(altAlone(press({ altKey: true, metaKey: true })), false);
});

test('Alt comments wait while the page is edited by hand or shows an earlier version, and nothing else holds them', () => {
  const content = {} as never;
  assert.equal(isAltCommentFree(NO_SHOWN_INPUTS), true);
  const sourcesInHand: ShownInputs = { ...NO_SHOWN_INPUTS, sourceDirty: true, draft: { id: 'd', content } };
  assert.equal(isAltCommentFree(sourcesInHand), true);
  assert.equal(isAltCommentFree({ ...NO_SHOWN_INPUTS, editing: true }), false);
  assert.equal(isAltCommentFree({ ...NO_SHOWN_INPUTS, version: { n: 3, content } }), false);
});
