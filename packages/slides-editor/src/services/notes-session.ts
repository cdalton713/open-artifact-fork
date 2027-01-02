/**
 * Editing the speaker notes of one slide in place. The browser types; every
 * command works on the stored notes and draws them again. The field may be in
 * a pop-up of the show, so its own document is used throughout.
 */

import {
  LIMITS,
  indentNoteItems,
  moveNoteSpan,
  noteEdges,
  pickedNoteList,
  sameNotes,
  serializeNoteLines,
  setNoteList,
  shiftNoteItems,
  toggleNoteMark,
  type NoteListKind,
  type NoteMark,
  type NoteSpan,
  type NotesState,
} from '@openartifactsai/slides-core';
import { announce, isApplePlatform } from '@openartifactsai/editor-kit';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { uiText } from '../i18n/locale.ts';
import { NoteSteps, runsOn } from '../lib/note-steps.ts';
import { noteCaretBox, noteOffsetAt, noteRange, noteSpan, notesMarkup, readNotes, selectNotes, showNoteCaret } from '../lib/notes-dom.ts';
import { caretStartsItem, endOfNotes, listLevelWords, notesAfterInput, spanAfterOutsideEdit } from '../lib/notes-field.ts';
import { notesFromMarkup, pasteNotes } from '../lib/notes-paste.ts';
import { commandLetter, layerMoveKey, undoRedoKey } from '../lib/shortcut-keys.ts';
import { listKey } from '../lib/text-keys.ts';

/** What a notes field tells the editor around it. */
export interface NotesHost {
  readOnly: boolean;
  /** The notes as they are to be stored. */
  onNotes: (notes: string) => void;
  /** Words were left out, for the notes are full. */
  onFull: () => void;
  /** The focus came into the field, or left both the field and its format strip. */
  onVisit: (visiting: boolean) => void;
  /** Escape was pressed in the field. */
  onEscape: () => void;
  /** The selection, or the words in it, may have changed. */
  onPicked: () => void;
  /** The caret moved by typing or by key. Without it the field scrolls the caret into view after a command. */
  onCaret?: (caret: DOMRect) => void;
}

/** An Escape this soon after an input method closed is the one that closed it. */
const AFTER_COMPOSING_MS = 50;

const sameSpan = (a: NoteSpan, b: NoteSpan): boolean => a[0] === b[0] && a[1] === b[1];
const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;

export class NotesSession {
  readonly root: HTMLElement;
  /** The format strip, while it is up. */
  strip: HTMLElement | null = null;
  /** True while the focus is in the field or its strip. */
  visiting = false;
  /** The notes as last stored or shown, and the selection in them. */
  state: NotesState = { notes: '', span: [0, 0] };

  private readonly doc: Document;
  private readonly host: { readonly current: NotesHost };
  private readonly listeners = new AbortController();
  private readonly steps = new NoteSteps();
  private slideId: string;
  /** Tab indents once the person has pressed or typed in the field; before that it only passes through. */
  private engaged = false;
  private composing = false;
  private composedAt = -Infinity;
  private pointerHeld = false;
  /** The key that opened the field may still be down: its repeats are not for the notes. */
  private keyHeld = false;
  private dragging = false;
  private plainAsked = false;
  /** One of the browser's own editing commands runs at the field's request. */
  private commanding = false;

  constructor(root: HTMLElement, slideId: string, notes: string, host: { readonly current: NotesHost }) {
    this.root = root;
    this.doc = root.ownerDocument;
    this.slideId = slideId;
    this.host = host;
    this.draw({ notes, span: [0, 0] });
    this.listen();
  }

  /** Lets go of the field. */
  end(): void {
    this.listeners.abort();
  }

  /** Shows notes that were changed elsewhere, or those of another slide. */
  show(slideId: string, notes: string): void {
    const turned = slideId !== this.slideId;
    // Notes of blank lines alone are stored as none; the lines stay while they are being written.
    const blank = this.visiting && !this.state.notes.trim() && !notes.trim();
    if (!turned && (this.composing || blank || sameNotes(this.state.notes, notes))) return;
    this.slideId = slideId;
    this.composing = false;
    this.steps.clear();
    const end = endOfNotes(notes);
    this.draw({ notes, span: turned ? [end, end] : spanAfterOutsideEdit(this.state, notes) });
  }

  /** Puts the caret in the field to write at an offset of the drawn text. */
  open(at: number): void {
    const end = Math.min(at, endOfNotes(this.state.notes));
    this.state = { ...this.state, span: [end, end] };
    this.keyHeld = true;
    this.restore();
    this.followCaret(true);
  }

  /** Gives the field the focus back, with the selection it had. */
  restore(): void {
    const { span } = this.state;
    this.engaged = true;
    this.root.focus({ preventScroll: true });
    selectNotes(this.root, span);
    this.state = { ...this.state, span };
  }

  /** The box of the selected words while they can be formatted, or null. */
  pickedBox(): DOMRect | null {
    const [from, to] = noteEdges(this.state.span);
    if (from === to || !this.visiting || this.composing || this.host.current.readOnly) return null;
    const box = noteRange(this.root, from, to).getBoundingClientRect();
    return box.width > 0 || box.height > 0 ? box : null;
  }

  /** Bold or italic, for the selected words or for the next ones typed. */
  mark(mark: NoteMark): void {
    const { notes, span } = this.look();
    if (span[0] !== span[1]) return this.change({ notes: toggleNoteMark(notes, span, mark), span });
    this.command('styleWithCSS', 'false');
    this.command(mark);
  }

  setList(kind: NoteListKind | null): void {
    const { notes, span } = this.look();
    this.change({ notes: setNoteList(notes, span, kind), span });
  }

  step(direction: 'undo' | 'redo'): void {
    const state = this.steps.step(direction, this.look());
    if (!state) return;
    this.draw(state);
    this.followCaret(true);
    this.host.current.onNotes(state.notes);
  }

  /** Ends the visit once the focus is in neither the field nor its strip. */
  checkFocus(): void {
    if (this.listeners.signal.aborted) return;
    const { activeElement } = this.doc;
    const here = activeElement === this.root || Boolean(activeElement && this.strip?.contains(activeElement));
    if (this.visiting && !here) {
      this.visiting = false;
      this.host.current.onVisit(false);
    }
    this.host.current.onPicked();
  }

  private listen(): void {
    const { root, doc } = this;
    const { signal } = this.listeners;
    const on = <K extends keyof HTMLElementEventMap>(type: K, run: (event: HTMLElementEventMap[K]) => void): void => root.addEventListener(type, run, { signal });

    on('beforeinput', (event) => this.beforeInput(event));
    on('input', (event) => {
      const { inputType, data, isComposing } = event as InputEvent;
      if (this.composing || isComposing) this.showHint();
      else this.takeInput(inputType, data);
    });
    on('compositionstart', () => {
      this.look();
      this.composing = true;
      this.host.current.onPicked();
    });
    on('compositionend', (event) => this.endComposing(event.data));
    on('keydown', (event) => this.key(event));
    on('paste', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.clipboardData && !this.host.current.readOnly) this.insert(event.clipboardData, this.plainAsked, this.look());
      this.plainAsked = false;
    });

    on('mousedown', () => {
      this.engaged = true;
    });
    on('pointerdown', () => {
      this.pointerHeld = true;
    });
    for (const type of ['pointerup', 'pointercancel', 'dragend'] as const) {
      doc.addEventListener(type, () => { this.pointerHeld = false; }, { capture: true, signal });
    }

    on('focus', () => {
      if (this.visiting) return;
      this.visiting = true;
      this.host.current.onVisit(true);
    });
    on('blur', () => {
      this.endComposing(null);
      // Another window took the focus: the field is still the one written in.
      if (doc.activeElement !== root) this.engaged = false;
      setTimeout(() => this.checkFocus());
    });
    doc.addEventListener('selectionchange', () => {
      if (this.composing || doc.activeElement !== root) return;
      const before = this.state.span;
      const { span } = this.look();
      this.host.current.onPicked();
      const pickedAll = span[0] !== span[1] && span[0] !== before[0] && span[1] !== before[1];
      if (!sameSpan(before, span) && !pickedAll && !this.pointerHeld) this.followCaret(false);
    }, { signal });

    on('dragstart', () => {
      this.dragging = true;
    });
    on('dragend', () => {
      this.dragging = false;
    });
    // Files are not for the notes, nor for the slide the notes are under.
    for (const type of ['dragenter', 'dragover'] as const) {
      on(type, (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer!.dropEffect = 'none';
      });
    }
    on('drop', (event) => this.drop(event));
  }

  /** The selection as it is now. Typing after the caret was moved is another undo step. */
  private look(): NotesState {
    const span = noteSpan(this.root);
    if (span && !sameSpan(span, this.state.span)) {
      this.state = { ...this.state, span };
      this.steps.pause();
    }
    return this.state;
  }

  private draw(state: NotesState): void {
    this.root.innerHTML = notesMarkup(state.notes);
    this.state = state;
    if (this.doc.activeElement === this.root) selectNotes(this.root, state.span);
    this.showHint();
    this.host.current.onPicked();
  }

  /** Marks the field empty, for its hint to show: also while an input method is still at the first word. */
  private showHint(): void {
    const { root } = this;
    root.toggleAttribute('data-blank', root.textContent === '' && !root.querySelector('li') && root.childElementCount < 2);
  }

  /** Tells where the caret is, or scrolls to it when nobody asked to be told. */
  private followCaret(drawn: boolean): void {
    if (this.doc.activeElement !== this.root) return;
    const { onCaret } = this.host.current;
    if (!onCaret) return drawn ? showNoteCaret(this.root) : undefined;
    const caret = noteCaretBox(this.root);
    if (caret) onCaret(caret);
  }

  private isOver(notes: string): boolean {
    return notes.length > Math.max(LIMITS.notes, this.state.notes.length);
  }

  /** Makes a command's change, a step of its own. */
  private change(next: NotesState): void {
    const before = this.state;
    if (this.isOver(next.notes)) return this.host.current.onFull();
    if (next.notes !== before.notes) this.steps.record(before, false);
    this.draw(next);
    this.followCaret(true);
    if (next.notes !== before.notes) this.host.current.onNotes(next.notes);
  }

  private command(name: string, value?: string): void {
    this.commanding = true;
    this.doc.execCommand(name, false, value);
    this.commanding = false;
  }

  private beforeInput(event: InputEvent): void {
    if (this.commanding) return;
    if (this.host.current.readOnly) return event.preventDefault();
    this.engaged = true;
    if (this.composing || event.isComposing) return;
    this.look();
    const { inputType } = event;
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      event.preventDefault();
      this.step(inputType === 'historyUndo' ? 'undo' : 'redo');
    } else if (inputType === 'insertLineBreak') {
      event.preventDefault();
      this.command('insertParagraph');
    } else if (inputType.startsWith('format')) {
      event.preventDefault();
      if (inputType === 'formatBold') this.mark('bold');
      if (inputType === 'formatItalic') this.mark('italic');
    }
  }

  private endComposing(data: string | null): void {
    if (!this.composing) return;
    this.composing = false;
    this.composedAt = performance.now();
    this.takeInput('insertCompositionText', data);
  }

  /** Reads what the browser has just done to the field. */
  private takeInput(type: string, data: string | null): void {
    const { root, state: before } = this;
    if (this.host.current.readOnly) return this.draw(before);
    if (type === 'insertParagraph') this.itemAtCaret()?.removeAttribute('value');
    const { rows } = readNotes<Node>(root);
    const next = notesAfterInput(before.notes, rows, { type, data, span: noteSpan(root) ?? before.span });
    if (this.isOver(next.notes)) return this.takeWhatFits(data ?? '');

    if (next.notes !== before.notes) {
      this.steps.record(before, runsOn(type));
      if (next.typed !== undefined) this.steps.record({ notes: next.typed, span: noteSpan(root) ?? before.span }, false);
    }
    const drawn = next.notes === serializeNoteLines(rows) && !root.querySelector('ul > li[value]');
    if (drawn) {
      this.state = { notes: next.notes, span: next.span };
      this.showHint();
      this.host.current.onPicked();
    } else {
      this.draw({ notes: next.notes, span: next.span });
    }
    this.followCaret(!drawn);
    if (next.notes !== before.notes) this.host.current.onNotes(next.notes);
  }

  /** Takes back an input that went past the limit, but for the letters there is room for. */
  private takeWhatFits(typed: string): void {
    this.host.current.onFull();
    this.change(typed ? pasteNotes(this.state, { rows: null, plain: typed, marked: false }, LIMITS.notes).state : this.state);
  }

  /** A new item made with Enter starts with the number of the one it came from. */
  private itemAtCaret(): Element | null {
    const node = this.doc.getSelection()?.anchorNode;
    const element = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
    return element?.closest('li') ?? null;
  }

  /** Puts pasted or dropped words in place of the selection. */
  private insert(data: DataTransfer, plainAsked: boolean, at: NotesState): void {
    const html = plainAsked ? '' : data.getData('text/html');
    const body = html ? new DOMParser().parseFromString(html, 'text/html').body : null;
    const plain = data.getData('text/plain') || (body?.textContent ?? '');
    const { state, cut } = pasteNotes(at, { rows: body && notesFromMarkup<Node>(body), plain, marked: !html && !plainAsked }, LIMITS.notes);
    if (cut) this.host.current.onFull();
    if (state.notes !== at.notes) this.change(state);
  }

  private drop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const { dataTransfer, clientX, clientY } = event;
    const place = noteOffsetAt(this.root, clientX, clientY);
    if (!dataTransfer || carriesFiles(event) || place === null || this.host.current.readOnly) return;
    const { notes, span } = this.look();
    this.root.focus({ preventScroll: true });
    this.engaged = true;
    if (this.dragging) {
      const moved = moveNoteSpan(notes, span, place, isApplePlatform() ? event.altKey : event.ctrlKey);
      if (moved) this.change(moved);
      else selectNotes(this.root, span);
    } else {
      this.state = { notes, span: [place, place] };
      this.insert(dataTransfer, false, this.state);
    }
    this.dragging = false;
  }

  /** Indents the picked items by key. False when the selection is in no list. */
  private indent(by: 1 | -1): boolean {
    const { notes, span } = this.look();
    const indented = indentNoteItems(notes, span, by);
    if (!indented) return false;
    if (indented.moved) this.change({ notes: indented.notes, span });
    announce(indented.moved ? listLevelWords(indented.level, indented.carried) : uiText('This item can\u2019t move. Escape ends the edit.'));
    return true;
  }

  private escape(event: KeyboardEvent): void {
    event.stopPropagation();
    if (this.composing || isComposingKey(event) || performance.now() - this.composedAt < AFTER_COMPOSING_MS) return;
    event.preventDefault();
    this.host.current.onEscape();
  }

  private key(event: KeyboardEvent): void {
    const { key, shiftKey, altKey } = event;
    const mod = event.metaKey || event.ctrlKey;
    this.plainAsked = mod && shiftKey && !altKey && (event.code === 'KeyV' || key.toLowerCase() === 'v');
    if (event.repeat && this.keyHeld) event.preventDefault();
    this.keyHeld &&= event.repeat;
    if (event.defaultPrevented) return;
    if (key === 'Escape') return this.escape(event);
    if (this.host.current.readOnly || this.composing || isComposingKey(event)) return;

    const apple = isApplePlatform();
    const history = undoRedoKey(event);
    const letter = shiftKey ? null : commandLetter(event);
    const list = listKey(event, apple);
    const bracket = layerMoveKey(event, apple);
    if (history) {
      event.preventDefault();
      event.stopPropagation();
      this.step(history);
    } else if (letter === 'b' || letter === 'i') {
      event.preventDefault();
      if (!event.repeat) this.mark(letter === 'b' ? 'bold' : 'italic');
    } else if (list) {
      event.preventDefault();
      if (event.repeat) return;
      const kind = list === 'ol' ? 'number' : 'bullet';
      const { notes, span } = this.look();
      this.setList(pickedNoteList(notes, span) === kind ? null : kind);
    } else if (bracket === 'forward' || bracket === 'backward') {
      event.preventDefault();
      this.indent(bracket === 'forward' ? 1 : -1);
    } else if (mod) {
      return;
    } else if (key === 'Enter' && (altKey || shiftKey)) {
      event.preventDefault();
      this.look();
      this.command('insertParagraph');
    } else if (key === 'Tab' && !altKey && this.engaged) {
      if (this.indent(shiftKey ? -1 : 1)) event.preventDefault();
    } else if (key === 'Backspace' && !altKey && caretStartsItem(this.look())) {
      event.preventDefault();
      const { notes, span } = this.state;
      this.change({ notes: shiftNoteItems(notes, span, -1), span });
    }
  }
}
