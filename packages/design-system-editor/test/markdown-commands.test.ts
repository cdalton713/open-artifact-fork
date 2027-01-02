import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LaterStep, blockShortcut, deleteCommand, formatsAfterInput, styleMenuOffset } from '../src/markdown/paragraph-style.ts';
import { CommandHistory } from '../src/history/command-history.ts';
import { plainPaste } from '../src/markdown/markdown-clipboard.ts';

describe('Markdown commands', () => {
  it('keeps a bounded series of link changes, ends redo on a fresh edit and drops stale selections', () => {
    const history = new CommandHistory<number>();
    let current = 41;
    function apply(change: number): number {
      const previous = current;
      current = change;
      return previous;
    }
    for (let i = 0; i <= 40; i++) history.record(i);
    for (let i = 0; i < 40; i++) assert.equal(history.step(false, apply), true);
    assert.equal(current, 1);
    assert.equal(history.step(false, apply), false);
    assert.equal(history.step(true, apply), true);
    assert.equal(current, 2);
    history.record(7);
    assert.equal(history.step(true, apply), false);
    assert.equal(history.step(false, () => null), false);
    assert.equal(history.step(false, apply), false);
  });

  it('takes the written source for code and Markdown, and rich text for ordinary words', () => {
    const html = '<p>Sample</p>';
    assert.equal(plainPaste('Sample', html, false), false);
    for (const markdown of ['`code`', '> words', 'One\n## Two', '**a**', '[link](guide.md)']) {
      assert.equal(plainPaste(markdown, html, false), true);
    }
    assert.equal(plainPaste('sample', '<PRE>sample</PRE>', false), true);
    assert.equal(plainPaste('sample', html, true), true);
    assert.equal(plainPaste('a\tb', '<table><tr><td>a</td><td>b</td></tr></table>', false), true);
  });
});

describe('Markdown block shortcuts', () => {
  it('starts ordered lists with 1 and leaves other typed numbers alone', () => {
    assert.equal(blockShortcut('## '), 'h2');
    assert.equal(blockShortcut('-\u00a0'), 'insertUnorderedList');
    assert.equal(blockShortcut('1. '), 'insertOrderedList');
    assert.equal(blockShortcut('1.\u00a0'), 'insertOrderedList');
    for (const words of ['0. ', '3. ', '007. ', '1000. ', '3) ', 'In 3. ', '3.5 ', '3.']) assert.equal(blockShortcut(words), null, words);
  });

  it('deletes forwards on a touch iPad or iPhone only', () => {
    assert.equal(deleteCommand({ platform: 'iPhone', maxTouchPoints: 5 }), 'forwardDelete');
    assert.equal(deleteCommand({ platform: 'MacIntel', maxTouchPoints: 5 }), 'forwardDelete');
    assert.equal(deleteCommand({ platform: 'MacIntel', maxTouchPoints: 0 }), 'delete');
    assert.equal(deleteCommand({ platform: 'Win32', maxTouchPoints: 10 }), 'delete');
  });

  it('puts the restyling off in WebKit', () => {
    assert.equal(formatsAfterInput({ vendor: 'Apple Computer, Inc.' }), true);
    assert.equal(formatsAfterInput({ vendor: 'Google Inc.' }), false);
    assert.equal(formatsAfterInput({ vendor: '' }), false);
  });

  it('runs a step put off once: after the event, or at once when the next key comes first', async () => {
    const later = new LaterStep();
    let runs = 0;
    later.set(() => runs++);
    assert.equal(later.pending, true);
    assert.equal(runs, 0);
    later.flush();
    later.flush();
    assert.equal(runs, 1);
    later.set(() => runs++);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(runs, 2);
    assert.equal(later.pending, false);
    later.set(() => runs++);
    later.cancel();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(runs, 2);
  });
});

describe('the paragraph style menu', () => {
  const panel = { left: 200, right: 360, top: 40, bottom: 160 };
  const button = { left: 200, right: 312, top: 6, bottom: 34 };
  const position = (left: number, right: number, top = 60, width = 700) =>
    styleMenuOffset(panel, button, { left, right, top, bottom: top + 20 }, width);

  it('slides to the nearest open side, with room for the selection', () => {
    assert.equal(position(208, 235), 43);
    assert.equal(position(281, 301), -87);
    assert.equal(position(250, 270), 78);
  });

  it('stays in place when at most half the words are covered or neither side fits', () => {
    assert.equal(position(170, 230), 0);
    assert.equal(position(175, 235, 150), 0);
    assert.equal(position(204, 235, 600), 0);
    assert.equal(position(208, 235, 60, 395), 0);
    assert.equal(position(190, 330), 0);
  });
});
