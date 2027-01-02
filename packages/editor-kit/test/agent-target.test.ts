/**
 * Choosing who gets a comment (`agent-target.ts`) and what the controller does with it: the artifact goes to the choice
 * before the comment is written, a failure leaves the draft, and what already waits is not sent twice.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it, test } from 'node:test';
import type { AgentTarget, AgentTargetOffer, AgentTargetResult, CommentsCapability, CommentThread, ShellAgentTarget } from '@openartifactsai/runtime';
import { agentTargetOf, applyAgentTarget, chooseAgentTarget, createComments, dropAgentTarget, followAgentTarget, openAgentAgain, openFreshAgent, queuedNote, renameMention, sentNotice, useAgentTargets, type CommentsAdapter } from '../src/index.ts';

const CODEX: AgentTarget = { pick: 'p1', kind: 'session', label: 'Fix the header', agentName: 'Codex', note: 'Codex takes the artifact.' } as AgentTarget;
const button = { getBoundingClientRect: () => ({ x: 1, y: 2, width: 30, height: 20 }) as DOMRect };

/** A Shell that answers `menu` and `apply` with what the test says, and writes down what it is asked. */
function fakeShell(calls: string[], offer: AgentTargetOffer | null = { choose: 'Choose a session', now: 'Claude Code' } as AgentTargetOffer) {
  const handlers = new Set<(target: AgentTarget | null) => void>();
  const shell = {
    offer,
    waiting: offer?.waiting ?? null,
    picks: { is: 'picked', target: CODEX } as AgentTargetResult,
    applies: { is: 'applied' } as AgentTargetResult,
    menu: async (_rect: unknown, pick?: string | null) => (calls.push(`menu ${pick ?? '-'}`), shell.picks),
    models: async () => ({ is: 'dismissed' }) as AgentTargetResult,
    apply: async (pick: string) => (calls.push(`apply ${pick}`), shell.applies),
    again: async () => (calls.push('again'), { is: 'applied' }) as AgentTargetResult,
    fresh: async () => (calls.push('fresh'), { is: 'failed', error: 'The computer is away.' }) as AgentTargetResult,
    onChange(handler: (target: AgentTarget | null) => void) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    changed(target: AgentTarget | null) {
      for (const handler of handlers) handler(target);
    },
  };
  return shell;
}
const follow = (shell: ReturnType<typeof fakeShell>) => followAgentTarget({ agentTarget: shell as unknown as ShellAgentTarget });

const thread = (id: string, agent?: string, last: 'person' | 'agent' = 'person', status = 'open'): CommentThread =>
  ({
    id,
    anchor: id,
    label: id,
    location: {},
    status,
    ...(agent ? { agent: { status: agent } } : {}),
    messages: [{ id: `${id}m`, author: { id: 'u', name: 'Ana', kind: last }, at: new Date(0).toISOString(), text: 'hi' }],
  }) as unknown as CommentThread;

async function started(calls: string[], threads: CommentThread[] = [], overrides: Partial<CommentsAdapter<string>> = {}) {
  const of = (id: string) => threads.find((t) => t.id === id) ?? thread(id);
  const comments = createComments<string>({ parse: (text) => text, serialize: (anchor) => anchor, label: (anchor) => anchor, canComment: () => true, canSendToAgent: () => true, ...overrides });
  await comments.start({
    list: async () => threads,
    create: async (input: { text: string }) => (calls.push(`create ${input.text}`), thread('new')),
    reply: async (id: string, text: string) => (calls.push(`reply ${id} ${text}`), of(id)),
    edit: async (id: string, message: string, text: string) => (calls.push(`edit ${message} ${text}`), of(id)),
    sendToAgent: async (id: string) => (calls.push(`send ${id}`), of(id)),
    onChange: () => () => {},
  } as unknown as CommentsCapability);
  return comments;
}

describe('choosing who gets a comment', () => {
  let calls: string[];
  let shell: ReturnType<typeof fakeShell>;
  beforeEach(() => {
    calls = [];
    shell = fakeShell(calls);
    follow(shell);
  });

  it('keeps a choice for its draft alone, and takes it back', async () => {
    await chooseAgentTarget('new', button);
    assert.equal(agentTargetOf('new'), CODEX);
    assert.equal(agentTargetOf('reply:a'), null);
    shell.picks = { is: 'dismissed' };
    await chooseAgentTarget('new', button);
    assert.equal(agentTargetOf('new'), CODEX, 'closing the menu changes nothing');
    shell.picks = { is: 'stay' };
    await chooseAgentTarget('new', button);
    assert.equal(agentTargetOf('new'), null);
    assert.deepEqual(calls, ['menu -', 'menu p1', 'menu p1']);
    assert.equal(useAgentTargets.getState().open, null);
  });

  it('has nothing to choose without the Shell’s offer, and forgets choices when the offer goes', async () => {
    await chooseAgentTarget('new', button);
    shell.offer = null;
    shell.changed(null);
    assert.equal(agentTargetOf('new'), null);
    assert.deepEqual(await chooseAgentTarget('new', button), { is: 'dismissed' });
    followAgentTarget(null);
    assert.equal(await applyAgentTarget('new'), null);
    assert.deepEqual(calls, ['menu -']);
  });

  it('says how to go on where there is nobody to choose: a site, to the owner', async () => {
    shell.offer = null;
    shell.waiting = { text: 'Claude isn’t listening now.', again: 'Open its session' };
    shell.changed(null);
    const { offer, waiting } = useAgentTargets.getState();
    assert.deepEqual([offer, waiting?.again], [null, 'Open its session']);
    assert.equal(await openAgentAgain(), null);
    assert.equal(await openFreshAgent(), 'The computer is away.');
    assert.deepEqual(calls, ['again', 'fresh']);
    shell.waiting = null;
    shell.changed(null);
    assert.equal(useAgentTargets.getState().waiting, null);
  });

  it('shows what a choice says later', async () => {
    await chooseAgentTarget('new', button);
    shell.changed({ ...CODEX, note: 'Now with a model.' });
    assert.equal(agentTargetOf('new')?.note, 'Now with a model.');
    shell.changed({ ...CODEX, pick: 'p9', note: 'Another one.' });
    assert.equal(agentTargetOf('new')?.note, 'Now with a model.');
  });

  it('hands the artifact on before the comment is written, and sends it once', async () => {
    const comments = await started(calls);
    comments.store.getState().setDraft('spot');
    await chooseAgentTarget('new', button);
    assert.equal(await comments.create('spot', 'look', { send: true }), true);
    assert.deepEqual(calls, ['menu -', 'apply p1', 'create look', 'send new']);
    assert.equal(agentTargetOf('new'), null);
  });

  it('writes nothing and keeps the draft when the choice cannot take it', async () => {
    const comments = await started(calls);
    comments.store.getState().setDraft('spot');
    comments.store.getState().setDraftText('look');
    await chooseAgentTarget('new', button);
    shell.applies = { is: 'failed', error: 'Codex did not start.' };
    assert.equal(await comments.create('spot', 'look', { send: true }), false);
    assert.deepEqual(calls, ['menu -', 'apply p1']);
    assert.equal(comments.store.getState().draftText, 'look');
    assert.equal(comments.store.getState().writing.length, 0);
    assert.equal(useAgentTargets.getState().failed.new, 'Codex did not start.');
    assert.equal(agentTargetOf('new'), CODEX, 'the choice stays to try again');
    shell.applies = { is: 'applied' };
    assert.equal(await comments.create('spot', 'look', { send: true }), true);
    assert.equal(useAgentTargets.getState().failed.new, undefined);
  });

  it('leaves the artifact where it is for a comment that is only posted', async () => {
    const comments = await started(calls, [thread('a')]);
    await chooseAgentTarget('reply:a', button);
    assert.equal(await comments.reply('a', 'just a note', { send: false }), true);
    assert.deepEqual(calls, ['menu -', 'reply a just a note']);
  });

  it('passes a thread on without words, but not one that still waits', async () => {
    const comments = await started(calls, [thread('a', 'delivered'), thread('b', 'pending'), thread('c', undefined, 'person', 'resolved')]);
    assert.equal(await comments.reply('a', '', { send: true }), false, 'an empty reply goes nowhere without a choice');
    for (const id of ['a', 'b', 'c']) {
      await chooseAgentTarget(`reply:${id}`, button);
      assert.equal(await comments.reply(id, ' ', { send: true }), id !== 'c');
    }
    assert.deepEqual(calls, ['menu -', 'apply p1', 'send a', 'menu -', 'apply p1', 'menu -']);
  });

  it('takes an edit and its thread to the choice', async () => {
    const comments = await started(calls, [thread('a')], { canEdit: () => true });
    await chooseAgentTarget('edit:am', button);
    assert.equal(await comments.edit('a', 'am', 'better', { send: true }), true);
    assert.deepEqual(calls, ['menu -', 'apply p1', 'edit am better', 'send a']);
  });

  it('sends all with what the session before was handed and did not answer', async () => {
    const comments = await started(calls, [thread('a', 'delivered'), thread('b', 'pending'), thread('c', 'delivered', 'agent'), thread('d', 'delivered', 'person', 'resolved'), thread('e')]);
    await comments.sendAllToAgent();
    const usual = calls.splice(0);
    assert.ok(!usual.includes('send a'), 'the same session has it');
    await chooseAgentTarget('all', button);
    await comments.sendAllToAgent();
    assert.deepEqual(calls, ['menu -', 'apply p1', 'send a', 'send e']);
  });

  it('forgets the choice of a draft that is dropped', async () => {
    const comments = await started(calls, [thread('a')]);
    comments.store.getState().setDraft('spot');
    await chooseAgentTarget('new', button);
    comments.store.getState().setDraft(null);
    assert.equal(agentTargetOf('new'), null);

    comments.store.getState().setActive('a');
    await chooseAgentTarget('reply:a', button);
    comments.store.getState().setActive(null);
    assert.equal(agentTargetOf('reply:a'), null, 'a reply box closed empty');
    comments.store.getState().setActive('a');
    comments.store.getState().setReply('a', { text: 'half a thought', send: true });
    await chooseAgentTarget('reply:a', button);
    comments.store.getState().setActive(null);
    assert.equal(agentTargetOf('reply:a'), CODEX, 'one with words keeps it with them');
    dropAgentTarget('reply:a');

    comments.store.getState().setEditing({ id: 'a', message: 'am', send: false } as never);
    await chooseAgentTarget('edit:am', button);
    comments.store.getState().setEditing(null);
    assert.equal(agentTargetOf('edit:am'), null);
  });
});

describe('renaming the agent in a comment', () => {
  it('changes the agent’s own mention and nothing like it', () => {
    assert.equal(renameMention('@Claude Code fix this, @Claude Codex', 'Claude Code', 'Codex'), '@Codex fix this, @Claude Codex');
    assert.equal(renameMention('mail claude@Claude', 'Kimi', 'Codex'), 'mail claude@Claude');
    assert.equal(renameMention('@豆包帮我改', '豆包', 'Codex'), '@Codex帮我改');
    assert.equal(renameMention('@A$1 hi', 'A$1', '$&'), '@$& hi');
    assert.equal(renameMention('@Codex hi', 'Codex', 'Codex'), '@Codex hi');
  });
});

test('a session the Shell already names has the artifact, though the status still says that nobody does', () => {
  const late = { name: 'Agent', unowned: true };
  const stop = follow(fakeShell([], { choose: 'Choose a session', waiting: { text: 'Codex is open.', other: 'Choose another' } }));
  assert.match(queuedNote(late), /Ask Agent/);
  assert.notEqual(sentNotice('Agent', true, undefined, true).title, 'Sent to Agent');
  stop();
  const taken = follow(fakeShell([], { choose: 'Choose a session', now: 'Codex · Ferry times' }));
  assert.equal(queuedNote(late), 'Waiting for the agent');
  assert.deepEqual(sentNotice('Agent', true, undefined, true), { title: 'Sent to Agent' });
  taken();
});
