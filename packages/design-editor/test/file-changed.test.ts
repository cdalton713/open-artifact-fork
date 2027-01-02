import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { answerFileChanged, awaitingAnswer, onFileChangedAnswer, resetFileChanged, takeAnswer, useFileChanged, waitForAnswer, withdrawFileChange } from '../src/services/file-changed.ts';
import { useDocument } from '../src/state/document.ts';

describe('an artboard changed outside the editor', () => {
  let released: [string, string | null][] = [];
  beforeEach(() => {
    resetFileChanged();
    released = [];
    onFileChangedAnswer((board, hash) => released.push([board, hash]));
  });

  it('goes ahead at once when nothing is unsaved', () => {
    assert.equal(waitForAnswer('a.dc.html', 'h1', 'h0', 0), false);
    assert.equal(useFileChanged.getState().board, null);
  });

  it('waits for an answer while edits are unsaved, holding the artboard out of saves', () => {
    assert.equal(waitForAnswer('a.dc.html', 'h1', 'h0', 2), true);
    assert.equal(useFileChanged.getState().board, 'a.dc.html');
    assert.ok(awaitingAnswer('a.dc.html'));
    // A newer change while asking waits too, for the newest version.
    assert.equal(waitForAnswer('a.dc.html', 'h2', 'h0', 2), true);
    answerFileChanged('reload');
    assert.deepEqual(released, [['a.dc.html', 'h2']]);
    assert.equal(awaitingAnswer('a.dc.html'), false);
    assert.equal(useFileChanged.getState().board, null);
    // Applied again, it goes through with the answer.
    assert.equal(waitForAnswer('a.dc.html', 'h2', 'h0', 2), false);
    assert.equal(takeAnswer('a.dc.html'), 'reload');
    assert.equal(takeAnswer('a.dc.html'), undefined);
  });

  it('does not ask again about the version the answer took in', () => {
    waitForAnswer('a.dc.html', 'h1', 'h0', 1);
    answerFileChanged('keep');
    assert.equal(waitForAnswer('a.dc.html', 'h1', 'h0', 1), false);
    takeAnswer('a.dc.html');
    // A save sent before the merge comes back refused over the same version.
    assert.equal(waitForAnswer('a.dc.html', 'h1', 'h1', 1), false);
    assert.equal(useFileChanged.getState().board, null);
    // A newer version is a new question.
    assert.equal(waitForAnswer('a.dc.html', 'h2', 'h1', 1), true);
  });

  it('withdraws a superseded change without applying an old answer', () => {
    waitForAnswer('a.dc.html', 'new', 'old', 1);
    waitForAnswer('b.dc.html', 'new', 'old', 1);
    withdrawFileChange('a.dc.html');
    assert.equal(useFileChanged.getState().board, 'b.dc.html');
    assert.equal(awaitingAnswer('a.dc.html'), false);
    assert.deepEqual(released, []);
  });

  it('asks about one artboard at a time', () => {
    waitForAnswer('a.dc.html', 'h1', 'h0', 1);
    waitForAnswer('b.dc.html', 'h1', 'h0', 1);
    assert.equal(useFileChanged.getState().board, 'a.dc.html');
    answerFileChanged('keep');
    assert.equal(useFileChanged.getState().board, 'b.dc.html');
  });
});

describe('taking their version of an artboard', () => {
  const doc = () => useDocument.getState();
  const load = () => {
    doc().load({ title: 'T', readOnly: false, canvas: { text: '{}', hash: '1' }, boards: { 'a.dc.html': { text: '<p>A</p>', hash: 'a' } } });
    doc().editBoard('a.dc.html', { kind: 'source', text: '<p>Ours</p>' });
  };

  it('keeps our unsaved edits on top of theirs by default', () => {
    load();
    doc().remoteBoard('a.dc.html', '<p>Theirs</p>', 'b');
    assert.equal(doc().boards['a.dc.html']?.source, '<p>Ours</p>');
    assert.equal(doc().boards['a.dc.html']?.pending.length, 1);
  });

  it('replays typed words at their new location and undoes just that edit', () => {
    const file = (a: string, b: string) => '<x-dc><div><p>' + a + '</p><p>' + b + '</p></div></x-dc>';
    const before = file('first', 'second');
    const theirs = file('second', 'first');
    doc().load({ title: 'T', readOnly: false, canvas: { text: '{}', hash: '1' }, boards: { a: { text: before, hash: 'a' } } });
    doc().editBoard('a', { kind: 'text', target: { tid: 1, path: [0, 0] }, text: 'adjusted' });
    assert.equal(doc().remoteBoard('a', theirs, 'b'), 0);
    assert.equal(doc().boards.a?.source, file('second', 'adjusted'));
    doc().undoLast();
    assert.equal(doc().boards.a?.source, theirs);
    doc().redoLast();
    assert.equal(doc().boards.a?.source, file('second', 'adjusted'));
  });

  it('refuses to send a pending value to a control whose limits changed', () => {
    const board = (limit: number) => '<x-dc><p>Step</p></x-dc><script data-dc-script data-props=\'{"step":{"editor":"range","default":1,"max":' + limit + '}}\'></script>';
    doc().load({ title: 'T', readOnly: false, canvas: { text: '{}', hash: '1' }, boards: { a: { text: board(10), hash: 'a' } } });
    doc().editBoard('a', { kind: 'props', values: { step: 7 } });
    assert.equal(doc().remoteBoard('a', board(5), 'b'), 1);
    assert.equal(doc().boards.a?.source, board(5));
  });

  it('an acknowledgment only retires the edits that were actually sent', () => {
    load();
    const key = 'a.dc.html';
    const board = doc().boards[key]!;
    const sent = { canvas: null, deleted: [], boards: { [key]: { source: board.source!, pendingCount: 1, operations: board.pending } } };
    doc().undoLast();
    const revision = { kind: 'source' as const, text: '<p>Revised</p>' };
    doc().editBoard(key, revision);
    doc().acknowledge(sent, { [key]: 'landed' });
    const after = doc().boards[key]!;
    assert.deepEqual(after.pending, [revision]);
    assert.equal(after.saved, board.source);
    assert.equal(after.source, revision.text);
  });

  it('drops them when asked to discard', () => {
    load();
    doc().remoteBoard('a.dc.html', '<p>Theirs</p>', 'b', undefined, 'discard');
    assert.deepEqual(doc().boards['a.dc.html'], { source: '<p>Theirs</p>', saved: '<p>Theirs</p>', hash: 'b', pending: [] });
  });
});
