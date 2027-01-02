import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearOfSelection } from '../src/lib/clear-of-selection.ts';
import { wholeClearPatch } from '../src/lib/clear-formatting.ts';
import { applyOp } from '../src/lib/ops.ts';

describe('the selection bar beside a phone’s text toolbar', () => {
  const room = { top: 0, bottom: 700 };
  it('moves a bar just over the words to further above them', () => {
    const selection = { top: 300, bottom: 320 };
    const by = clearOfSelection({ top: 230, bottom: 270 }, selection, room, 0);
    assert.equal(270 + by, selection.top - 64);
  });
  it('moves it under the words when there is no room above', () => {
    const selection = { top: 80, bottom: 100 };
    const by = clearOfSelection({ top: 10, bottom: 50 }, selection, room, 0);
    assert.equal(10 + by, selection.bottom + 28);
  });
  it('stays when it is already clear, below the words, or there is nowhere to go', () => {
    assert.equal(clearOfSelection({ top: 100, bottom: 140 }, { top: 300, bottom: 320 }, room, 0), 0);
    assert.equal(clearOfSelection({ top: 340, bottom: 380 }, { top: 300, bottom: 320 }, room, 0), 0);
    assert.equal(clearOfSelection({ top: 10, bottom: 50 }, { top: 60, bottom: 690 }, room, 0), 0);
  });
});

describe('clearing all of a text element', () => {
  it('takes off a bold override, an italic of its own and its lines', () => {
    assert.deepEqual(wholeClearPatch('p', { 'font-weight': '700', 'font-style': 'italic' }, ['underline']), { 'font-weight': null, 'font-style': 'normal', 'text-decoration': null, 'text-decoration-line': 'none' });
  });
  it('leaves what the tag or a link gives', () => {
    assert.deepEqual(wholeClearPatch('em', { 'font-style': 'italic' }, []), {});
    assert.deepEqual(wholeClearPatch('a', { 'font-weight': '400' }, ['underline']), {});
  });
});

describe('a new text color', () => {
  it('repaints the highlights inside to stay readable', () => {
    const source = `<!DOCTYPE html><html><body><x-dc><p style="color: #000000">a <span style="background-color: #ffec99; color: #000000">b</span> <em>c</em></p></x-dc></body></html>`;
    const result = applyOp(source, { kind: 'style', targets: [{ tid: 0, path: [0] }], patch: { color: '#ffffff' } });
    assert.ok(result);
    assert.match(result.source, /<span style="background-color: #6b5900; color: #ffffff">b<\/span> <em>c<\/em>/);
  });
});
