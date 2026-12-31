import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommentMessage, CommentThread } from '@openartifactsai/runtime';
import { CommentOutbox, type OutboxEntry, type OutboxItem, type Sent, memoryOutboxStore } from '../src/comments/outbox.ts';
import { alreadySaying, landed, openAgain, takingBack } from '../src/comments/posting.ts';
import { type ThreadAct, seenWith, standing, withAct } from '../src/comments/thread-acts.ts';
import { Backoff } from '../src/sync/backoff.ts';

const until = async (done: () => boolean): Promise<void> => {
  for (let tries = 0; !done(); tries++) {
    if (tries > 400) throw new Error('it never came about');
    await new Promise(next => setTimeout(next, 5));
  }
};
const failed = () => new TypeError('fetch failed');
const reply = (text: string) => ({ kind: 'reply' as const, threadId: 't1', text });

describe('comments waiting for the connection', () => {
  const started = async (send: (entry: OutboxEntry) => Promise<Sent | void>, store = memoryOutboxStore(), scope = 'doc|me', refused?: (entry: OutboxEntry) => void) => {
    const seen: string[][] = [];
    const outbox = new CommentOutbox({ store, backoff: new Backoff(5, 20, () => 1) });
    await outbox.start({ scope: () => scope, send, ...(refused ? { refused } : {}), waiting: (_count, entries) => seen.push(entries.map(entry => (entry.kind === 'create' ? entry.input.text : entry.text))) });
    return { outbox, seen, store };
  };

  it('are told one by one as they are kept and as they go', async () => {
    let down = true;
    const { outbox, seen } = await started(async () => {
      if (down) throw failed();
    }, undefined, 'doc|told');
    await outbox.keep(reply('one'));
    await outbox.keep(reply('two'));
    assert.deepEqual(seen.at(-1), ['one', 'two']);
    down = false;
    await until(() => seen.at(-1)!.length === 0);
    assert.ok(seen.some(entries => entries.length === 1 && entries[0] === 'two'));
  });

  it('keep whom the person chose to send them to', async () => {
    const target = { pick: 'p1', kind: 'session' as const, agentName: 'Codex', label: 'Codex · api', note: 'It goes to that session.' };
    const sent: OutboxEntry[] = [];
    let down = true;
    const { outbox } = await started(async entry => {
      if (down) throw failed();
      sent.push(entry);
    }, undefined, 'doc|target');
    await outbox.keep({ ...reply('look at this'), target });
    down = false;
    await until(() => sent.length === 1);
    assert.deepEqual(sent[0]!.target, target);
  });

  it('are let go before what follows posting them, so closing the page then doesn’t post them again', async () => {
    const store = memoryOutboxStore();
    let left = -1;
    const { outbox } = await started(async () => ({
      after: async () => {
        left = (await store.load('doc|after')).length;
        throw new Error('the agent could not be reached');
      },
    }), store, 'doc|after');
    await outbox.keep(reply('one'));
    await until(() => left !== -1);
    assert.equal(left, 0);
    await outbox.flush();
    assert.equal((await store.load('doc|after')).length, 0);
  });

  it('can be taken back until they go', async () => {
    const sent: string[] = [];
    let down = true;
    const { outbox, seen } = await started(async entry => {
      if (down) throw failed();
      sent.push(entry.kind === 'create' ? entry.input.text : entry.text);
    }, undefined, 'doc|back');
    const kept = await outbox.keep(reply('never mind'));
    await outbox.keep(reply('this one'));
    await outbox.drop(kept!.id);
    assert.deepEqual(seen.at(-1), ['this one']);
    down = false;
    outbox.retryNow();
    await until(() => sent.length === 1);
    assert.deepEqual(sent, ['this one']);
  });

  describe('taken back', () => {
    const undo: OutboxItem = { kind: 'act', threadId: 't1', text: '', act: { does: 'delete', message: 'm3', seen: { m3: 'never mind' } } };
    const didOf = (entry: OutboxEntry) => (entry.kind === 'act' ? entry.act.does : entry.gone ? 'look' : 'post');

    it('while on their way, are deleted once they landed, and nothing follows', async () => {
      let answer = () => {};
      const did: string[] = [];
      const { outbox, seen } = await started(async entry => {
        did.push(didOf(entry));
        if (entry.kind === 'act') return;
        await new Promise<void>(next => (answer = next));
        return { shown: () => did.push('shown'), after: async () => void did.push('sent on'), undo };
      }, undefined, 'doc|way');
      const kept = await outbox.keep(reply('never mind'));
      await until(() => did.length === 1);
      assert.equal(await outbox.drop(kept!.id), true);
      assert.deepEqual(seen.at(-1), [], 'they are gone from the page at once');
      assert.equal(await outbox.drop(kept!.id), false);
      answer();
      await until(() => did.includes('delete'));
      await outbox.flush();
      assert.deepEqual(did, ['post', 'delete']);
    });

    it('after a try nobody answered, are looked for, and deleted when they are there', async () => {
      const store = memoryOutboxStore();
      for (const there of [true, false]) {
        const did: string[] = [];
        let down = true;
        const { outbox } = await started(async entry => {
          if (down) throw failed();
          did.push(didOf(entry));
          return entry.gone && there ? { undo } : undefined;
        }, store, `doc|lost ${there}`);
        const kept = await outbox.keep(reply('never mind'), true);
        await outbox.drop(kept!.id);
        assert.equal((await store.load(`doc|lost ${there}`)).length, 1, 'kept until the server answers, also over a closed page');
        down = false;
        await until(() => did.includes(there ? 'delete' : 'look'));
        await outbox.flush();
        assert.deepEqual(did, there ? ['look', 'delete'] : ['look']);
        assert.equal((await store.load(`doc|lost ${there}`)).length, 0);
      }
    });

    it('say when they could not be deleted, and nothing when they were refused in the first place', async () => {
      const told: string[] = [];
      const { outbox } = await started(async entry => {
        if (entry.kind === 'act' || entry.gone) throw new Error('no');
        await outbox.drop(entry.id);
        if (entry.kind === 'reply' && entry.text === 'refused') throw new Error('no');
        return { undo };
      }, undefined, 'doc|told so', entry => told.push(didOf(entry)));
      await outbox.keep(reply('never mind'));
      await until(() => told.length === 1);
      assert.deepEqual(told, ['delete']);
      await outbox.keep(reply('refused'));
      await outbox.flush();
      assert.deepEqual(told, ['delete']);
    });
  });

  it('say how often they were tried', async () => {
    const tries: Array<number | undefined> = [];
    const { outbox } = await started(async entry => {
      tries.push(entry.tries);
      if (tries.length % 2) throw failed();
    }, undefined, 'doc|tries');
    await outbox.keep(reply('cut off'));
    await until(() => tries.length === 2);
    await outbox.keep(reply('sent without an answer'), true);
    await until(() => tries.length === 4);
    assert.deepEqual(tries, [1, 2, 2, 3]);
  });

  it('go out once when two windows keep the same ones', async () => {
    const store = memoryOutboxStore();
    const sent: string[] = [];
    let down = true;
    const send = async (entry: OutboxEntry) => {
      if (down) throw failed();
      await new Promise(next => setTimeout(next, 10));
      sent.push(entry.id);
    };
    const [one, two] = [await started(send, store, 'doc|both'), await started(send, store, 'doc|both')];
    await one.outbox.keep(reply('one'));
    await two.outbox.keep(reply('two'));
    down = false;
    one.outbox.retryNow();
    two.outbox.retryNow();
    await until(() => sent.length >= 2);
    await new Promise(next => setTimeout(next, 60));
    assert.equal(sent.length, 2);
    assert.equal(new Set(sent).size, 2);
  });
});

const me = { kind: 'person' as const, name: 'Mina' };
const ana = { kind: 'person' as const, name: 'Ana' };
const said = (id: string, author: CommentMessage['author'], text: string): CommentMessage => ({ id, author, text, at: '2026-05-04T10:00:00.000Z' });

describe('a comment that may have landed', () => {
  const threadOf = (id: string, ...messages: CommentMessage[]): CommentThread => ({ id, anchor: '{}', label: 'nine crates', location: {}, status: 'open', messages });
  const threads = [threadOf('t1', said('m1', me, 'Is nine right?'), said('m2', ana, 'Yes'), said('m3', me, 'Yes')), threadOf('t2', said('m4', ana, 'Is nine right?'))];
  const made = (text: string, known?: string[]) => ({ kind: 'create' as const, input: { anchor: '{}', label: 'nine crates', text }, ...(known ? { known } : {}) });

  it('is found by its words, which it alone of the person’s says', () => {
    assert.equal(landed(made('Is nine right?'), threads, 'Mina')?.message.id, 'm1');
    assert.equal(landed(made('Is nine right?', ['m1']), threads, 'Mina'), null, 'said before it was written');
    assert.equal(landed(made('Is nine right?'), threads, 'Bo'), null, 'nobody else’s');
    assert.equal(landed(made('Yes'), threads, 'Mina'), null, 'a reply starts no thread');
    assert.equal(landed(made('Is nine right?'), [{ ...threads[0]!, label: 'nine carts' }], 'Mina'), null, 'on other words');
    assert.equal(landed(made('Is nine right?'), threads, 'Mina', new Set(['m1'])), null, 'one that waited beside it became that');
    assert.equal(landed({ kind: 'reply', threadId: 't1', text: 'Yes' }, threads, 'Mina')?.message.id, 'm3');
    assert.equal(landed({ kind: 'reply', threadId: 't2', text: 'Yes' }, threads, 'Mina'), null);
    assert.deepEqual(alreadySaying(threads, 'Yes', 'Mina'), ['m3']);
  });

  it('is found where it said that it is about an earlier version', () => {
    const later = [threadOf('t3', said('m5', me, '> Written about an earlier version of this text\n\nIs nine right?'))];
    assert.equal(landed(made('Is nine right?'), later, 'Mina')?.message.id, 'm5');
  });

  it('is deleted alone when it is a reply, with its thread when it starts one that nobody wrote in', () => {
    const actOf = (item: OutboxItem) => (item.kind === 'act' ? item.act : null);
    const one = actOf(takingBack('reply', { thread: threads[0]!, message: threads[0]!.messages[2]! }))!;
    assert.deepEqual(withAct(threads[0]!, one, '', me, '')?.messages.map(message => message.id), ['m1', 'm2']);
    const root = actOf(takingBack('create', { thread: threads[0]!, message: threads[0]!.messages[0]! }))!;
    assert.equal(standing(root, '', threads[0], 'Mina'), 'overtaken');
    assert.equal(standing(root, '', threadOf('t1', said('m1', me, 'Is nine right?')), 'Mina'), 'stands');
  });
});

describe('a reply to a resolved thread', () => {
  const thread: CommentThread = { id: 't1', anchor: '{}', label: 'nine crates', location: {}, status: 'resolved', messages: [said('m1', me, 'Is nine right?')] };
  const open: CommentThread = { ...thread, status: 'open' };
  const run = async (from: CommentThread, opened: () => Promise<CommentThread>, keeps = true) => {
    const did: string[] = [];
    const result = await openAgain(from, {
      open: () => (did.push('open'), opened()),
      keep: async () => (did.push('keep'), keeps),
      refused: () => void did.push('refused'),
    });
    return { did, status: result?.status ?? null };
  };

  it('opens it in a step of its own, which waits alone when the connection breaks', async () => {
    assert.deepEqual(await run(open, async () => open), { did: [], status: 'open' });
    assert.deepEqual(await run(thread, async () => open), { did: ['open'], status: 'open' });
    assert.deepEqual(await run(thread, () => Promise.reject(failed())), { did: ['open', 'keep'], status: null });
  });

  it('goes on in a thread that could not be opened', async () => {
    assert.deepEqual(await run(thread, () => Promise.reject(new Error('not yours'))), { did: ['open', 'refused'], status: 'resolved' });
    assert.deepEqual(await run(thread, () => Promise.reject(failed()), false), { did: ['open', 'keep', 'refused'], status: 'resolved' });
  });
});

describe('what was done to a thread while the server could not be reached', () => {
  const thread: CommentThread = { id: 't1', anchor: '{}', label: 'nine crates', location: {}, status: 'open', messages: [said('m1', me, 'Is nine right?'), said('m2', ana, 'I think so.')] };
  const plus = (message: CommentMessage): CommentThread => ({ ...thread, messages: [...thread.messages, message] });
  const edit: ThreadAct = { does: 'edit', message: 'm1', was: 'Is nine right?' };
  const done = (act: ThreadAct, text = '') => withAct(thread, act, text, me, '2026-05-04T11:00:00.000Z')!;

  it('shows at once', () => {
    assert.equal(done(edit, 'Is ten right?').messages[0]!.text, 'Is ten right?');
    assert.ok(done(edit, 'Is ten right?').messages[0]!.editedAt);
    assert.deepEqual(done({ does: 'delete', message: 'm1', seen: {} }).messages.map(message => message.id), ['m2']);
    assert.equal(withAct(thread, { does: 'delete', seen: {} }, '', me, ''), null);
    assert.equal(done({ does: 'resolve', resolved: true, seen: [] }).status, 'resolved');
    const liked = done({ does: 'react', message: 'm2', emoji: '👍', on: true });
    assert.deepEqual(liked.messages[1]!.reactions, [{ emoji: '👍', authors: [me] }]);
    assert.deepEqual(withAct(liked, { does: 'react', message: 'm2', emoji: '👍', on: false }, '', me, '')!.messages[1]!.reactions, []);
  });

  it('puts an edit in unless the comment reads differently now, or is gone', () => {
    assert.equal(standing(edit, 'Is ten right?', thread, me.name), 'stands');
    assert.equal(standing(edit, 'Is ten right?', done(edit, 'Is ten right?'), me.name), 'done');
    assert.equal(standing(edit, 'Is ten right?', done(edit, 'Is eight right?'), me.name), 'overtaken');
    assert.equal(standing(edit, 'Is ten right?', undefined, me.name), 'overtaken');
  });

  it('deletes only what the person saw', () => {
    const whole: ThreadAct = { does: 'delete', seen: seenWith(thread) };
    assert.equal(standing(whole, '', thread, me.name), 'stands');
    assert.equal(standing(whole, '', undefined, me.name), 'done');
    assert.equal(standing(whole, '', plus(said('m3', ana, 'Wait, it is ten.')), me.name), 'overtaken');
    assert.equal(standing(whole, '', plus(said('m3', me, 'My own reply.')), me.name), 'stands');
    const one: ThreadAct = { does: 'delete', message: 'm1', seen: seenWith(thread, 'm1') };
    assert.equal(standing(one, '', plus(said('m3', ana, 'Wait, it is ten.')), me.name), 'stands');
    assert.equal(standing(one, '', done(edit, 'Is ten right?'), me.name), 'overtaken');
  });

  it('resolves unless there is a reply the person has not seen', () => {
    const resolve: ThreadAct = { does: 'resolve', resolved: true, seen: ['m1', 'm2'] };
    assert.equal(standing(resolve, '', thread, me.name), 'stands');
    assert.equal(standing(resolve, '', { ...thread, status: 'resolved' }, me.name), 'done');
    assert.equal(standing(resolve, '', plus(said('m3', ana, 'Wait, it is ten.')), me.name), 'overtaken');
    assert.equal(standing(resolve, '', plus(said('m3', me, 'Settled, thanks.')), me.name), 'stands', 'their own reply, sent just before');
    assert.equal(standing({ does: 'resolve', resolved: false, seen: [] }, '', { ...thread, status: 'resolved' }, me.name), 'stands');
  });

  it('reacts once', () => {
    const react: ThreadAct = { does: 'react', message: 'm2', emoji: '👍', on: true };
    assert.equal(standing(react, '', thread, me.name), 'stands');
    assert.equal(standing(react, '', done(react), me.name), 'done');
    assert.equal(standing({ ...react, on: false }, '', done(react), me.name), 'stands');
    assert.equal(standing(react, '', undefined, me.name), 'done');
  });
});
