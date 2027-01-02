import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StepHistory, type TypedEdit } from '../src/lib/typed-steps.ts';
import { startsUndoStep, TYPING_PAUSE_MS } from '../src/lib/undo-groups.ts';

const edit = (inputType: string, more: Partial<TypedEdit> = {}): TypedEdit => ({ inputType, overSelection: false, clipboard: false, ...more });

describe('where the browser starts an undo step', () => {
  it('does so after a pause', () => {
    const typed = { type: 'beforeinput', inputType: 'insertText', beforeBreak: false };
    assert.equal(startsUndoStep({ ...typed, sinceLast: null }), false);
    assert.equal(startsUndoStep({ ...typed, sinceLast: TYPING_PAUSE_MS }), false);
    assert.equal(startsUndoStep({ ...typed, sinceLast: TYPING_PAUSE_MS + 1 }), true);
  });

  it('does so with the first words on an empty line', () => {
    const typed = { sinceLast: 300, beforeBreak: true };
    assert.equal(startsUndoStep({ ...typed, type: 'beforeinput', inputType: 'insertText' }), true);
    assert.equal(startsUndoStep({ ...typed, type: 'compositionstart' }), true);
    assert.equal(startsUndoStep({ ...typed, type: 'beforeinput', inputType: 'insertFromPaste' }), false);
  });
});

/** Edits a text and reports what each undo shows. */
class Typed {
  readonly history = new StepHistory<string>();
  text = '';
  to(text: string, by: TypedEdit, sameTurn = false): this {
    if (!sameTurn) this.history.endTurn();
    this.history.edited(by, this.text);
    this.text = text;
    return this;
  }
  undone(): string[] {
    this.history.endTurn();
    const seen: string[] = [];
    for (let state = this.history.go('undo', this.text); state !== undefined; state = this.history.go('undo', this.text)) seen.push((this.text = state));
    return seen;
  }
}

describe('undo steps kept by the editor', () => {
  it('takes words typed in a row back at once, corrections and line breaks with them', () => {
    const typed = new Typed().to('a', edit('insertText')).to('ab', edit('insertText')).to('a', edit('deleteContentBackward')).to('a\n', edit('insertParagraph')).to('a\nb', edit('insertText'));
    assert.deepEqual(typed.undone(), ['']);
  });

  it('starts anew once the caret was moved', () => {
    const typed = new Typed().to('a', edit('insertText'));
    typed.history.endRow();
    assert.deepEqual(typed.to('ab', edit('insertText')).undone(), ['a', '']);
  });

  it('gives a paste, a format and a cut a step each', () => {
    const typed = new Typed().to('a', edit('insertText')).to('ab', edit('insertText', { clipboard: true })).to('ab!', edit('formatBold')).to('b!', edit('deleteByCut', { clipboard: true })).to('b!c', edit('insertText'));
    assert.deepEqual(typed.undone(), ['b!', 'ab!', 'ab', 'a', '']);
  });

  it('keeps what one press does together', () => {
    const forward = new Typed().to('ab', edit('insertText')).to('ac', edit('insertText')).to('acd', edit('deleteContentForward'), true);
    assert.deepEqual(forward.undone(), ['']);
    const composed = new Typed().to('k', edit('insertCompositionText')).to('か', edit('insertFromComposition'), true);
    assert.deepEqual(composed.undone(), ['']);
    const over = new Typed().to('x', edit('insertText')).to('', edit('deleteContentForward', { overSelection: true }), true);
    assert.deepEqual(over.undone(), ['x', '']);
  });

  it('repeats what it took back until something else is typed', () => {
    const typed = new Typed().to('a', edit('insertText'));
    typed.history.endTurn();
    assert.equal(typed.history.go('redo', 'a'), undefined);
    assert.equal(typed.history.go('undo', 'a'), '');
    assert.equal(typed.history.go('redo', ''), 'a');
    assert.equal(typed.history.go('undo', 'a'), '');
    typed.history.edited(edit('insertText'), '');
    assert.equal(typed.history.go('redo', 'b'), undefined);
  });

  it('keeps 200', () => {
    const typed = new Typed();
    for (let i = 1; i <= 205; i++) typed.to(String(i), edit('formatBold'));
    const seen = typed.undone();
    assert.equal(seen.length, 200);
    assert.equal(seen.at(-1), '5');
  });
});
