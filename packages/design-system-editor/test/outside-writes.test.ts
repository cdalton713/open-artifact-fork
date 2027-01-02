import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { caretPoint, caretSpot, type TextTree } from '../src/markdown/markdown-dom.ts';
import { OutsideWrites, keptBlock, sourceBlocks } from '../src/markdown/outside-writes.ts';

const START = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n';

describe('OutsideWrites', () => {
  it('merges a write on other lines into the save', () => {
    const writes = new OutsideWrites(START);
    writes.seen(`${START}\nAdded on disk.\n`, true);
    const saved = writes.save(START.replace('First paragraph.', 'First paragraph, typed.'));
    assert.equal(saved.clashed, false);
    assert.match(saved.text, /First paragraph, typed\./);
    assert.match(saved.text, /Added on disk\./);
  });

  it('keeps merging the write into later saves', () => {
    const writes = new OutsideWrites(START);
    writes.seen(`${START}\nAdded on disk.\n`, true);
    writes.save(START.replace('First paragraph.', 'First paragraph, typed.'));
    const later = writes.save(START.replace('First paragraph.', 'First paragraph, typed more.'));
    assert.match(later.text, /typed more\./);
    assert.match(later.text, /Added on disk\./);
  });

  it('keeps the typed text when a write changed the same line, and says so once', () => {
    const writes = new OutsideWrites(START);
    writes.seen(START.replace('First paragraph.', 'First paragraph, theirs.'), true);
    const saved = writes.save(START.replace('First paragraph.', 'First paragraph, mine.'));
    assert.equal(saved.clashed, true);
    assert.match(saved.text, /mine\./);
    assert.doesNotMatch(saved.text, /theirs\./);
    assert.equal(writes.save(START.replace('First paragraph.', 'First paragraph, mine again.')).clashed, false);
  });

  it('does not take its own saves coming back from the store for writes', () => {
    const writes = new OutsideWrites(START);
    const first = writes.save(START.replace('First', 'Typed'));
    writes.seen(first.text, true);
    const second = writes.save(START.replace('First', 'Typed more'));
    assert.equal(second.text, START.replace('First', 'Typed more'));
  });

  it('notes no writes while nothing is being edited', () => {
    const writes = new OutsideWrites(START);
    writes.seen(`${START}\nAdded on disk.\n`, false);
    assert.equal(writes.save('Typed.\n').text, 'Typed.\n');
  });

  it('forgets the writes when it starts over', () => {
    const writes = new OutsideWrites(START);
    writes.seen(`${START}\nAdded on disk.\n`, true);
    writes.reset(`${START}\nAdded on disk.\n`);
    assert.equal(writes.save('Typed.\n').text, 'Typed.\n');
  });
});

describe('showing a write under the caret', () => {
  const blocks = (text: string): string[] => sourceBlocks(text).blocks;

  it('knows a write is still to be merged until the editor starts over', () => {
    const writes = new OutsideWrites(START);
    assert.equal(writes.pending, false);
    writes.seen(`${START}\nAdded.\n`, true);
    assert.equal(writes.pending, true);
    writes.reset(`${START}\nAdded.\n`);
    assert.equal(writes.pending, false);
  });

  it('cuts a source into its blocks without losing a byte', () => {
    const source = '\r\n# Title\r\n\r\n- a\r\n- b\r\n\r\nEnd';
    const cut = sourceBlocks(source);
    assert.equal(cut.blocks.length, 3);
    assert.equal(cut.leading + cut.blocks.join(''), source);
  });

  it('follows the caret\u2019s block to where it is now', () => {
    assert.equal(keptBlock(blocks(START), blocks(START.replace('Second', 'Changed')), 1), 1);
    assert.equal(keptBlock(blocks(START), blocks(`New first.\n\n${START}`), 1), 2);
    assert.equal(keptBlock(blocks(START), blocks(`${START}\nAdded.\n`), 2), 2, 'a block that was last gains a blank line');
  });

  it('holds back when the block changed, is gone or appears twice', () => {
    assert.equal(keptBlock(blocks(START), blocks(START.replace('First', 'Changed')), 1), null);
    assert.equal(keptBlock(blocks(START), blocks(`${START}\nFirst paragraph.\n`), 1), null);
    assert.equal(keptBlock(blocks('Same.\n\nSame.\n'), blocks('Same.\n\nSame.\n\nMore.\n'), 0), null);
    assert.equal(keptBlock(blocks(START), blocks(START), -1), null);
  });
});

interface Fake extends TextTree {
  childNodes: Fake[];
}

function node(name: string, ...children: (Fake | string)[]): Fake {
  const made: Fake = { nodeType: 1, nodeName: name, nodeValue: null, parentNode: null, childNodes: [] };
  made.childNodes = children.map((child) => (typeof child === 'string' ? { nodeType: 3, nodeName: '#text', nodeValue: child, parentNode: null, childNodes: [] } : child));
  for (const child of made.childNodes) child.parentNode = made;
  return made;
}

describe('a caret across a redraw', () => {
  const list = (): Fake => node('DIV', node('UL', node('LI', 'one'), node('LI', 'two ', node('B', 'bold'))));

  it('is found again in the same item, at the same character', () => {
    const before = list();
    const second = before.childNodes[0]!.childNodes[1]!;
    const bold = second.childNodes[1]!.childNodes[0]!;
    const spot = caretSpot(before, bold, 2);
    assert.deepEqual(spot, { line: 1, count: 6 });
    const after = list();
    const [found, offset] = caretPoint(after, spot);
    assert.equal(found, after.childNodes[0]!.childNodes[1]!.childNodes[1]!.childNodes[0]);
    assert.equal(offset, 2);
  });

  it('keeps each side of a mark distinct from its neighbours', () => {
    const paragraph = () => node('P', 'Text ', node('B', 'label'), ' after');
    const from = paragraph();
    const to = paragraph();
    const before = node('DIV', from);
    const after = node('DIV', to);
    const check = (original: Fake, restored: Fake, offset: number) => {
      const [target, at] = caretPoint(after, caretSpot(before, original, offset));
      assert.equal(target, restored);
      assert.equal(at, offset);
    };
    check(from.childNodes[0]!, to.childNodes[0]!, 5);
    check(from.childNodes[1]!.childNodes[0]!, to.childNodes[1]!.childNodes[0]!, 0);
    check(from.childNodes[1]!.childNodes[0]!, to.childNodes[1]!.childNodes[0]!, 5);
    check(from.childNodes[2]!, to.childNodes[2]!, 0);
    check(from, to, 1);
    check(from, to, 2);
  });

  it('keeps the start of an item apart from the end of the one before', () => {
    const block = list();
    const second = block.childNodes[0]!.childNodes[1]!.childNodes[0]!;
    assert.deepEqual(caretPoint(block, caretSpot(block, second, 0)), [second, 0]);
  });

  it('counts a line break, and reads a caret placed between elements', () => {
    const block = node('DIV', node('P', 'ab', node('BR'), 'cd'));
    const paragraph = block.childNodes[0]!;
    const rest = paragraph.childNodes[2]!;
    assert.deepEqual(caretPoint(block, caretSpot(block, rest, 1)), [rest, 1]);
    const atBreak = caretSpot(block, paragraph, 2);
    assert.equal(atBreak.count, 3);
    assert.deepEqual(caretPoint(block, atBreak), [paragraph, 2]);
  });

  it('stops at the end of a line that became shorter', () => {
    const block = node('DIV', node('P', 'ab'));
    assert.deepEqual(caretPoint(block, { line: 0, count: 9 }), [block.childNodes[0], 1]);
  });
});
