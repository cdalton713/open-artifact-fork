import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyCanvas } from '@openartifactsai/design-core';
import { changeLabels, findMatches } from '../src/lib/find.ts';
import { escapeSkippedNumbers, visibleNoteNumbers } from '../src/lib/note-lists.ts';
import { markdownBlocks } from '../src/lib/notes.ts';

describe('numbers on a sticky', () => {
  it('preserves a gap, a restart or a duplicate without changing the next list', () => {
    const before = '7. A\n9. B\n\n6. C\n7. D\n- gap\n  8.\u00a0E\n  8. F\n';
    const after = '7\\. A\n9\\. B\n\n6. C\n7. D\n- gap\n  8\\.\u00a0E\n  8\\. F\n';
    assert.equal(escapeSkippedNumbers(before), after);
    assert.equal(escapeSkippedNumbers(after), after);
    assert.equal(visibleNoteNumbers(after), before);
    assert.equal(escapeSkippedNumbers('1. A\n2. B\n1. C'), '1\\. A\n2\\. B\n1\\. C');
    for (const text of ['3) bird\n5) foo', '998. A\n999. B\n1001. C', '1. A\n2. B\n3. C', '1.\tX\n3. Y']) {
      assert.equal(escapeSkippedNumbers(text), text);
    }
  });

  it('keeps a literal number and inline formatting in rendered and edited text', () => {
    for (const text of ['7. **fir**\n9. oak', '7\\. **fir**\n9\\. oak']) {
      const c = emptyCanvas();
      c.notes = { one: { x: 0, y: 0, text } };
      assert.deepEqual(markdownBlocks(text), [
        { kind: 'paragraph', text: '7. **fir**' }, { kind: 'paragraph', text: '9. oak' },
      ]);
      const matches = (q: string) => findMatches(c, () => null, q);
      assert.equal(matches('7.').length, 1);
      assert.equal(matches('\\').length, 0);
      const edited = changeLabels(c, matches('fir'), 'fir', true, 'elm');
      assert.equal(edited.canvas.notes.one?.text, '7\\. **elm**\n9\\. oak');
    }
  });
});
