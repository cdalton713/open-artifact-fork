/**
 * A checked move (a pin the person dragged) tells the host where the thread was; when the host refuses it, the
 * controller says so and reads the threads again, so the pin shows where the thread is now.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommentMoveOptions, CommentsCapability, CommentThread, JsonRecord } from '@openartifactsai/runtime';
import { createComments, type CommentsAdapter } from '../src/index.ts';

const thread = (id: string, anchor: string): CommentThread => ({
  id,
  anchor,
  label: anchor,
  location: {},
  status: 'open',
  messages: [{ id: `${id}m`, author: { kind: 'person', name: 'Ana' }, at: new Date(0).toISOString(), text: 'hi' }],
});

/** A host holding the threads in `now`; `refuse` makes the next move fail as a conflict would. */
function host(now: CommentThread[]) {
  const moves: { anchor: string; options?: CommentMoveOptions }[] = [];
  let refuse = false;
  const capability: CommentsCapability = {
    list: async () => now,
    create: async (input) => thread('new', input.anchor),
    reply: async (id) => thread(id, 'x'),
    edit: async (id) => thread(id, 'x'),
    react: async (id) => thread(id, 'x'),
    setResolved: async (id) => thread(id, 'x'),
    move: async (id: string, anchor: string, _location?: JsonRecord, options?: CommentMoveOptions) => {
      moves.push(options === undefined ? { anchor } : { anchor, options });
      if (refuse) throw new Error('This comment changed before it could be moved.');
      return thread(id, anchor);
    },
    remove: async () => undefined,
    sendToAgent: async (id) => thread(id, 'x'),
    onChange: () => () => undefined,
  };
  return {
    capability,
    moves,
    refuseNext: (threads: CommentThread[]) => {
      refuse = true;
      now = threads;
    },
  };
}

function adapter(notes: string[]): CommentsAdapter<string> {
  return {
    parse: (text) => text,
    serialize: (anchor) => anchor,
    label: (anchor) => `on ${anchor}`,
    canComment: () => true,
    canSendToAgent: () => true,
    notify: (message) => void notes.push(`${message.title}: ${message.description ?? ''}`),
  };
}

describe('moving a comment by its pin', () => {
  it('names where the thread was only when the move is checked', async () => {
    const fake = host([thread('t1', 'a')]);
    const comments = createComments(adapter([]));
    await comments.start(fake.capability);
    await comments.move('t1', 'b', { checked: true });
    await comments.move('t1', 'c');
    assert.deepEqual(fake.moves, [{ anchor: 'b', options: { from: 'a' } }, { anchor: 'c' }]);
    assert.equal(comments.store.getState().threads[0]?.anchor, 'c');
  });

  it('reads the threads again when the host refuses a checked move', async () => {
    const fake = host([thread('t1', 'a')]);
    const notes: string[] = [];
    const comments = createComments(adapter(notes));
    await comments.start(fake.capability);
    fake.refuseNext([thread('t1', 'moved by someone else')]);
    await comments.move('t1', 'b', { checked: true });
    assert.equal(comments.store.getState().threads[0]?.anchor, 'moved by someone else');
    assert.match(notes.join('\n'), /changed before it could be moved/);
  });
});
