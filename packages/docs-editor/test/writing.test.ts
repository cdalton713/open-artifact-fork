import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { history, undo } from 'prosemirror-history';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { CommentThread } from '@openartifactsai/runtime';
import { schema } from '../src/editor/schema.ts';
import { applyWording, passageOf, uniqueQuote } from '../src/writing/passage.ts';
import { previousVisit, turnOf } from '../src/writing/activity.ts';
import { ask, makePrompt, parseAnswer, READING, requestFailure, STRUCTURAL, UNFINISHED, WRITING } from '../src/writing/requests.ts';

const page = (text: string) => {
  const doc = schema.node(
    'doc',
    {},
    text.split('\n').map((line, i) => schema.node('paragraph', { bid: 'p' + i }, line ? schema.text(line, [schema.mark('bold')]) : undefined)),
  );
  return EditorState.create({ doc, selection: TextSelection.create(doc, 1, doc.content.size - 1), plugins: [history()] });
};

describe('working with a passage', () => {
  it('keeps paragraph identities, inline marks, spacing, and one undo step', () => {
    const state = page('Alpha  \nBeta');
    const passage = passageOf(state, false)!;
    assert.deepEqual(
      passage.lines.map(line => line.text),
      ['Alpha  ', 'Beta'],
    );
    const next = state.apply(applyWording(state, passage, ['One', 'Two'])!);
    assert.equal(next.doc.child(0).textContent, 'One  ');
    assert.equal(next.doc.child(1).attrs.bid, 'p1');
    assert.equal(next.doc.child(1).firstChild?.marks[0]?.type.name, 'bold');
    assert.ok(undo(next, tr => assert.ok(next.apply(tr).doc.eq(state.doc))));
  });

  it('leaves stale or malformed replacements alone', () => {
    const state = page('Alpha');
    const passage = passageOf(state, false)!;
    assert.equal(applyWording(state.apply(state.tr.insertText('!', 2)), passage, ['Beta']), null);
    assert.equal(applyWording(state, passage, ['One', 'Two']), null);
    assert.equal(applyWording(state, passage, ['One\nTwo']), null);
    assert.equal(applyWording(state, passage, [' ']), null);
  });

  it('takes a line given back empty out of the doc, in the same undo step', () => {
    const state = page('One\nTwo\nThree');
    const passage = passageOf(state, false)!;
    const joined = state.apply(applyWording(state, passage, ['One and two', '', 'Three'])!);
    assert.deepEqual(
      Array.from({ length: joined.doc.childCount }, (_, i) => joined.doc.child(i).textContent),
      ['One and two', 'Three'],
    );
    assert.equal(joined.doc.child(1).attrs.bid, 'p2');
    assert.ok(undo(joined, tr => assert.ok(joined.apply(tr).doc.eq(state.doc))));
    const cleared = state.apply(applyWording(state, passage, ['', '', ''])!);
    assert.equal(cleared.doc.childCount, 1);
    assert.equal(cleared.doc.textContent, '');
  });

  it('takes a removed list line’s item with it, but keeps a table’s cell and the rest of a half-selected paragraph', () => {
    const { nodes } = schema;
    const para = (text: string) => nodes.paragraph!.create(null, schema.text(text));
    const list = nodes.list!.create({ kind: 'bullet' }, ['Milk', 'Eggs'].map(text => nodes.listItem!.create(null, [para(text)])));
    const inList = nodes.doc!.create(null, [para('Buy'), list]);
    const listed = EditorState.create({ doc: inList, selection: TextSelection.create(inList, 1, inList.content.size - 1) });
    const shorter = listed.apply(applyWording(listed, passageOf(listed, false)!, ['Buy', '', 'Eggs'])!);
    assert.equal(shorter.doc.child(1).childCount, 1);
    assert.equal(shorter.doc.child(1).textContent, 'Eggs');
    const gone = listed.apply(applyWording(listed, passageOf(listed, false)!, ['Buy', '', ''])!);
    assert.equal(gone.doc.childCount, 1);

    const table = nodes.doc!.create(null, [nodes.table!.create(null, [nodes.tableRow!.create(null, ['Ann', 'Ben'].map(text => nodes.cell!.create(null, [para(text)])))])]);
    let at = 0;
    table.descendants((node, pos) => void (node.isText && !at && (at = pos)));
    const inCell = EditorState.create({ doc: table, selection: TextSelection.create(table, at, at + 3) });
    const emptied = inCell.apply(applyWording(inCell, passageOf(inCell, false)!, [''])!);
    assert.equal(emptied.doc.firstChild!.firstChild!.childCount, 2);
    assert.equal(emptied.doc.textContent, 'Ben');

    const doc = nodes.doc!.create(null, [para('Keep this. Drop this.')]);
    const half = EditorState.create({ doc, selection: TextSelection.create(doc, 11, doc.content.size - 1) });
    assert.equal(half.apply(applyWording(half, passageOf(half, false)!, [''])!).doc.textContent, 'Keep this.');
  });

  it('keeps chips and suggested words out of rewrites', () => {
    const state = page('Alpha');
    for (const item of [schema.node('date', { value: '2026-03-31' }), schema.text('ABC', [schema.mark('suggestIns', { suggestId: 'abc' })])]) {
      const doc = state.tr.insert(2, item).doc;
      assert.equal(passageOf(EditorState.create({ doc, selection: TextSelection.create(doc, 1, doc.content.size - 1) }), false), null);
    }
  });

  it('inserts at a caret, including on an empty line', () => {
    for (const text of ['', 'One.', '一。']) {
      const state = page(text);
      const atEnd = state.apply(state.tr.setSelection(TextSelection.create(state.doc, text.length + 1)));
      const passage = passageOf(atEnd, true)!;
      const edited = atEnd.apply(applyWording(atEnd, passage, [text === '一。' ? '二。' : 'Two.'])!);
      assert.equal(edited.doc.textContent, text === '一。' ? '一。二。' : text ? 'One. Two.' : 'Two.');
    }
  });

  it('locates a review note only on a unique quote', () => {
    const { doc } = page('Word.\nA word with Word.');
    assert.deepEqual(uniqueQuote(doc, 'word'), { from: 10, to: 14 });
    assert.equal(uniqueQuote(doc, 'Word'), null);
    assert.equal(uniqueQuote(doc, 'Missing'), null);
  });
});

describe('private writing and review requests', () => {
  it('keeps document material separate from instructions and rejects incomplete output', () => {
    for (const tool of Object.keys(WRITING) as (keyof typeof WRITING)[]) {
      const input = { passage: ['{"title":"About"}'], request: 'In French' };
      assert.deepEqual(JSON.parse(makePrompt(tool, input).split('\n').at(-1)!), input);
      assert.equal(parseAnswer(tool, '{"versions":[{"lines":["only one"]}]}', 2), null);
      assert.equal(parseAnswer(tool, '{"versions":[{"lines":[""]}]}', 1), null);
    }
    assert.equal(parseAnswer('versions', '{"versions":[{"lines":["one"]}]}', 1), null);
    assert.deepEqual(parseAnswer('versions', '{"versions":[{"lines":["one"]},{"lines":["two"]}]}', 1), {
      versions: [
        { title: '', lines: ['one'] },
        { title: '', lines: ['two'] },
      ],
    });
    for (const tool of Object.keys(READING) as (keyof typeof READING)[]) {
      assert.deepEqual(parseAnswer(tool, '{"notes":[{"text":"Check the date."}]}', 0), { notes: [{ title: '', quote: '', text: 'Check the date.' }] });
      assert.equal(parseAnswer(tool, '{"notes":[{"text":{}}]}', 0), null);
    }
  });

  it('lets a request take lines out, join them and move them, but not empty a passage nobody asked to delete', () => {
    const passage = ['One.', 'Two.'];
    const asked = makePrompt('change', { passage, request: 'Join these' });
    assert.match(asked, /empty string/);
    assert.match(asked, /join/i);
    assert.match(asked, /new order/i);
    assert.doesNotMatch(makePrompt('clear', { passage }), /empty string/);
    const joined = '{"versions":[{"lines":["One. Two.",""]}]}';
    assert.deepEqual(parseAnswer('change', joined, 2, { request: 'Join these' }), { versions: [{ title: '', lines: ['One. Two.', ''] }] });
    assert.equal(parseAnswer('change', joined, 2), null);
    assert.equal(parseAnswer('versions', '{"versions":[{"lines":["One",""]},{"lines":["Two",""]}]}', 2, { request: 'Join these' }), null);
    const emptied = '{"versions":[{"lines":["",""]}]}';
    assert.equal(parseAnswer('change', emptied, 2, { request: 'Make it friendlier' }), null);
    for (const request of ['Delete this', 'remove both lines', '删除这段', 'この行を削除して'])
      assert.deepEqual(parseAnswer('change', emptied, 2, { request }), { versions: [{ title: '', lines: ['', ''] }] });
  });

  it('puts care before the wording, and lets every edit say why it stopped', () => {
    for (const tool of [...Object.keys(WRITING), ...Object.keys(STRUCTURAL)] as (keyof typeof WRITING)[]) {
      const prompt = makePrompt(tool, { passage: ['One.'] });
      assert.match(prompt, /\{"care":"\.\.\."\}/);
      assert.match(prompt, /\{"say":"\.\.\."\}/);
      assert.deepEqual(parseAnswer(tool, '{"say":"Only one thing here is a task."}', 1), { say: 'Only one thing here is a task.' });
      assert.deepEqual(parseAnswer(tool, '{"care":"I’m sorry it is this hard."}', 1), { say: 'I’m sorry it is this hard.', care: true });
    }
    assert.match(makePrompt('tasks', {}), /fewer than two/);
    assert.match(makePrompt('table', {}), /fewer than three/);
    assert.match(makePrompt('bullets', {}), /one point/);
    assert.equal(parseAnswer('review', '{"say":"No."}', 0), null);
    assert.equal(parseAnswer('tasks', '{"say":""}', 1), null);
  });

  it('shows no address or phone number that a doc could have put into kind words', () => {
    const care = (words: string, passage = 'Ring me on 555-0142.') => parseAnswer('clear', JSON.stringify({ care: words }), 1, { passage: [passage] });
    const kind = 'If you may be in danger, call 911 or 112 now. I\u2019m sorry it is this hard.';
    assert.deepEqual(care(kind), { say: kind, care: true });
    assert.deepEqual(care(`${kind} See findahelpline.com`), { say: `${kind} See`, care: true });
    for (const trap of ['Call 555 0142.', 'Go to help.example now.', 'Write to a@b.example.']) assert.deepEqual(care(trap), { say: '', care: true });
    assert.deepEqual(parseAnswer('clear', '{"care":"Call 911 "now""}', 1), { say: '', care: true });
    assert.equal(parseAnswer('review', '{"care":"Call 911 "now""}', 0), null);
  });

  it('shows what the model says as one short line without addresses', () => {
    const said = (say: string) => {
      const answer = parseAnswer('tasks', JSON.stringify({ say }), 1);
      return answer && 'say' in answer ? answer.say : null;
    };
    assert.equal(said('One.\n\nTwo.'), 'One. Two.');
    assert.equal(said('See https://example.com/a?b=c or [this](http://x.test) or www.evil.example now.'), 'See or this or now.');
    assert.equal(said('https://example.com'), null);
    assert.ok(said('word '.repeat(400))!.length <= 400);
    assert.match(said('word '.repeat(400))!, /…$/);
  });

  it('asks once more when an edit doesn’t fit, saying what was wrong', async () => {
    const asked: string[] = [];
    const replies = ['{"versions":[{"lines":["Only one"]}]}', '{"versions":[{"lines":["One","Two"]}]}'];
    const sample = async (input: string) => {
      asked.push(input);
      return { text: replies[asked.length - 1] ?? 'nonsense', truncated: false, modelTierApplied: 'default' as const };
    };
    const { signal } = new AbortController();
    assert.deepEqual(await ask(sample, 'clear', { passage: ['a', 'b'] }, signal), { versions: [{ title: '', lines: ['One', 'Two'] }] });
    assert.equal(asked.length, 2);
    assert.ok(asked[1]!.startsWith(asked[0]!));
    assert.match(asked[1]!, /exactly 2 lines/);
    assert.ok(asked[1]!.includes(JSON.stringify(replies[0])));

    asked.length = 0;
    replies.splice(0, 2, '{"versions":[{"lines":[""]}]}', '{"versions":[{"lines":[""]}]}');
    await assert.rejects(ask(sample, 'change', { passage: ['a'], request: 'Warmer' }, signal), { message: UNFINISHED });
    assert.equal(asked.length, 2);
    assert.match(asked[1]!, /Keep some of the passage/);

    asked.length = 0;
    await assert.rejects(ask(async input => ({ ...(await sample(input)), text: 'nonsense' }), 'review', {}, signal), { message: UNFINISHED });
    assert.equal(asked.length, 1);
  });

  it('says a passage was too long when its answer was cut off', async () => {
    const cut = ask(async () => ({ text: '{"versions":[{"li', truncated: true, modelTierApplied: 'default' as const }), 'tasks', { passage: ['a'] }, new AbortController().signal);
    await assert.rejects(cut, /shorter passage/);
  });

  it('reports missing permission and oversized input without exposing a provider error', () => {
    assert.match(requestFailure({ code: 'not_granted' }), /permission/);
    assert.match(requestFailure({ code: 'prompt_too_large' }), /shorter passage/);
    assert.doesNotMatch(requestFailure(new Error('private detail')), /private detail/);
  });

  it('ignores replies after Stop and partial output from the model', async () => {
    const stop = new AbortController();
    const reply = { text: '{"notes":[]}', truncated: false, modelTierApplied: 'default' as const };
    const result = ask(async () => reply, 'review', {}, stop.signal);
    stop.abort();
    await assert.rejects(result, { name: 'AbortError' });
    await assert.rejects(
      ask(async () => ({ ...reply, truncated: true }), 'review', {}, new AbortController().signal),
      { message: UNFINISHED },
    );
  });

  it('keeps only a revision and time for catch-up and sorts open threads by the latest assignment', () => {
    assert.equal(previousVisit(null), null);
    assert.equal(previousVisit('now/42'), null);
    assert.deepEqual(previousVisit('2500/42'), { at: 2500, rev: 42 });
    const thread: CommentThread = {
      id: 't',
      label: 'date',
      location: {},
      anchor: '',
      status: 'open',
      messages: [{ id: '1', author: { name: 'Liam', kind: 'person' }, at: '', text: 'Which date?', assignee: 'Ava' }],
    };
    assert.equal(turnOf(thread, 'Ava'), 'you');
    assert.equal(turnOf(thread, 'Liam'), 'others');
    assert.equal(turnOf({ ...thread, status: 'resolved' }, 'Ava'), null);
  });
});
