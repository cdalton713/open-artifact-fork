import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { emptyCanvas } from '@openartifactsai/design-core';
import { clearedNotice } from '../src/lib/cleared-notice.ts';
import type { BoardOp } from '../src/lib/ops.ts';
import { createHistoryRebase, forgetBoard } from '../src/lib/rebase-history.ts';
import type { BoardHistory, ClearedBoard, FilesHistory, HistoryEntry } from '../src/lib/undo-steps.ts';
import { canTakeStep, unsavedEdits, useDocument } from '../src/state/document.ts';

const board = (template: string): string =>
  `<!DOCTYPE html>\n<html>\n<head></head>\n<body>\n<x-dc>\n${template}\n</x-dc>\n<script type="text/x-dc" data-dc-script>\nclass Component extends DCLogic {}\n</script>\n</body>\n</html>\n`;

const change = (path: string, before: string, after: string): BoardHistory =>
  ({ scope: 'board', path, before: { source: before, pending: [] }, after: { source: after, pending: [] } });

const outside = (...paths: string[]): ClearedBoard[] => paths.map((path) => ({ path, why: 'outside' }));
const notice = (cleared: ClearedBoard[]): FilesHistory => ({ scope: 'files', canvas: null, changes: [], cleared });

describe('undo steps over a change made elsewhere', () => {
  const page = (title: string, body: string): string => board(`<h1>${title}</h1><p>${body}</p>`);
  const rebase = createHistoryRebase();

  it('takes back only my change, step by step', () => {
    const list = [change('a', page('0', 'x'), page('1', 'x')), change('a', page('1', 'x'), page('2', 'x'))];
    assert.deepEqual(rebase(list, 'undo', { path: 'a', from: page('2', 'x'), to: page('2', 'theirs') }), [
      change('a', page('0', 'theirs'), page('1', 'theirs')),
      change('a', page('1', 'theirs'), page('2', 'theirs')),
    ]);
  });

  it('carries redo steps the same way', () => {
    // The step to make again next is the last one.
    const list = [change('a', page('1', 'x'), page('2', 'x')), change('a', page('0', 'x'), page('1', 'x'))];
    assert.deepEqual(rebase(list, 'redo', { path: 'a', from: page('0', 'x'), to: page('0', 'theirs') }), [
      change('a', page('1', 'theirs'), page('2', 'theirs')),
      change('a', page('0', 'theirs'), page('1', 'theirs')),
    ]);
  });

  it('leaves out a step they had made too', () => {
    const list = [change('a', page('0', 'x'), page('0', 'y')), change('a', page('0', 'y'), page('1', 'y'))];
    // They took my first change back.
    assert.deepEqual(rebase(list, 'undo', { path: 'a', from: page('1', 'y'), to: page('1', 'y').replace('<h1>', '<h1 id="t">') }).length, 2);
    const same = [change('a', page('0', 'x'), page('1', 'x'))];
    assert.deepEqual(rebase(same, 'undo', { path: 'a', from: page('1', 'x'), to: page('0', 'x') }), []);
  });

  it('carries a step that added an element', () => {
    const [none, one] = ['<h1>T</h1>\n<p>x</p>', '<h1>T</h1>\n<p>x</p>\n<b>n</b>'];
    const list = [change('a', board('<h1>S</h1>\n<p>x</p>'), board(none)), change('a', board(none), board(one))];
    assert.deepEqual(rebase(list, 'undo', { path: 'a', from: board(one), to: board(one.replace('T', 'Theirs')) }), [
      change('a', board('<h1>S</h1>\n<p>x</p>'), board('<h1>Theirs</h1>\n<p>x</p>')),
      change('a', board('<h1>Theirs</h1>\n<p>x</p>'), board('<h1>Theirs</h1>\n<p>x</p>\n<b>n</b>')),
    ]);
  });

  it('stops at the first step that can’t be merged, keeps the newer ones and says so once', () => {
    const list = [
      change('a', 'not a board', page('0', 'x')),
      change('b', 'B', 'B2'),
      change('a', '<', 'not a board'),
      change('a', 'not a board', page('1', 'x')),
      change('a', page('1', 'x'), page('2', 'x')),
    ];
    assert.deepEqual(rebase(list, 'undo', { path: 'a', from: page('2', 'x'), to: page('2', 'theirs') }), [
      notice(outside('a')),
      change('b', 'B', 'B2'),
      notice(outside('a')),
      change('a', page('1', 'theirs'), page('2', 'theirs')),
    ]);
  });

  it('gives up on older steps once merging added elements takes too long', () => {
    let clock = 0;
    const slow = createHistoryRebase(() => (clock += 300));
    const versions = ['<h1>T</h1>', '<h1>T</h1><p>1</p>', '<h1>T</h1><p>1</p><b>2</b>', '<h1>T</h1><p>1</p><b>2</b><i>3</i>'].map(board);
    const list = versions.slice(1).map((after, index) => change('a', versions[index]!, after));
    const carried = slow(list, 'undo', { path: 'a', from: versions[3]!, to: versions[3]!.replace('>T<', '>Theirs<') });
    assert.deepEqual(carried[0], notice(outside('a')));
    assert.equal(carried.at(-1)!.scope, 'board');
  });

  it('leaves other artboards, and a list that never touched this one, as they are', () => {
    const list = [change('b', 'B', 'B2')];
    assert.equal(rebase(list, 'undo', { path: 'a', from: 'A', to: 'A2' }), list);
    const both: HistoryEntry[] = [{ scope: 'boards', changes: [change('a', page('0', 'x'), page('1', 'x')), change('b', 'B', 'B2')] }];
    const [entry] = rebase(both, 'undo', { path: 'a', from: page('1', 'x'), to: page('1', 'theirs') });
    assert.ok(entry?.scope === 'boards');
    assert.equal(entry.changes[0]!.before.source, page('0', 'theirs'));
    assert.equal(entry.changes[1], both[0]!.scope === 'boards' && both[0]!.changes[1]);
  });
});

describe('a step that moved content', () => {
  const canvas = { before: emptyCanvas(), after: emptyCanvas() };
  const step = (into: string | null): FilesHistory => ({ scope: 'files', canvas, changes: [change('from', '1', '2'), change('to', '1', '2')], moves: { into } });
  const kept = (entry: HistoryEntry | undefined): unknown => entry?.scope === 'files' && [Boolean(entry.canvas), entry.changes.map(({ path }) => path), entry.cleared];

  it('keeps only the half that brings the content back', () => {
    assert.deepEqual(kept(forgetBoard([step('to')], 'undo', 'to')[0]), [true, ['from'], outside('to')]);
    assert.deepEqual(kept(forgetBoard([step('to')], 'undo', 'from')[0]), [true, [], [...outside('from'), { path: 'to', why: 'lost' }]]);
    assert.deepEqual(kept(forgetBoard([step('to')], 'redo', 'from')[0]), [false, ['to'], outside('from')]);
    assert.deepEqual(kept(forgetBoard([step('to')], 'redo', 'to')[0]), [false, [], [...outside('to'), { path: 'from', why: 'lost' }]]);
  });

  it('goes whole when the content became an artboard of its own', () => {
    for (const direction of ['undo', 'redo'] as const) {
      assert.deepEqual(kept(forgetBoard([step(null)], direction, 'from')[0]), [false, [], [...outside('from'), { path: 'to', why: 'lost' }]]);
    }
  });
});

describe('the document over a change made elsewhere', () => {
  const doc = useDocument.getState;
  const page = (title: string, body: string): string => board(`<h1>${title}</h1><p>${body}</p>`);
  const words = (at: number, value: string): BoardOp => ({ kind: 'text', target: { tid: at, path: [at] }, text: value });
  const saved = (path = 'a', hash = 'mine'): void => {
    const { source, pending } = doc().boards[path]!;
    doc().acknowledge({ canvas: null, boards: { [path]: { source: source!, pendingCount: pending.length } }, deleted: [] }, { [path]: hash });
  };
  const source = (path = 'a'): string | null => doc().boards[path]!.source;

  beforeEach(() => {
    doc().load({ title: 'T', readOnly: false, canvas: { text: '{}', hash: '1' }, boards: { a: { text: page('0', 'x'), hash: 'a' }, b: { text: page('b', 'x'), hash: 'b' } } });
    useDocument.setState({ undo: [], redo: [] });
  });

  it('undoes and redoes my change and keeps theirs, saved or not', () => {
    for (const save of [true, false]) {
      doc().load({ title: 'T', readOnly: false, canvas: { text: '{}', hash: '1' }, boards: { a: { text: page('0', 'x'), hash: 'a' } } });
      useDocument.setState({ undo: [], redo: [] });
      assert.ok(doc().editBoard('a', words(0, '1')));
      if (save) saved();
      doc().remoteBoard('a', page(save ? '1' : '0', 'theirs'), 'z');
      assert.equal(source(), page('1', 'theirs'));
      doc().undoLast();
      assert.equal(source(), page('0', 'theirs'));
      // Another change of theirs before the undo is saved: it is not lost, nor is the undo.
      doc().remoteBoard('a', page(save ? '1' : '0', 'later'), 'y');
      assert.equal(source(), page('0', 'later'));
      doc().redoLast();
      assert.equal(source(), page('1', 'later'));
    }
  });

  it('counts an undo that is not saved yet as an unsaved change', () => {
    assert.ok(doc().editBoard('a', words(0, '1')));
    assert.equal(unsavedEdits(doc().boards.a!), 1);
    saved();
    assert.equal(unsavedEdits(doc().boards.a!), 0);
    doc().undoLast();
    assert.equal(unsavedEdits(doc().boards.a!), 1);
  });

  it('does not apply operations again that a save and an undo made stale', () => {
    assert.ok(doc().editBoard('a', words(0, '1')));
    doc().undoLast();
    doc().redoLast();
    saved();
    doc().undoLast();
    doc().remoteBoard('a', page('1', 'theirs'), 'z');
    assert.equal(source(), page('0', 'theirs'));
  });

  it('takes theirs, and hands back mine, when an undo can’t be put on it', () => {
    doc().editBoard('a', { kind: 'source', text: 'mine' });
    saved();
    doc().undoLast();
    const lost: BoardOp[][] = [];
    assert.equal(doc().remoteBoard('a', 'theirs', 'z', (ops) => lost.push(ops)), 1);
    assert.equal(source(), 'theirs');
    assert.deepEqual(lost, [[{ kind: 'source', text: page('0', 'x') }]]);
  });

  it('leaves the steps alone when the change is my own save coming back', () => {
    assert.ok(doc().editBoard('a', words(0, '1')));
    const { undo } = doc();
    doc().remoteBoard('a', page('1', 'x'), 'mine');
    assert.equal(doc().undo, undo);
  });

  it('says once that older changes can’t be taken back, and keeps the newer ones', () => {
    doc().editBoard('a', { kind: 'source', text: page('1', 'x').replace('DCLogic {}', 'DCLogic { a = 1 }') });
    assert.ok(doc().editBoard('a', words(0, '2')));
    saved();
    doc().remoteBoard('a', source()!.replace('a = 1', 'a = 2'), 'z');
    doc().undoLast();
    assert.match(source()!, /<h1>1<\/h1>[^]*a = 2/);
    assert.equal(canTakeStep(doc(), 'undo'), true);
    const before = source();
    const told = doc().undoLast();
    assert.ok(told?.scope === 'files');
    assert.deepEqual(told.cleared, outside('a'));
    assert.equal(source(), before);
    assert.equal(doc().undo.length, 0);
    assert.equal(doc().redo.length, 1);
    assert.equal(canTakeStep(doc(), 'undo'), false);
  });

  it('takes back what is left of a step, and does not say it again on redo', () => {
    doc().transact(() => {
      doc().editBoard('a', { kind: 'source', text: 'mine' });
      doc().editBoard('b', words(0, 'b2'));
    });
    saved();
    doc().remoteBoard('a', 'theirs', 'z');
    const entry = doc().undoLast();
    assert.ok(entry?.scope === 'files');
    assert.deepEqual(entry.cleared, outside('a'));
    assert.deepEqual([source('a'), source('b')], ['theirs', page('b', 'x')]);
    const again = doc().redoLast();
    assert.ok(again?.scope === 'files');
    assert.equal(again.cleared, undefined);
    assert.deepEqual([source('a'), source('b')], ['theirs', page('b2', 'x')]);
  });

  it('forgets the steps when the person takes the new version instead', () => {
    assert.ok(doc().editBoard('a', words(0, '1')));
    doc().remoteBoard('a', page('0', 'theirs'), 'z', undefined, 'discard');
    assert.equal(source(), page('0', 'theirs'));
    assert.deepEqual(doc().undo, [notice(outside('a'))]);
  });
});

describe('what undo says it can’t take back', () => {
  const titleOf = (path: string): string => path.toUpperCase();
  const lost = (path: string): ClearedBoard => ({ path, why: 'lost' });

  it('names one artboard, counts more, and puts both reasons in one', () => {
    assert.equal(clearedNotice([], 'undo', titleOf), null);
    assert.deepEqual(clearedNotice(outside('a'), 'undo', titleOf), {
      title: 'A was edited elsewhere, so your earlier changes to it can’t be undone.',
      spoken: 'A was edited elsewhere, so your earlier changes to it can’t be undone.',
    });
    assert.equal(clearedNotice(outside('a', 'b'), 'redo', titleOf)?.title, '2 artboards were edited elsewhere, so changes you undid in them can’t be redone.');
    assert.deepEqual(clearedNotice([...outside('a'), lost('b')], 'undo', titleOf), {
      title: 'A was edited elsewhere, so your earlier changes to it can’t be undone.',
      description: 'Some earlier changes to B can’t be undone.',
      spoken: 'Some earlier changes to 2 artboards can’t be undone.',
    });
    assert.equal(clearedNotice([lost('a')], 'redo', titleOf)?.spoken, 'Some changes you undid in A can’t be redone.');
  });
});
