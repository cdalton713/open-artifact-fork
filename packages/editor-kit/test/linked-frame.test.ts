import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CardHost, linkedFrame, showsLive } from '../src/linked-frame.ts';

const HOST: CardHost = { origin: 'http://127.0.0.1:4911', self: 'art_self00000001', nested: false, editable: true };
const ID = 'art_other0000001';
const frameOf = (type: string | undefined, edit = false, hash = '', host = HOST) => linkedFrame({ id: ID, hash }, host, type, edit);

test('an artifact shows on the host of this page, to read unless editing was asked for and is allowed', () => {
  assert.deepEqual(frameOf('docs', false, '#part-two'), {
    href: `${HOST.origin}/a/${ID}#part-two`,
    frame: `${HOST.origin}/a/${ID}?toolbar=0&ask=0&open_artifacts_card=read#part-two`,
    editable: false,
  });
  assert.match(frameOf('docs', true)?.frame ?? '', /open_artifacts_card=edit$/);
  assert.match(frameOf('docs', true, '', { ...HOST, editable: false })?.frame ?? '', /open_artifacts_card=read$/);
});

test('asked for, editing goes by what a card of that kind changes in its original', () => {
  const edited = (type: string, hash = '') => frameOf(type, true, hash)?.editable;
  for (const type of ['docs', 'sheets', 'slides', 'data', 'whiteboard', 'design']) assert.equal(edited(type), true, type);
  assert.equal(edited('motion'), false);
  assert.deepEqual(['#slide-~plan', '#slide-2'].map(hash => edited('slides', hash)), [true, false]);
  assert.deepEqual(['whiteboard', 'design', 'data', 'docs', 'sheets'].map(type => edited(type, '#page-a1')), [true, true, false, true, true]);
  // Editing shows the whole deck or dashboard, reading its inline view.
  assert.doesNotMatch(frameOf('slides', true)?.frame ?? '', /#/);
  assert.match(frameOf('motion', true)?.frame ?? '', /card=read$/);
});

test('a deck and a dashboard that are read show all they hold when the link names no part', () => {
  assert.match(frameOf('slides')?.frame ?? '', /#view-inline$/);
  assert.match(frameOf('data')?.frame ?? '', /#view-inline$/);
  assert.match(frameOf('slides', false, '#slide-2')?.frame ?? '', /#slide-2$/);
  assert.match(frameOf('sheets')?.frame ?? '', /card=read$/);
});

test('a page shows where the host takes pages, saves what it saves when editing was asked for, and says how tall it is', () => {
  const pages = { ...HOST, pages: true };
  const shown = (card: 'edit' | 'read') => ({
    href: `${HOST.origin}/a/${ID}#totals`,
    frame: `${HOST.origin}/a/${ID}?toolbar=0&ask=0&open_artifacts_card=${card}&open_artifacts_embed=1#totals`,
    editable: card === 'edit',
  });
  assert.deepEqual(frameOf('page', true, '#totals', pages), shown('edit'));
  assert.deepEqual(frameOf('page', false, '#totals', pages), shown('read'));
  assert.deepEqual(frameOf('page', true, '#totals', { ...pages, editable: false }), shown('read'));
  assert.deepEqual(frameOf('page', false, '', { ...pages, nested: true }), { href: `${HOST.origin}/a/${ID}` });
  // The others show as they do anywhere, and a kind nothing can show still only opens.
  assert.deepEqual(frameOf('slides', true, '', pages), frameOf('slides', true));
  assert.deepEqual(frameOf('design-system', false, '', pages), { href: `${HOST.origin}/a/${ID}` });
});

test('one that cannot show here only opens, and an artifact never shows itself', () => {
  assert.deepEqual(frameOf('page'), { href: `${HOST.origin}/a/${ID}` });
  assert.deepEqual(frameOf('slides', false, '', { ...HOST, nested: true }), { href: `${HOST.origin}/a/${ID}` });
  assert.equal(linkedFrame({ id: HOST.self, hash: '' }, HOST, 'docs', false), undefined);
  assert.equal(frameOf('docs', false, '', { ...HOST, origin: 'file://' }), undefined);
  assert.equal(showsLive('page'), false);
  assert.equal(showsLive(undefined), true);
});
