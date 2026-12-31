/**
 * What the keyboards of Apple's devices need of the editor. An iPhone or iPad reads how to correct and capitalize only as
 * the text takes focus, and its Korean keyboard goes on with a word where the last key left it, in another cell too. Safari
 * on a Mac keeps a word that is being composed when the text loses focus.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import { type EditorState, Plugin, PluginKey, type PluginView, type Selection, type Transaction } from 'prosemirror-state';
import { ReplaceStep } from 'prosemirror-transform';
import { cellAround } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { activeTrigger } from '../insert/plugin.ts';
import { wasDecidedHere } from '../suggest/focused-card.ts';
import { isSyncedTransaction } from './binding.ts';
import { isSuggestionMark } from './schema.ts';

type Device = Pick<Navigator, 'platform' | 'vendor' | 'maxTouchPoints'>;

/** An iPhone or iPad. An iPad that asks for desktop pages says it is a Mac. */
export const isAppleTouch = ({ platform, maxTouchPoints }: Device): boolean => /^i(Phone|Pad|Pod)/.test(platform) || (platform.startsWith('Mac') && maxTouchPoints > 1);

export const isMacSafari = (device: Device): boolean => device.platform.startsWith('Mac') && !isAppleTouch(device) && device.vendor.startsWith('Apple');

/** Moving between text and code reaches the keyboard after this long, ms, and after this long while someone types. */
const MOVED_MS = 50;
const TYPED_MS = 500;
/** How often a key that is still on its way to the text puts it off. */
const KEY_WAITS = 5;
/** How long the text goes without focus for the Korean keyboard to end a word, ms, and one it is composing. */
const WORD_MS = 20;
const COMPOSED_MS = 50;
/** When to look whether the caret came back with the focus, ms. */
const CARET_MS = [20, 150];
/** A press this long, ms, picks up the text under the finger. */
const LONG_PRESS_MS = 650;
/** Enter from a touch keyboard may reach the editor this much later, ms. */
const ENTER_MS = 250;

const CODE_KEYBOARD = { autocorrect: 'off', autocapitalize: 'none' };

export const inCode = ({ $from, $to }: Selection): boolean => !!$from.parent.type.spec.code && !!$to.parent.type.spec.code;

/** The cell with the caret, when a Korean word ends at the caret. */
export function cellWithWord({ selection: { $from } }: EditorState): number | null {
  return endsInHangul($from.nodeBefore?.text) ? (cellAround($from)?.pos ?? null) : null;
}

const endsInHangul = (text = ''): boolean => /\p{sc=Hangul}$/u.test(text);

const FOCUS_EVENTS = ['focus', 'blur', 'focusin', 'focusout'] as const;
const hushed = new WeakSet<Window>();
let hushing = false;

/** Lets `quietly` keep focus events from everyone who listens on the page after this. */
function canHush(page: Window | null): void {
  if (!page || hushed.has(page)) return;
  hushed.add(page);
  for (const name of FOCUS_EVENTS) page.addEventListener(name, event => hushing && event.stopImmediatePropagation(), true);
}

/** Moves the focus without the page hearing of it, so that no menu closes over a turn that ends where it began. */
function quietly(move: () => void): void {
  hushing = true;
  try {
    move();
  } finally {
    hushing = false;
  }
}

/** An unseen field at the caret, to hold the focus and the keyboard for a moment. */
function standIn(view: EditorView): HTMLElement {
  const { ownerDocument } = view.dom;
  const field = ownerDocument.createElement('div');
  field.contentEditable = 'true';
  field.tabIndex = -1;
  const caret = view.coordsAtPos(view.state.selection.head);
  const screen = ownerDocument.defaultView?.visualViewport;
  const within = (at: number, from: number, size: number) => Math.round(Math.min(Math.max(at, from), from + Math.max(size - 1, 0)));
  // 16px: a smaller field makes the browser zoom in on it.
  Object.assign(field.style, {
    position: 'fixed',
    left: `${screen ? within(caret.left, screen.offsetLeft, screen.width) : caret.left}px`,
    top: `${screen ? within(caret.top, screen.offsetTop, screen.height) : caret.top}px`,
    width: '1px',
    height: '1px',
    opacity: '0',
    overflow: 'hidden',
    pointerEvents: 'none',
    fontSize: '16px',
  });
  ownerDocument.body.append(field);
  return field;
}

/** One editor's focus, given up and taken back so that the keyboard starts afresh. */
class Focus {
  private readonly view: EditorView;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private letGo: (() => void) | null = null;

  constructor(view: EditorView) {
    this.view = view;
    canHush(view.dom.ownerDocument.defaultView);
  }

  /** Runs `then` in `ms`, unless the editor is gone by then. */
  after(ms: number, then: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      then();
    }, ms);
    this.timers.add(timer);
  }

  /** Through a field beside the text and straight back: the keyboard stays up and reads the text's attributes again. */
  turn(): void {
    const { view } = this;
    if (!view.hasFocus() || !view.dom.ownerDocument.hasFocus()) return;
    const field = standIn(view);
    quietly(() => {
      field.focus({ preventScroll: true });
      field.remove();
      view.focus();
    });
    this.keepCaret();
  }

  /** Away for `ms`, which ends the word the keyboard is on. `keyboardStays`: a field holds a keyboard on the screen. */
  rest(ms: number, keyboardStays = false): void {
    const { view } = this;
    const page = view.dom.ownerDocument;
    if (!view.hasFocus() || !page.hasFocus()) return;
    const field = keyboardStays ? standIn(view) : null;
    quietly(() => (field ? field.focus({ preventScroll: true }) : view.dom.blur()));
    this.after(ms, () => {
      quietly(() => field?.remove());
      if (view.hasFocus()) return;
      const elsewhere = page.activeElement && page.activeElement !== page.body;
      if (page.hasFocus() && !elsewhere) quietly(() => view.focus());
      // The editor heard nothing of the turn: tell it how that ended.
      view.dom.dispatchEvent(new FocusEvent(view.hasFocus() ? 'focus' : 'blur'));
      if (view.hasFocus()) this.keepCaret();
    });
  }

  /** The browser may show no caret after the text took the focus back. */
  private keepCaret(): void {
    for (const ms of CARET_MS) this.after(ms, this.bringCaret);
  }

  /** Brings the caret back whenever the browser drops it, until the next key or press. */
  holdCaret(): void {
    const { dom } = this.view;
    const page = dom.ownerDocument;
    this.letGo?.();
    this.letGo = () => {
      page.removeEventListener('selectionchange', this.bringCaret);
      page.removeEventListener('pointerdown', letGo, true);
      dom.removeEventListener('keydown', letGo, true);
      this.letGo = null;
    };
    const letGo = this.letGo;
    page.addEventListener('selectionchange', this.bringCaret);
    page.addEventListener('pointerdown', letGo, true);
    dom.addEventListener('keydown', letGo, true);
  }

  private readonly bringCaret = (): void => {
    const { view } = this;
    const page = view.dom.ownerDocument;
    if (view.composing || !view.hasFocus() || !page.hasFocus()) return;
    if (!view.dom.contains(page.getSelection()?.anchorNode ?? null)) view.focus();
  };

  destroy(): void {
    this.letGo?.();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

/** Turns the focus when the caret goes from text into code or back. */
class CodeKeyboard implements PluginView {
  private readonly view: EditorView;
  private readonly focus: Focus;
  /** Whether the keyboard on the screen is the one for code. */
  private code: boolean;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private typed = false;
  private waits = 0;
  private keyOnItsWay = false;
  private readonly listeners: Readonly<Record<string, () => void>> = {
    focus: () => (this.code = inCode(this.view.state.selection)),
    keydown: () => (this.keyOnItsWay = true),
    beforeinput: () => (this.keyOnItsWay = false),
    input: () => (this.keyOnItsWay = false),
    pointerdown: () => (this.keyOnItsWay = false),
  };

  constructor(view: EditorView) {
    this.view = view;
    this.focus = new Focus(view);
    this.code = inCode(view.state.selection);
    for (const [name, listener] of Object.entries(this.listeners)) view.dom.addEventListener(name, listener);
  }

  update(view: EditorView, before: EditorState): void {
    if (!view.editable || inCode(view.state.selection) === this.code) {
      this.cancel();
    } else if (view.state.doc !== before.doc) {
      if (!this.typed) this.wait(TYPED_MS);
    } else if (!this.timer || !view.state.selection.eq(before.selection)) {
      this.wait(MOVED_MS);
    }
  }

  destroy(): void {
    this.cancel();
    this.focus.destroy();
    for (const [name, listener] of Object.entries(this.listeners)) this.view.dom.removeEventListener(name, listener);
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.typed = false;
    this.waits = 0;
  }

  private wait(ms: number): void {
    this.cancel();
    this.typed = ms === TYPED_MS;
    this.timer = setTimeout(() => this.turn(), ms);
  }

  private turn(): void {
    const { view } = this;
    this.timer = undefined;
    if (!view.editable || !view.hasFocus() || inCode(view.state.selection) === this.code) return;
    if (view.composing) {
      this.wait(TYPED_MS);
    } else if (this.keyOnItsWay && this.waits < KEY_WAITS) {
      this.waits++;
      this.timer = setTimeout(() => this.turn(), MOVED_MS);
    } else if (view.state.selection.empty) {
      this.focus.turn();
      this.code = inCode(view.state.selection);
      this.keyOnItsWay = false;
    }
  }
}

function codeKeyboard(): Plugin {
  return new Plugin({
    props: { attributes: state => (inCode(state.selection) ? CODE_KEYBOARD : {}) },
    view: view => new CodeKeyboard(view),
  });
}

/** Ends the word being composed for the editor, which keeps what is written of it. */
function endComposing(view: EditorView, words: string): void {
  if (!view.isDestroyed && view.composing) view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: words }));
}

/** Whether a menu wrote its choice in place of what opened it. Deleting that, and typing over it, are not a choice. */
export function picks(tr: Transaction, before: EditorState): boolean {
  const trigger = activeTrigger(before);
  if (!trigger || isSyncedTransaction(tr) || tr.getMeta('composition') !== undefined) return false;
  return tr.steps.some(step => !(step instanceof ReplaceStep) || step.slice.size > 0) && tr.mapping.mapResult(trigger.from).deletedAfter;
}

/** Whether Undo, Redo or a verdict on the suggestion the caret is in wrote over the word at the caret. */
export function rewrites(tr: Transaction, before: EditorState): boolean {
  const word = before.selection.$from.nodeBefore;
  if (!tr.docChanged || !endsInHangul(word?.text)) return false;
  if (isHistoryTransaction(tr)) return true;
  const id = word?.marks.find(isSuggestionMark)?.attrs.suggestId as string | undefined;
  return !!id && isSyncedTransaction(tr) && wasDecidedHere(id) && !tr.selection.$from.nodeBefore?.marks.some(mark => isSuggestionMark(mark) && mark.attrs.suggestId === id);
}

/** Whether bold and the like were just picked for the letters typed next. */
export const picksMarks = (tr: Transaction, before: EditorState): boolean =>
  tr.storedMarksSet && !!tr.storedMarks && !tr.docChanged && endsInHangul(before.selection.$from.nodeBefore?.text);

interface WordsEnded {
  /** By a choice in a menu. */
  picked: number;
  /** By an edit that no key at the caret made. */
  rewritten: number;
  /** By picking what the next letters look like. */
  marked: number;
}

const wordsKey = new PluginKey<WordsEnded>('touchWords');

/** Tells a keyboard of keys from the one on the screen, which may name its keys the same but lets go of them at once. */
class KeysSeen {
  /** The last letter came with the name of its key. */
  named = false;
  /** The last letter was held for a time. */
  held = false;
  private down: KeyboardEvent | null = null;

  press(event: KeyboardEvent): void {
    this.down = event;
    if (!event.code || event.code === 'Unidentified') this.named = false;
    else if (/^(Key|Digit)/.test(event.code) && !event.metaKey && !event.ctrlKey) this.named = true;
  }

  release({ code, timeStamp }: KeyboardEvent): void {
    const { down } = this;
    if (code !== down?.code) return;
    this.down = null;
    if (down.key.length === 1 && !down.metaKey && !down.ctrlKey) this.held = !!code && code !== 'Unidentified' && Math.round(timeStamp - down.timeStamp) > 1;
  }
}

/**
 * Ends a word before the keyboard goes on with it: at the end of its cell, at what a menu wrote in its place, after Undo
 * or a verdict on a suggestion, and where the next letters are to look different.
 */
function wordEnds(): Plugin<WordsEnded> {
  const keys = new KeysSeen();
  let composed = '';
  let touchedAt: number | null = null;
  let enteredAt = -Infinity;
  let focus: Focus | null = null;

  const endPicked = (view: EditorView, before: EditorState) => {
    if (view.composing) {
      focus?.rest(COMPOSED_MS, !keys.held);
      focus?.after(COMPOSED_MS / 2, () => endComposing(view, composed));
      if (!keys.held) focus?.holdCaret();
    } else if (endsInHangul(before.selection.$from.nodeBefore?.text)) {
      startAfresh();
    }
  };
  const startAfresh = () => {
    if (keys.named || keys.held) focus?.rest(WORD_MS);
    else focus?.turn();
  };

  return new Plugin<WordsEnded>({
    key: wordsKey,
    state: {
      init: () => ({ picked: 0, rewritten: 0, marked: 0 }),
      apply(tr, ended, before) {
        if (picksMarks(tr, before)) return { ...ended, marked: ended.marked + 1 };
        if (!tr.docChanged) return ended;
        if (picks(tr, before)) return { ...ended, picked: ended.picked + 1 };
        return rewrites(tr, before) ? { ...ended, rewritten: ended.rewritten + 1 } : ended;
      },
    },
    view: view => {
      const own = (focus = new Focus(view));
      return {
        update(_view, before) {
          const [now, was] = [wordsKey.getState(view.state)!, wordsKey.getState(before)!];
          if (now.picked !== was.picked && performance.now() - enteredAt > ENTER_MS) own.after(0, () => endPicked(view, before));
          if (view.composing) return;
          if (now.rewritten !== was.rewritten) own.after(0, startAfresh);
          else if (now.marked !== was.marked) own.after(0, () => own.turn());
        },
        destroy: () => own.destroy(),
      };
    },
    props: {
      handleDOMEvents: {
        compositionupdate(_view, event) {
          composed = event.data;
        },
        compositionend(view, event) {
          if (event.data) return;
          // Undoing while a word is composed leaves the keyboard on a word that is gone.
          let undone = false;
          const undo = ({ inputType }: InputEvent) => {
            undone ||= inputType === 'historyUndo';
          };
          view.dom.addEventListener('beforeinput', undo);
          focus?.after(0, () => {
            view.dom.removeEventListener('beforeinput', undo);
            if (!undone || !view.hasFocus()) return;
            focus?.rest(COMPOSED_MS, !keys.held);
            view.dom.ownerDocument.getSelection()?.removeAllRanges();
          });
        },
        keydown(view, event) {
          if (event.key === 'Enter') enteredAt = performance.now();
          const cell = keys.named && /^(Arrow|Tab$)/.test(event.key) ? cellWithWord(view.state) : null;
          keys.press(event);
          if (cell === null) return;
          focus?.after(0, () => {
            if (cellAround(view.state.selection.$from)?.pos !== cell) focus?.rest(WORD_MS);
          });
        },
        keyup(_view, event) {
          keys.release(event);
        },
        touchstart(_view, event) {
          touchedAt = event.timeStamp;
        },
        touchend(view, event) {
          // The menu a long press opens would end the word half way.
          const long = touchedAt !== null && event.timeStamp - touchedAt >= LONG_PRESS_MS;
          touchedAt = null;
          const inText = event.target instanceof Element && event.target.closest('[contenteditable]') === view.dom;
          if (long && inText && view.composing && event.cancelable) event.preventDefault();
        },
      },
    },
  });
}

/** Leaving the text half way through a word ends the word. */
function wordEndsWithFocus(): Plugin {
  let composed = '';
  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionupdate(_view, event) {
          composed = event.data;
        },
        blur(view) {
          if (!view.composing || view.hasFocus()) return;
          view.dom.ownerDocument.getSelection()?.removeAllRanges();
          setTimeout(() => endComposing(view, composed), 0);
        },
      },
    },
  });
}

/** The plugins this device's keyboard needs: none on most. */
export function touchKeyboard(device: Device): Plugin[] {
  if (isAppleTouch(device)) return [codeKeyboard(), wordEnds()];
  return isMacSafari(device) ? [wordEndsWithFocus()] : [];
}
