/**
 * Keys pressed after a comment or link box is asked for and before its field can have the focus: a hidden field takes
 * none, and the box is hidden until it is drawn and placed. They would go into the text (over the words selected). A
 * field out of sight takes them instead, and the box's own field gets them, with the selection, as it takes the focus.
 */
import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { writeText } from '../selbar/copy-link.ts';
import { currentView } from './format.ts';
import { type HeldBox, heldAct, heldWords } from './held-words.ts';

export interface BoxWithKeys {
  /** Asks for the box, on what is selected; false when there is none to open. */
  open(): boolean;
  /** Closes it before it came up. */
  close(): void;
  /** It is still coming up. */
  coming(): boolean;
}

interface Holding {
  box: HeldBox;
  field: HTMLTextAreaElement;
  /** Enter was the last key. */
  entered: boolean;
  /** The address pasted, when nothing else is held: it is not searched for among the headings. */
  pasted: string | null;
  composing: boolean;
  readPaste: ((data: DataTransfer) => string | null) | undefined;
  /** Says that the box is on its way. */
  slow: ReturnType<typeof setTimeout>;
  late: ReturnType<typeof setTimeout>;
}

type BoxField = HTMLInputElement | HTMLTextAreaElement;

/** A box usually comes sooner: said then, “Loading…” would be heard over the box's own name. */
const SLOW = 300;
/** A box that isn't up by then won't be. */
const COMES_WITHIN = 30_000;
/** How many frames a field is offered the focus, with no keys held for it. */
const FOCUS_TRIES = 20;
const PLAIN_WORDS = 'held-keys-plain';
const NOT_SENT = 'held-keys-not-sent';

const boxes: Partial<Record<HeldBox, BoxWithKeys>> = {};
let holding: Holding | null = null;

export function provideBoxWithKeys(box: HeldBox, its: BoxWithKeys): void {
  boxes[box] = its;
}

const nameOf = (box: HeldBox): string => (box === 'comment' ? uiText('Comment') : uiText('Link'));

/**
 * Holds what is typed from now on for `box`, until {@link focusBoxField} gives its field the focus. Only while the text
 * (or nothing) has the keyboard: a menu or a bar keeps its own. `readPaste`: what a paste is, for a box that reads it
 * as other than its text.
 */
export function holdKeysFor(box: HeldBox, readPaste?: Holding['readPaste']): void {
  if (holding) {
    holding.box = box;
    holding.readPaste = readPaste;
    holding.field.setAttribute('aria-label', nameOf(box));
    return;
  }
  const active = document.activeElement;
  if (!document.hasFocus() || (active && active !== document.body && !currentView()?.dom.contains(active))) return;
  const field = document.createElement('textarea');
  field.setAttribute('aria-label', nameOf(box));
  field.setAttribute('data-held-keys', '');
  field.tabIndex = -1;
  field.autocomplete = 'off';
  field.spellcheck = false;
  Object.assign(field.style, { position: 'fixed', top: '50%', left: '50%', width: '1px', height: '1px', padding: '0', border: '0', opacity: '0', resize: 'none', pointerEvents: 'none', fontSize: '16px' });
  field.addEventListener('keydown', onKey);
  field.addEventListener('paste', onPaste);
  field.addEventListener('compositionstart', () => composing(true));
  field.addEventListener('compositionend', () => composing(false));
  // A click elsewhere can close the box.
  field.addEventListener('blur', () => requestAnimationFrame(dropIfClosed));
  document.body.append(field);
  holding = { box, field, entered: false, pasted: null, composing: false, readPaste, slow: setTimeout(() => announce(uiText('Loading…')), SLOW), late: setTimeout(giveUp, COMES_WITHIN) };
  field.focus({ preventScroll: true });
}

function composing(now: boolean): void {
  if (holding) holding.composing = now;
}

function end({ slow, late, field }: Holding): void {
  clearTimeout(slow);
  clearTimeout(late);
  holding = null;
  field.remove();
}

/** The box won't come up: what was typed for it is shown, to copy, and the text has the keyboard again. */
function drop(held: Holding): void {
  const words = wordsHeld(held).text.trim();
  const focused = document.activeElement === held.field;
  const view = currentView();
  end(held);
  if (focused && view?.editable) view.focus();
  if (!words) return;
  toast.close(NOT_SENT);
  toast.add({ id: NOT_SENT, title: uiText('Not sent'), description: words, timeout: 0, actionProps: { children: uiText('Copy'), onClick: () => void writeText(words).then(() => toast.close(NOT_SENT), () => {}) } });
}

function dropIfClosed(): void {
  if (holding && !boxes[holding.box]?.coming()) drop(holding);
}

function giveUp(): void {
  if (!holding) return;
  boxes[holding.box]?.close();
  drop(holding);
}

const wordsHeld = ({ box, field, entered }: Holding) => heldWords({ value: field.value, start: field.selectionStart, end: field.selectionEnd, entered }, box);

function insert(field: HTMLTextAreaElement, text: string): void {
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
}

function sayPlainOnly(title: string): void {
  toast.close(PLAIN_WORDS);
  toast.add({ id: PLAIN_WORDS, title });
}

function onKey(event: KeyboardEvent): void {
  event.stopPropagation();
  // Closed another way: the key goes on to the text.
  dropIfClosed();
  if (!holding) return;
  const act = heldAct(event);
  if (act === 'alone') return;
  const { field, box } = holding;
  if (act === 'enter') {
    event.preventDefault();
    if (!event.repeat && field.value.trim()) holding.entered = true;
    return;
  }
  if (holding.entered) {
    // More after Enter: it was between two words.
    holding.entered = false;
    field.setSelectionRange(field.value.length, field.value.length);
    insert(field, ' ');
  }
  if (act === 'types') return;
  event.preventDefault();
  if (act === 'space') insert(field, ' ');
  else if (act === 'format') sayPlainOnly(uiText('Formatting wasn’t applied.'));
  else if (act === 'leave') giveUp();
  else if (act !== box) {
    boxes[box]?.close();
    if (!boxes[act]?.open()) drop(holding);
  }
}

function onPaste(event: ClipboardEvent): void {
  if (!holding || !event.clipboardData) return;
  const href = holding.readPaste?.(event.clipboardData);
  if (href) {
    event.preventDefault();
    insert(holding.field, href);
    if (holding.field.value === href) holding.pasted = href;
    return;
  }
  if (event.clipboardData.getData('text/plain')) return;
  event.preventDefault();
  sayPlainOnly(uiText('Only text can be pasted into comments and links.'));
}

/** As if typed: the box hears of it as of any other change. */
function type(field: BoxField, text: string): void {
  field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Gives a box's field the focus once it can take it, with the keys held for `box`: `ready` puts its selection where
 * typing starts, and `pasted` hears of an address that came whole. Tries for some frames, or as long as keys are held.
 * The returned function stops it.
 */
export function focusBoxField(box: HeldBox | null, find: () => BoxField | null, ready: (field: BoxField) => void, pasted?: (address: string) => void): () => void {
  let frame = 0;
  let tries = 0;
  const take = () => {
    const field = find();
    if (!field) return;
    const held = holding?.box === box ? holding : null;
    // Moving the focus would cut short a word being composed.
    if (!held?.composing) {
      field.focus({ preventScroll: true });
      if (document.activeElement === field) {
        ready(field);
        if (held) pour(held, field, pasted);
        return;
      }
    }
    if (++tries < FOCUS_TRIES || held) frame = requestAnimationFrame(take);
  };
  take();
  return () => cancelAnimationFrame(frame);
}

function pour(held: Holding, field: BoxField, pasted?: (address: string) => void): void {
  const words = wordsHeld(held);
  const address = held.pasted === held.field.value ? held.pasted : null;
  end(held);
  if (!words.text) return;
  const at = field.selectionStart ?? 0;
  type(field, words.text);
  field.setSelectionRange(at + words.start, at + words.end);
  if (address && pasted) pasted(address);
  // Once the box has drawn the words.
  if (words.sends) requestAnimationFrame(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })));
}
