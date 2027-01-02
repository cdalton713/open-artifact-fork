/**
 * What the person typed and selected on a request (`wake.request.parts`): `userText` is kept only when `text` starts
 * with it, a snapshot is shaped and clamped to its limits, and `wakeMessage` puts both on `source.requests[]`, adding to
 * the agent's text only where to answer what the owner typed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SELECTION_SNAPSHOT_LIMITS, normalizeSelectionSnapshot, normalizeUserText, wakeMessage, withRequestParts } from '../src/index.ts';

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

test('userText: kept, line breaks and all, only when text starts with it', () => {
  assert.equal(normalizeUserText('Warmer\nplease', 'Warmer\nplease\n\n<selected>…</selected>'), 'Warmer\nplease');
  assert.equal(normalizeUserText('  Warmer  ', '\n Warmer and bigger'), 'Warmer', 'trimmed, and text’s leading spaces ignored');
  assert.equal(normalizeUserText('Warmer', 'The page says: Warmer'), undefined, 'inside text, not at its start');
  assert.equal(normalizeUserText('Cooler', 'Warmer'), undefined);
  assert.equal(normalizeUserText('   ', 'x'), undefined);
  assert.equal(normalizeUserText(42, '42'), undefined);
  assert.equal(normalizeUserText('Hi\u0000there', 'Hithere'), 'Hithere', 'control characters are taken out first');
});

test('selectionSnapshot: needs kind, label and a count of at least 1', () => {
  assert.equal(normalizeSelectionSnapshot(null), undefined);
  assert.equal(normalizeSelectionSnapshot({ kind: 'elements', label: 'x', count: 0 }), undefined);
  assert.equal(normalizeSelectionSnapshot({ kind: '', label: 'x', count: 1 }), undefined);
  assert.equal(normalizeSelectionSnapshot({ kind: 'elements', label: '', count: 1 }), undefined);
  assert.deepEqual(
    normalizeSelectionSnapshot({ kind: 'elements', label: '2 selected elements', count: 2, items: [{ id: 'a', kind: 'text', label: 'Hi', extra: 1 }, { id: '' }, 'no'], where: 'Page "Home"', other: true }),
    { kind: 'elements', label: '2 selected elements', count: 2, items: [{ id: 'a', kind: 'text', label: 'Hi' }], where: 'Page "Home"' },
  );
});

test('selectionSnapshot: each field clamped, and the whole within 4096 bytes (text goes first, then items)', () => {
  const long = (n: number) => 'é'.repeat(n);
  const items = Array.from({ length: 40 }, (_, i) => ({ id: `id-${i}-${'x'.repeat(200)}`, kind: long(80), label: long(200) }));
  const snapshot = normalizeSelectionSnapshot({ kind: long(100), label: long(500), count: 40, items, where: long(500), text: long(5000) })!;
  assert.ok(snapshot.kind.length <= SELECTION_SNAPSHOT_LIMITS.kind);
  assert.ok(snapshot.label.length <= SELECTION_SNAPSHOT_LIMITS.label);
  assert.ok((snapshot.where ?? '').length <= SELECTION_SNAPSHOT_LIMITS.where);
  assert.ok((snapshot.items ?? []).length <= SELECTION_SNAPSHOT_LIMITS.items);
  for (const item of snapshot.items ?? []) {
    assert.ok(item.id.length <= SELECTION_SNAPSHOT_LIMITS.itemId);
    assert.ok((item.label ?? '').length <= SELECTION_SNAPSHOT_LIMITS.itemLabel);
  }
  assert.equal(snapshot.count, 40, 'count still says how many');
  assert.ok(bytes(snapshot) <= SELECTION_SNAPSHOT_LIMITS.bytes, `${bytes(snapshot)} bytes`);
  assert.equal(snapshot.text, undefined, 'the text is the first thing left out');
});

test('withRequestParts: keeps what holds and drops what does not', () => {
  assert.deepEqual(withRequestParts({ id: 'r', text: 'Hi\n\nmore', userText: 'Hi', selectionSnapshot: { kind: 'cells', label: 'A1:B2', count: 1 } }), {
    id: 'r',
    text: 'Hi\n\nmore',
    userText: 'Hi',
    selectionSnapshot: { kind: 'cells', label: 'A1:B2', count: 1 },
  });
  assert.deepEqual(withRequestParts({ id: 'r', text: 'Hi', userText: 'Bye', selectionSnapshot: 'no' }), { id: 'r', text: 'Hi' });
});

test('wakeMessage: both parts on source.requests; the agent’s text says only where to answer what the person typed', () => {
  const artifact = { id: 'art_0abcdefghi1234', title: 'Deck', root: '/w/deck' };
  const snapshot = { kind: 'slides', label: '2 selected slides', count: 2, items: [{ id: 's1' }, { id: 's2' }] };
  const parts = wakeMessage(
    artifact,
    [],
    [
      { id: 'r1', label: 'Send to agent', text: 'Swap them\nplease', userText: 'Swap them\nplease', selectionSnapshot: snapshot },
      { id: 'r2', text: 'Fix the errors' },
    ],
    { viewUrl: 'v' },
  );
  const plain = wakeMessage(artifact, [], [{ id: 'r1', label: 'Send to agent', text: 'Swap them\nplease' }, { id: 'r2', text: 'Fix the errors' }], { viewUrl: 'v' });
  const where = 'The person typed this on the artifact\'s page: reply in the Ask pane beside it with ArtifactComments {action: "reply", url, thread_id: "r1", text}';
  assert.equal(parts.text.split('\n').filter((line) => !line.startsWith(where)).join('\n'), plain.text);
  assert.equal(parts.text.split(where).length, 2, 'said once');
  assert.deepEqual(parts.source.requests[0], { id: 'r1', label: 'Send to agent', text: 'Swap them\nplease', userText: 'Swap them\nplease', selectionSnapshot: snapshot });
  assert.deepEqual(Object.keys(parts.source.requests[1]!).sort(), ['id', 'label', 'text']);
});

test('wakeMessage says where to answer for what the owner typed, not for a button, a comment or someone else', () => {
  const artifact = { id: 'art_0abcdefghi1234', title: 'Deck', root: '/w/deck' };
  const answers = (...requests: Parameters<typeof wakeMessage>[2]) => /thread_id: "([^"]+)"/.exec(wakeMessage(artifact, [], requests, { viewUrl: 'v' }).text)?.[1];
  const typed = { id: '1bc0d42ea3b6', label: 'Ask agent', text: 'Bigger', userText: 'Bigger' };
  const fix = { id: '2bc0d42ea3b6', label: 'Ask agent to fix', text: 'Fix the slide' };
  assert.equal(answers(typed, fix), typed.id);
  assert.equal(answers(fix), undefined);
  assert.equal(answers({ ...typed, from: { name: 'Ann', role: 'editor' } }), undefined);
  assert.equal(answers({ ...typed, comment: { id: 't1', messages: [{ from: 'user', text: 'Bigger' }] } }), undefined);
  assert.equal(answers({ id: 'ask_1', text: 'Bigger', userText: 'Bigger' }), 'ask_1');
  assert.equal(answers({ id: 'ask_1', label: 'Export to Notes', text: 'Export this', userText: 'Export this' }), undefined);
});

test('summary: the person’s own words on one line, never the text written for the agent', () => {
  const artifact = { id: 'a1', title: 'Q4 review', root: '/r' };
  const of = (threads: Parameters<typeof wakeMessage>[1], requests: Parameters<typeof wakeMessage>[2]) => wakeMessage(artifact, threads, requests, { viewUrl: 'v' }).source.summary;
  // A comment an editor sends as a request: its text goes on with instructions for the agent.
  const forAgent = '(The person wrote this in the comment thread on "Slide 3" and sent it to you. Read the thread and reply there.)';
  const comment = { id: 'r1', label: 'Comment: Slide 3 › Close', text: `改短一点\n\n${forAgent}`, userText: '改短一点' };
  assert.equal(of([], [comment]), '改短一点');
  // A thread: the newest message of the person's.
  const thread = { id: 'th_1', where: 'Slide 3', messages: [{ from: 'user', text: 'Old' }, { from: 'agent', text: 'Done' }, { from: 'user', text: 'Make it\n  bigger' }] };
  assert.equal(of([thread as never], [comment]), 'Make it bigger');
  // No words of the person's (a button, or a page not trusted to say what they typed): the button's name, else the title.
  const { userText: _dropped, ...unsaid } = comment;
  assert.equal(of([], [unsaid]), 'Comment: Slide 3 › Close');
  assert.equal(of([], [{ id: 'r2', label: 'Fix errors', text: 'Fix these errors: …' }]), 'Fix errors');
  assert.equal(of([], [{ id: 'r3', text: 'Fix these errors: …' }]), 'Q4 review');
  // The first that says something, when several come at once.
  assert.equal(of([], [{ id: 'r2', label: 'Fix errors', text: 'x' }, comment]), '改短一点');
  // Cut to 120 characters with a mark, and never through a character.
  const long = of([], [{ id: 'r4', text: '😀'.repeat(200), userText: '😀'.repeat(200) }]);
  assert.ok(long.length <= 120 && long.endsWith('…'), long);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(long), 'whole characters only');
  assert.equal(of([], [{ id: 'r5', text: 'y'.repeat(120), userText: 'y'.repeat(120) }]), 'y'.repeat(120));
});
