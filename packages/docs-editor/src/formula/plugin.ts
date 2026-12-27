/**
 * Draws the formulas in the text and keeps the caret, the keys and the mouse to them: over each closed one its source is
 * out of sight (it stays in the doc, so it is copied, found and commented on as text) with its drawing in front of it.
 */
import { announce, isApplePlatform } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { Slice, Fragment, type Node as PMNode } from 'prosemirror-model';
import { type EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { formulasReady, loadFormulas } from '../code/live.ts';
import { commentsKey } from '../comments/plugin.ts';
import { isSyncedTransaction } from '../editor/binding.ts';
import { isFormulaMark, isSuggestionMark, schema } from '../editor/schema.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { formulaKeyEdit, lineEndKey, openAtEnd, outOfFormulas, readKey, selectedFormula } from './caret.ts';
import { DRAWN, commentsOn, drawFormula } from './draw.ts';
import {
  type Formula,
  type Span,
  beginsWithFormula,
  closedFormulas,
  drawnFormulas,
  formulaKey,
  isOpenAnywhere,
  marksAtCaret,
  marksHeldBy,
  marksInFormula,
  nextOpen,
  openFormula,
  setOpen,
  startedFormula,
  withoutFormula,
} from './formulas.ts';
import { besideFormula, lineEdge } from './line-edge.ts';
import { turnBack, turnBeforeBreak, turnPasted, typeAfter } from './turn.ts';

const EMPTY = 'doc-formula-empty';

function drawEmpty(view: EditorView): HTMLElement {
  const element = view.dom.ownerDocument.createElement('code');
  element.className = EMPTY;
  element.contentEditable = 'false';
  return element;
}

/** A place for the caret after a drawing: without one the browser sets it over the drawing's end, or loses it. */
function drawStop(view: EditorView): HTMLElement {
  const stop = view.dom.ownerDocument.createElement('span');
  stop.className = 'doc-formula-stop';
  stop.contentEditable = 'false';
  return stop;
}

function drawSeparator(view: EditorView): HTMLElement {
  const image = view.dom.ownerDocument.createElement('img');
  image.className = 'ProseMirror-separator';
  image.alt = '';
  return image;
}

function decorationsOf(state: EditorState): DecorationSet {
  const found: Decoration[] = [];
  const open = openFormula(state);
  if (open) found.push(Decoration.inline(open.from, open.to, { class: 'doc-formula-open' }));
  const started = startedFormula(state);
  if (started !== null) found.push(Decoration.widget(started, drawEmpty, { side: 1, ignoreSelection: true, key: EMPTY }));
  const { from, to, empty } = state.selection;
  for (const formula of closedFormulas(state)) {
    const comments = commentsOn(state, formula);
    const picked = !empty && from <= formula.from && formula.to <= to;
    found.push(
      Decoration.inline(formula.from, formula.to, { class: picked ? 'doc-formula-source doc-formula-picked' : 'doc-formula-source', 'aria-hidden': 'true' }),
      Decoration.widget(formula.from, view => drawFormula(view.dom.ownerDocument, formula.tex, comments), {
        side: 1,
        ignoreSelection: true,
        marks: marksHeldBy(state.doc, formula),
        key: JSON.stringify([DRAWN, formulasReady(), formula.tex, comments]),
      }),
      Decoration.widget(formula.to, drawStop, { side: -1, marks: [], key: 'doc-formula-stop' }),
    );
    const next = state.doc.resolve(formula.to).nodeAfter;
    if (next && !next.isText) found.push(Decoration.widget(formula.to, drawSeparator, { side: -1, marks: [], raw: true, key: 'doc-formula-separator' }));
  }
  return found.length ? DecorationSet.create(state.doc, found) : DecorationSet.empty;
}

/** The decorations, kept while nothing they are made from has changed. */
function keptDecorations(): (state: EditorState) => DecorationSet {
  let kept: { from: unknown[]; set: DecorationSet } | null = null;
  return state => {
    if (!isOpenAnywhere(state) && !drawnFormulas(state.doc).length) return DecorationSet.empty;
    const comments = commentsKey.getState(state);
    const from = [state.doc, state.selection, formulaKey.getState(state), comments?.ranges, comments?.active, comments?.shown, formulasReady()];
    if (!kept || kept.from.some((value, index) => value !== from[index])) kept = { from, set: decorationsOf(state) };
    return kept.set;
  };
}

/** Asks for the renderer once there is a formula to draw, and draws again when it is here. */
function keepRenderer(view: EditorView): (view: EditorView) => void {
  let asked = false;
  const ask = (now: EditorView) => {
    if (asked || formulasReady() || !drawnFormulas(now.state.doc).length) return;
    asked = true;
    loadFormulas().then(
      () => {
        if (!view.isDestroyed) view.updateState(view.state);
      },
      () => {
        asked = false;
      },
    );
  };
  ask(view);
  return ask;
}

/** Formulas drawn in text that is only read, as in an earlier version: nothing opens. */
export function readFormulasPlugin(): Plugin<Span | null> {
  return new Plugin<Span | null>({
    key: formulaKey,
    state: { init: () => null, apply: () => null },
    props: { decorations: keptDecorations() },
    view: view => ({ update: keepRenderer(view) }),
  });
}

const formulaOf = (view: EditorView, drawing: Element): Formula | null => {
  const at = view.posAtDOM(drawing, 0);
  return closedFormulas(view.state).find(each => each.from <= at && at <= each.to) ?? null;
};

/** A slice as one line of LaTeX: its words, line breaks as spaces. */
function asLatex(state: EditorState, slice: Slice): Slice {
  const text = slice.content.textBetween(0, slice.content.size, ' ', ' ').replace(/\s*\r?\n\s*/g, ' ');
  return text ? new Slice(Fragment.from(schema.text(text, marksInFormula(state, openFormula(state)))), 0, 0) : Slice.empty;
}

/** The words of a slice, none of them LaTeX. */
function asText(slice: Slice): Slice {
  const strip = (content: Fragment): Fragment => {
    const nodes: PMNode[] = [];
    content.forEach(node => nodes.push(node.isText ? node.mark(withoutFormula(node.marks)) : node.copy(strip(node.content))));
    return Fragment.from(nodes);
  };
  return new Slice(strip(slice.content), slice.openStart, slice.openEnd);
}

/** Whether what is typed or pasted as text at the selection would take the look of a formula beside it. */
const atFormula = (state: EditorState): boolean => state.selection.$from.marks().some(isFormulaMark) || beginsWithFormula(state, state.selection.from, state.selection.to);

const inFormula = (state: EditorState): boolean => {
  const { from, to } = state.selection;
  const open = openFormula(state);
  return startedFormula(state) !== null || (!!open && open.from <= from && to <= open.to);
};

/** Takes in a caret that the browser moved for the key before: with a key held down, the next one comes before that is reported. */
const readCaret = (view: EditorView) => (view as unknown as { domObserver: { flush: () => void } }).domObserver.flush();

export function formulasPlugin(): Plugin<Span | null> {
  /** The mouse is down: a selection being dragged isn't moved under it. */
  let pressed = false;
  let pressedAt: number | null = null;
  /** What is being pasted comes as text, which takes the look of the words beside it. */
  let textPasted = false;

  const snap = (view: EditorView, cameFrom: number, x: number | null) =>
    outOfFormulas(view.state, cameFrom, formula => {
      if (x === null) return null;
      const drawing = [...view.dom.querySelectorAll(`.${DRAWN}`)].find(each => formulaOf(view, each)?.from === formula.from);
      const box = drawing?.getBoundingClientRect();
      if (!box) return null;
      const past = x > (box.left + box.right) / 2;
      return past === runsLeft(view) ? -1 : 1;
    });

  return new Plugin<Span | null>({
    key: formulaKey,
    state: {
      init: () => null,
      apply: (tr, open, _before, state) => nextOpen(tr, open, state),
    },
    appendTransaction(transactions, before, state) {
      const turned = turnPasted(transactions, state);
      if (turned) return turned;
      const moved = pressed || transactions.every(tr => isSyncedTransaction(tr)) ? null : outOfFormulas(state, before.selection.head);
      const marks = moved ? null : marksAtCaret(state);
      if (!moved && !marks) return null;
      return moved ? state.tr.setSelection(moved) : state.tr.setStoredMarks(marks);
    },
    props: {
      decorations: keptDecorations(),
      handleTextInput(view, from, to, text) {
        if (typeAfter(view, from, to, text)) return true;
        const { state } = view;
        if (from === to || suggestingNow() || !beginsWithFormula(state, from, to)) return false;
        const marks = withoutFormula(state.storedMarks ?? state.doc.resolve(from).marksAcross(state.doc.resolve(to)) ?? []);
        const tr = state.tr.replaceWith(from, to, schema.text(text, marks));
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + text.length)).scrollIntoView());
        return true;
      },
      handleKeyDown(view, event) {
        if (view.composing || isComposingKey(event)) return false;
        if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey && turnBack(view)) return true;
        const system = { apple: isApplePlatform(), rightToLeft: () => runsLeft(view) };
        const lineEnd = lineEndKey(event, system);
        if (lineEnd && toLineEnd(view, lineEnd, event.shiftKey)) return true;
        const key = readKey(event, system);
        const edit = key && formulaKeyEdit(view.state, key, { editable: view.editable, suggesting: suggestingNow() });
        if (edit) {
          view.dispatch(edit.scrollIntoView());
          return true;
        }
        if (event.key === 'Enter' && view.editable && !event.metaKey && !event.ctrlKey && !event.altKey) turnBeforeBreak(view);
        return false;
      },
      transformPastedText(text) {
        textPasted = true;
        return text;
      },
      transformPasted(slice, view) {
        const plain = textPasted;
        textPasted = false;
        if (!view.editable) return slice;
        if (inFormula(view.state)) return asLatex(view.state, slice);
        return plain && atFormula(view.state) ? asText(slice) : slice;
      },
      handleDOMEvents: {
        // Here and not in handleKeyDown, which the editor also asks about a key whose change it is just reading.
        keydown(view, event) {
          if (!view.composing && !isComposingKey(event)) readCaret(view);
          return false;
        },
        mousedown(view, event) {
          pressed = true;
          pressedAt = event.clientX;
          if (event.button !== 0 || !(event.target instanceof Element)) return false;
          return press(view, event, event.target);
        },
        click(view, event) {
          // A press on a drawing is handled here, so the thread it opens is too.
          const drawing = event.target instanceof Element ? event.target.closest(`.${DRAWN}`) : null;
          const formula = drawing && formulaOf(view, drawing);
          if (formula) view.someProp('handleClick', handle => handle(view, formula.from, event));
          return false;
        },
      },
    },
    view(editorView) {
      const ask = keepRenderer(editorView);
      const up = () => {
        if (!pressed) return;
        pressed = false;
        const x = pressedAt;
        // Once the browser and the editor have taken the click in.
        setTimeout(() => {
          if (editorView.isDestroyed) return;
          const moved = snap(editorView, editorView.state.selection.anchor, x);
          if (moved) editorView.dispatch(editorView.state.tr.setSelection(moved));
        }, 0);
      };
      const win = editorView.dom.ownerDocument.defaultView;
      win?.addEventListener('mouseup', up, true);
      win?.addEventListener('dragend', up, true);
      return {
        update(view, before) {
          ask(view);
          if (!view.hasFocus() || !view.editable || (before.selection.eq(view.state.selection) && before.doc.eq(view.state.doc) && formulaKey.getState(before) === formulaKey.getState(view.state))) return;
          const selected = selectedFormula(view.state);
          const was = selectedFormula(before);
          if (selected && !(was && was.from === selected.from && was.tex === selected.tex)) announce(uiText('Formula selected, press Enter to edit it'));
          else if (!selected && isOpenAnywhere(before) && !isOpenAnywhere(view.state)) announce(uiText('Left the formula'));
        },
        destroy() {
          win?.removeEventListener('mouseup', up, true);
          win?.removeEventListener('dragend', up, true);
        },
      };
    },
  });
}

/** Takes the caret to the end of its line when it stands beside a formula, or the end of the selection on that side. */
function toLineEnd(view: EditorView, way: -1 | 1, extend: boolean): boolean {
  const { selection, doc, tr } = view.state;
  if (!(selection instanceof TextSelection)) return false;
  const start = way > 0 ? selection.to : selection.from;
  if (!besideFormula(view, start)) return false;
  const end = lineEdge(view, start, way);
  // A selection only grows by it: the other end stays, whichever of them is the head.
  const [anchor, head] = !extend ? [end, end] : selection.head === start ? [selection.anchor, end] : [end, selection.head];
  view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, head)).scrollIntoView());
  return true;
}

/** Whether the line the caret is on runs from right to left, where the left arrow goes on in the text. */
function runsLeft(view: EditorView): boolean {
  const { $head } = view.state.selection;
  const block = $head.depth ? view.nodeDOM($head.before()) : null;
  return getComputedStyle(block instanceof HTMLElement ? block : view.dom).direction === 'rtl';
}

/** A press on a formula selects it, a second one opens it, a third in an open one selects its paragraph; a press past it closes it. */
function press(view: EditorView, event: MouseEvent, target: Element): boolean {
  const { state } = view;
  // Focus first: what is said of a selection is said only where the person is.
  const take = (edit: (now: EditorState) => Transaction): boolean => {
    event.preventDefault();
    view.focus();
    view.dispatch(edit(view.state));
    return true;
  };
  const selectAll = ({ from, to }: Span) => (now: EditorState) => setOpen(now.tr.setSelection(TextSelection.create(now.doc, from, to)), null);
  const drawing = target.closest(`.${DRAWN}`);
  if (!drawing) {
    if (target.closest(`.${EMPTY}`)) {
      event.preventDefault();
      view.focus();
      return true;
    }
    if (!isOpenAnywhere(state)) return false;
    const open = openFormula(state);
    if (open && target.closest('.doc-formula-open')) {
      const $open = state.doc.resolve(open.from);
      return event.detail === 3 && take(selectAll({ from: $open.start(), to: $open.end() }));
    }
    view.dispatch(setOpen(state.tr, null));
    return false;
  }
  const formula = formulaOf(view, drawing);
  if (!formula || event.shiftKey) return false;
  if (!view.editable) {
    if (target.closest('a')) return false;
    return take(selectAll(formula));
  }
  if (event.detail === 2) return take(now => openAtEnd(now, formula));
  if (inSuggestion(state.doc, formula)) return false;
  return take(selectAll(formula));
}

const inSuggestion = (doc: PMNode, { from }: Span): boolean => !!doc.nodeAt(from)?.marks.some(isSuggestionMark);
