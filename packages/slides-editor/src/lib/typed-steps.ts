/**
 * Undo while typing, for browsers on WebKit: their own takes back more or
 * less than the person typed. Every step keeps the text and selection it
 * started from.
 */

import { selectSpan, spanIn, type TextSpan } from './caret-offset.ts';

const STEPS_MAX = 200;

export const onWebKit = (): boolean => navigator.vendor.startsWith('Apple');

export type StepDirection = 'undo' | 'redo';

export interface TypedEdit {
  inputType: string;
  /** Text was selected when the edit began. */
  overSelection: boolean;
  /** It belongs to a paste or a cut. */
  clipboard: boolean;
}

const isComposed = (inputType: string): boolean => inputType.includes('Composition');

function isTyping(inputType: string): boolean {
  if (['insertText', 'insertParagraph', 'insertLineBreak'].includes(inputType) || isComposed(inputType)) return true;
  return inputType.startsWith('deleteContent') || inputType.startsWith('deleteWord');
}

/** The steps of one editing session: words typed in a row are one, any other edit is its own. */
export class StepHistory<State> {
  private readonly done: State[] = [];
  private readonly undone: State[] = [];
  /** What the current turn of the event loop has edited; one press may arrive as several edits. */
  private turn: 'typing' | 'other' | null = null;
  private inARow = false;

  /** Records an edit that changed the text from `before`. */
  edited(edit: TypedEdit, before: State): void {
    const ongoing = this.turn === 'typing' && (isComposed(edit.inputType) || (edit.inputType === 'deleteContentForward' && !edit.overSelection));
    const typing = !edit.clipboard && (ongoing || (this.turn === null && isTyping(edit.inputType)));
    const starts = this.turn === null ? !(typing && this.inARow) : this.turn === 'typing' && !ongoing;
    if (starts) {
      this.done.push(before);
      if (this.done.length > STEPS_MAX) this.done.shift();
    }
    this.undone.length = 0;
    this.turn = typing ? 'typing' : 'other';
    this.inARow = typing;
  }

  /** The turn of the event loop is over. */
  endTurn(): void {
    this.turn = null;
  }

  /** What is typed next starts a step: the person moved the caret. */
  endRow(): void {
    this.inARow = false;
  }

  get inTurn(): boolean {
    return this.turn !== null;
  }

  /** The state one step away, with `shown` kept for the way back; undefined when there is no step. */
  go(direction: StepDirection, shown: State): State | undefined {
    const [from, to] = direction === 'undo' ? [this.done, this.undone] : [this.undone, this.done];
    const state = from.pop();
    if (state === undefined) return undefined;
    to.push(shown);
    this.endRow();
    return state;
  }
}

interface Shown {
  html: string;
  span: TextSpan | null;
}

export interface TypedSteps {
  /** Takes back or repeats a step; false when there is none. */
  step(direction: StepDirection): boolean;
}

/** Keeps the steps of `el`. `onHistory` answers the browser's own Undo and Redo commands (its Edit menu). */
export function keepTypedSteps(el: HTMLElement, signal: AbortSignal, onHistory: (direction: StepDirection) => void): TypedSteps {
  const history = new StepHistory<Shown>();
  const read = (): Shown => {
    const selection = document.getSelection();
    return { html: el.innerHTML, span: selection && spanIn(el, selection) };
  };
  let shown = read();
  let composing = false;
  let overSelection = false;
  let clipboard = false;
  let restoring = false;

  /** Ends the turn: whatever else changed the text during it belongs to its edit. */
  const settle = (): void => {
    if (history.inTurn) shown = read();
    history.endTurn();
  };
  const lookAgain = (): void => {
    settle();
    const { span } = shown;
    shown = read();
    if (!composing && (span?.anchor !== shown.span?.anchor || span?.focus !== shown.span?.focus)) history.endRow();
  };
  const capture = { capture: true, signal };
  for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, lookAgain, capture);
  el.addEventListener('compositionstart', () => {
    lookAgain();
    composing = true;
  }, capture);
  el.addEventListener('compositionend', () => { composing = false; }, capture);
  for (const type of ['paste', 'cut']) {
    el.addEventListener(type, () => {
      lookAgain();
      clipboard = true;
      setTimeout(() => { clipboard = false; }, 0);
    }, capture);
  }
  el.addEventListener('beforeinput', (event) => {
    overSelection = document.getSelection()?.isCollapsed === false;
    const { inputType } = event;
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!composing && document.activeElement === el) setTimeout(() => onHistory(inputType === 'historyUndo' ? 'undo' : 'redo'), 0);
    } else if (!history.inTurn && !clipboard) lookAgain();
  }, capture);
  el.addEventListener('input', (event) => {
    const edit = { inputType: event instanceof InputEvent ? event.inputType : '', overSelection, clipboard };
    overSelection = false;
    if (restoring || el.innerHTML === shown.html) return;
    if (!history.inTurn) setTimeout(settle, 0);
    history.edited(edit, shown);
    shown = read();
  }, capture);

  return {
    step(direction) {
      settle();
      const state = history.go(direction, shown);
      if (!state) return false;
      el.innerHTML = state.html;
      selectSpan(el, state.span);
      shown = read();
      restoring = true;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: direction === 'undo' ? 'historyUndo' : 'historyRedo' }));
      restoring = false;
      return true;
    },
  };
}
