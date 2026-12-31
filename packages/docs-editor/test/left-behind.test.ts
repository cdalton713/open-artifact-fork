/** What a person wrote in a tab that was deleted before their edits arrived, as the content of a tab of its own. */
import { type Block, type DocState, blockText, isAtom, parseMarkdown, walk } from '@openartifactsai/docs-core';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocFile } from '@openartifactsai/runtime/doc-api';
import { broughtBackWords, comesBack, leftTabBlocks, leftTabName, leftTabWords, returnedWords } from '../src/offline/left-tab.ts';
import { leftBehind } from '../src/sync/left-behind.ts';
import { textOfOps } from '../src/sync/tab-sync.ts';
import { filledTabMembers } from '../src/tabs/members.ts';

type Json = Record<string, unknown>;

const session = { sess: 'me', next: 1 };
const docOf = (markdown: string): DocState => {
  let n = 0;
  return { rev: 4, blocks: parseMarkdown(markdown, { take: () => `s.${++n}` }) };
};
const rangeOf = (doc: DocState, text: string): string[] => {
  for (const { block } of walk(doc.blocks)) {
    const at = block.inline ? blockText(block).indexOf(text) : -1;
    if (at >= 0) return [block.inline![at]!.id, block.inline![at + text.length - 1]!.id];
  }
  throw new Error(`no ${text}`);
};
const after = (doc: DocState, text: string, words: string, more: Json = {}): Json => ({
  op: 'insert',
  target: { kind: 'chars', range: rangeOf(doc, text) },
  side: 'after',
  with: { as: 'text', from: { kind: 'inline', content: words } },
  ...more,
});
const texts = (blocks: readonly Block[]) => blocks.map(blockText);

describe('what a person left in a deleted tab', () => {
  it('holds every line they wrote in, whole, a heading bold, and the words they deleted', () => {
    const base = docOf('# Plan\n\nShip it soon.\n\nNobody touched this.\n\nDrop these words now.');
    const left = leftBehind([{ base, ops: [after(base, 'Plan', ' B')] }, { base, ops: [after(base, 'soon', ' enough')] }, { base, ops: [{ op: 'delete', target: { kind: 'chars', range: rangeOf(base, 'these words ') } }] }], session, textOfOps);
    assert.deepEqual(texts(left.blocks), ['Plan B', 'Ship it soon enough.']);
    assert.ok(left.blocks[0]!.inline!.every(item => item.marks?.bold));
    assert.ok(left.blocks[1]!.inline!.every(item => !item.marks));
    assert.deepEqual(left.struck, ['these words']);
    assert.equal(left.suggested, false);
  });

  it('holds what they proposed as a proposal of its own', () => {
    const base = docOf('Ship it soon.');
    const left = leftBehind([{ base, ops: [after(base, 'soon', ' enough', { suggest: 'sg_1' })] }], session, textOfOps);
    assert.deepEqual(texts(left.blocks), ['Ship it soon enough.']);
    assert.equal(left.suggested, true);
  });

  it('holds only the words when what they were written on is not known', () => {
    const base = docOf('Ship it soon.');
    const left = leftBehind([{ base: null, ops: [after(base, 'soon', ' enough')] }], session, textOfOps);
    assert.deepEqual(texts(left.blocks), ['enough']);
  });

  it('takes a picture they added after the lines', () => {
    const base = docOf('Ship it soon.');
    const media = { type: 'paragraph', content: [{ type: 'media', attrs: { src: 'files/a.png', alt: 'A' } }] };
    const left = leftBehind([{ base, ops: [{ op: 'insert', target: { kind: 'blocks', ids: [base.blocks[0]!.id] }, side: 'after', with: { as: 'blocks', from: { kind: 'inline', content: [media] } } }] }], session, textOfOps);
    assert.equal(left.blocks.length, 1);
    const [item] = left.blocks[0]!.inline!;
    assert.ok(item && isAtom(item) && item.atom === 'media');
  });

  it('is nothing when words were only deleted', () => {
    const base = docOf('Ship it soon.');
    const left = leftBehind([{ base, ops: [{ op: 'delete', target: { kind: 'chars', range: rangeOf(base, ' soon') } }] }], session, textOfOps);
    assert.deepEqual(leftTabBlocks(left), []);
  });
});

describe('the tab they are kept in', () => {
  it('ends with what was deleted, struck through, under a line that says so', () => {
    const base = docOf('Ship it soon.\n\nDrop these words now.');
    const blocks = leftTabBlocks(leftBehind([{ base, ops: [after(base, 'soon', ' enough'), { op: 'delete', target: { kind: 'chars', range: rangeOf(base, 'these words ') } }] }], session, textOfOps));
    assert.deepEqual(texts(blocks), ['Ship it soon enough.', 'Deleted offline, but kept in the original tab', 'these words']);
    assert.ok(blocks[1]!.inline!.every(item => item.marks?.bold));
    assert.ok(blocks[2]!.inline!.every(item => item.marks?.strike));
  });

  it('is named after when they were written, with a number when that name is taken', () => {
    const at = new Date(2026, 11, 30, 9, 5).getTime();
    const name = leftTabName(at, 's1~mk3x7qab12c', []);
    assert.match(name, /^From a deleted tab \(offline edits, Dec 30, 9:05\sAM\) ab12c$/);
    assert.notEqual(leftTabName(at, 's1~mk3x7qzz99z', []), name);
    assert.equal(leftTabName(at, 's1~mk3x7qab12c', [name]), `${name} 2`);
    assert.equal(leftTabName(at, 's1~mk3x7qab12c', [name, `${name} 2`]), `${name} 3`);
  });

  it('is made last, in one call', () => {
    const files = [{ id: 'a', name: 'A', order: 'a0', content: { id: 'n' } }] as unknown as DocFile[];
    const members = filledTabMembers(files, 'Kept', leftTabBlocks({ blocks: docOf('Hello').blocks, struck: [], suggested: false }));
    assert.deepEqual(members.map(({ verb, object }) => `${verb} ${object}`), ['create file', 'update project', 'create node']);
    assert.match(JSON.stringify(members[2]!.payload), /"text":"Hello"/);
  });

  it('says who deleted the tab when it can come back', () => {
    assert.equal(leftTabWords('Notes', 'Ada'), 'What you added is saved in a new tab. Ada deleted “Notes”. You can restore it with your edits.');
    assert.equal(leftTabWords('Notes'), 'What you added is saved in a new tab. “Notes” was deleted. You can restore it with your edits.');
    assert.equal(leftTabWords(null), 'The tab you were editing in this doc was deleted. What you added there is saved in a new tab.');
  });
});

describe('the deleted tab itself', () => {
  const left = { typed: 'Thirty characters are just enough'.slice(0, 30), me: 'u1', by: 'u2', wroteElsewhere: false, inView: true };

  it('comes back for enough words of theirs, when someone else deleted it and they did not know it', () => {
    assert.equal(comesBack(left), true);
    assert.equal(comesBack({ ...left, typed: left.typed.slice(1) }), false, 'a few words');
    assert.equal(comesBack({ ...left, typed: `${left.typed.slice(1)}\n` }), false, 'the end of a line is no word');
    assert.equal(comesBack({ ...left, by: 'u1' }), false, 'they, or their agent, deleted it');
    assert.equal(comesBack({ ...left, by: undefined }), false, 'nobody knows who deleted it');
    assert.equal(comesBack({ ...left, me: undefined }), false);
    assert.equal(comesBack({ ...left, wroteElsewhere: true }), false, 'they wrote in it from another page meanwhile');
    assert.equal(comesBack({ ...left, inView: false }), false, 'they are not looking');
  });

  it('is said to be back to them, and to whoever deleted it', () => {
    assert.equal(broughtBackWords('Notes', 'Ada'), 'Your edits are saved online. Ada deleted “Notes”, but it was restored to keep them.');
    assert.equal(broughtBackWords('Notes'), 'Your edits are saved online. “Notes” was deleted, but it was restored to keep them.');
    assert.equal(returnedWords('Notes', 'Maya'), 'The “Notes” tab you deleted was restored because Maya edited it offline.');
    assert.equal(returnedWords('Notes'), 'The “Notes” tab you deleted was restored because it had offline edits.');
  });

  it('has a long name cut short, the more so beside a long name of a person', () => {
    const name = 'Everything we decided about the launch';
    assert.match(broughtBackWords(name), /“Everything we decided about t…”/);
    assert.match(broughtBackWords(name, 'Ada'), /“Everything we decided about th…”/);
    assert.match(broughtBackWords(name, 'Wolfeschlegelsteinhausenbergerdorff'), /“Everything …”/);
  });
});
