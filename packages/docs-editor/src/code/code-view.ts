/**
 * A code block on the page. A plain one is its code, with its language and Copy at the corners. A live one (a table, a
 * formula, a preview, a diagram) shows its rendering; its source is closed until Source opens it under the rendering.
 */
import { uiText } from '@openartifactsai/ui/language';
import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import type { Decoration, DecorationSource, EditorView, NodeView, ViewMutationRecord } from 'prosemirror-view';
import { createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { PHONE_QUERY } from '../app/media.ts';
import { commentsKey, isDraft } from '../comments/plugin.ts';
import { docComments, setActive, useCommentUi } from '../comments/store.ts';
import { CodeBar } from './CodeBar.tsx';
import { type SourceClosed, besideClosed } from './closed-source.ts';
import { copySource } from './code-actions.ts';
import { codeWidth } from './code-width.ts';
import { isPageContents } from './contents.ts';
import { diagramSize, largerDrawing } from './diagram-size.ts';
import { LiveDrawing } from './drawing.ts';
import { type CommentMark, DrawnMarks } from './drawn-marks.ts';
import { DrawnPress } from './drawn-press.ts';
import type { Span } from './diagram-source.ts';
import { highlightOf } from './highlight-plugin.ts';
import { type LiveKind, drawnName, isUntagged, liveKind } from './languages.ts';
import { markedRange } from './render-error.ts';
import { DrawnSource, placeInSource, savedSource, sourcePending, sourceRuns } from './source-text.ts';
import { forgetSource, openDiagram, setSourceOpen, setWrap, sourceOpen, useCodeBlocks, wrapChosen } from './store.ts';

/** How long Copy shows its check. */
const COPIED_MS = 1200;

let unsaved = 0;

const phone = window.matchMedia(PHONE_QUERY);

const shownIn = new WeakMap<EditorView, Set<CodeBlockView>>();
const byElement = new WeakMap<Element, CodeBlockView>();

/** The code blocks an editor shows. */
export const codeBlocksIn = (view: EditorView): ReadonlySet<CodeBlockView> => shownIn.get(view) ?? new Set();

export const codeBlockOf = (element: Element): CodeBlockView | null => byElement.get(element) ?? null;

/** The block whose rendering holds the selection, though its source is closed. */
export function heldIn(view: EditorView): CodeBlockView | null {
  for (const block of codeBlocksIn(view)) if (block.press.holds(view.state.selection)) return block;
  return null;
}

/** Where a range of a closed source is on its drawing, when that is what holds it. */
export function drawnBox(view: EditorView, range: Span): DOMRect | null {
  for (const block of codeBlocksIn(view)) {
    const box = block.press.box(range);
    if (box) return box;
  }
  return null;
}

/** Where a thread shows on the rendering of a live block that holds `pos`; the block itself when nothing in it does. */
export function drawnThreadBox(view: EditorView, id: string, pos: number): DOMRect | null {
  for (const block of codeBlocksIn(view)) {
    if (!block.live || block.pos === undefined || pos <= block.pos || pos >= block.pos + block.node.nodeSize) continue;
    return block.marks.boxOf(id) ?? block.dom.getBoundingClientRect();
  }
  return null;
}

/** Which blocks of `view` have a closed source. */
export const closedIn =
  (view: EditorView): SourceClosed =>
  pos => {
    for (const block of codeBlocksIn(view)) if (block.closed && block.pos === pos) return true;
    return false;
  };

const isActive = (decorations: readonly Decoration[]) => decorations.some(decoration => (decoration.spec as { codeActive?: boolean }).codeActive === true);

function hasComments(inner: DecorationSource): boolean {
  let found = false;
  inner.forEachSet(set => {
    found ||= set.find(undefined, undefined, spec => 'range' in spec).length > 0;
  });
  return found;
}

const part = (className: string, editable = false): HTMLElement => {
  const made = document.createElement('div');
  made.className = className;
  if (!editable) made.contentEditable = 'false';
  return made;
};

export class CodeBlockView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  node: PMNode;
  readonly view: EditorView;
  readonly marks: DrawnMarks;
  readonly press: DrawnPress;
  private readonly getPos: () => number | undefined;
  private readonly bar = part('code-block-bar');
  private readonly pane = part('code-block-render');
  private readonly source = part('code-block-source', true);
  private readonly sourceHead = part('code-block-source-head');
  private readonly pre = document.createElement('pre');
  private readonly errorBar = part('code-block-error');
  private readonly root: Root;
  private readonly localKey = `unsaved-${++unsaved}`;
  private readonly unsubscribe: () => void;
  private readonly fonts = (): void => this.measure();
  private readonly fits = (): void => this.draw();
  private drawing: LiveDrawing | null = null;
  /** The source with its waiting suggestions, for reading while the source is closed. */
  private savedCopy: HTMLElement | null = null;
  private active: boolean;
  /** Words of the code carry a comment. */
  private commented: boolean;
  private kind: LiveKind | null = null;
  private wasOpen = false;
  private copied = false;
  private copiedTimer = 0;
  private languagesOpen = false;
  private error: { from: number; to: number } | null = null;
  private measured: string | null = null;
  private marked = '';

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[], inner: DecorationSource) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.active = isActive(decorations);
    this.commented = hasComments(inner);
    this.dom = part('code-block', true);
    this.contentDOM = document.createElement('code');
    // Code is no prose: nothing corrects it or starts its lines with a capital.
    for (const name of ['autocorrect', 'autocapitalize']) this.contentDOM.setAttribute(name, 'off');
    this.contentDOM.spellcheck = false;
    this.pre.append(this.contentDOM);
    this.source.append(this.sourceHead, this.pre);
    this.dom.append(this.bar, this.pane, this.source, this.errorBar);
    this.errorBar.addEventListener('mousedown', this.toError);
    this.marks = new DrawnMarks(this.dom, this.pane);
    this.press = new DrawnPress(this, this.pane);
    this.root = createRoot(this.bar);
    let views = shownIn.get(view);
    if (!views) shownIn.set(view, (views = new Set()));
    views.add(this);
    byElement.set(this.dom, this);
    this.unsubscribe = useCodeBlocks.subscribe((state, before) => {
      if (state.sourceOpen[this.key] !== before.sourceOpen[this.key] || state.wrap[this.key] !== before.wrap[this.key]) this.draw();
    });
    phone.addEventListener('change', this.fits);
    document.fonts?.addEventListener('loadingdone', this.fonts);
    this.draw();
  }

  /** Where the block is in the doc. */
  get pos(): number | undefined {
    return this.getPos();
  }

  get live(): LiveKind | null {
    return this.kind;
  }

  /** The source shows: always, for a plain block. */
  get sourceShown(): boolean {
    return !this.kind || sourceOpen(this.key);
  }

  /** The block is drawn and its source is closed. */
  get closed(): boolean {
    return !this.sourceShown;
  }

  /**
   * Long lines of code wrap: as the reader said, and until then everywhere but on a phone, which keeps them whole unless
   * comments or suggested changes on them would be out of sight.
   */
  get wraps(): boolean {
    const whole = phone.matches && !this.kind && !isUntagged(this.node.attrs.language as string | null) && !this.commented && !sourcePending(this.node);
    return wrapChosen(this.key) ?? !whole;
  }

  /** The part of the source to underline as wrong. */
  get errorAt(): { from: number; to: number } | null {
    return this.sourceShown ? this.error : null;
  }

  /** The diagram drawn now, broken or not. */
  get diagram(): SVGSVGElement | null {
    return this.kind === 'mermaid' ? (this.drawing?.diagram ?? null) : null;
  }

  private get key(): string {
    return (this.node.attrs.bid as string | null) ?? this.localKey;
  }

  private get empty(): boolean {
    return this.node.textContent.trim() === '';
  }

  private get holdsSelection(): boolean {
    const { from, to } = this.view.state.selection;
    const pos = this.pos;
    return pos !== undefined && from > pos && to < pos + this.node.nodeSize;
  }

  /** The comments on the source, each with all it covers of it. */
  private get comments(): CommentMark[] {
    const { pos } = this;
    const state = commentsKey.getState(this.view.state);
    if (pos === undefined || !state?.shown) return [];
    const marks = new Map<string, CommentMark>();
    for (const range of state.ranges) {
      const from = Math.max(0, range.from - pos - 1);
      const to = Math.min(this.node.content.size, range.to - pos - 1);
      if (from >= to || range.kind === 'cell') continue;
      const before = marks.get(range.id);
      const look = range.light ? 'light' : range.id === state.active ? 'active' : 'open';
      marks.set(range.id, { id: range.id, look, from: Math.min(from, before?.from ?? from), to: Math.max(to, before?.to ?? to) });
    }
    return [...marks.values()].sort((a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : 1));
  }

  /** What a thread covers of the source. */
  threadRange(id: string): Span | null {
    return this.comments.find(comment => comment.id === id) ?? null;
  }

  /** The thread under a press on the rendering. */
  threadAt(event: MouseEvent): string | null {
    const id = this.marks.threadAt(event.target instanceof Element ? event.target : null, event.clientX, event.clientY);
    return id && !isDraft(id) ? id : null;
  }

  /** Opens a pressed thread; a press beside the comments closes the open one. */
  openThread(id: string | null): void {
    const state = commentsKey.getState(this.view.state);
    const { active } = docComments.store.getState();
    if (!state?.shown || (id === null && (!active || this.marks.ringed.has(active)))) return;
    const place = state.ranges.find(range => range.id === id)?.place ?? null;
    if (id !== active || useCommentUi.getState().activePlace !== place) setActive(id, place);
  }

  /** Opens the source at a thread's words when its rendering has nowhere to show them. */
  revealThread(id: string): void {
    const { view, pos } = this;
    const range = this.closed ? this.threadRange(id) : null;
    if (!range || pos === undefined || this.drawing?.state === 'waiting' || this.marks.boxOf(id)) return;
    setSourceOpen(this.key, true);
    if (matchMedia('(pointer: coarse)').matches) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1 + range.from, pos + 1 + range.to)));
    if (!document.activeElement?.matches('input, textarea')) view.focus();
  }

  /** Brings the marks on the rendering in step with the selection and the comments. */
  markDrawing(): void {
    const { drawing, kind, pos } = this;
    if (!kind || !drawing || pos === undefined) {
      this.press.held = null;
      if (this.marked) this.marks.clear();
      this.marked = '';
      return;
    }
    const { from, to } = this.view.state.selection;
    const selected = this.holdsSelection && from < to ? { from: from - pos - 1, to: to - pos - 1 } : null;
    this.press.follow(selected);
    const { held } = this.press;
    const source = new DrawnSource(this.node);
    const { comments } = this;
    const drawn = drawing.state === 'drawn' || drawing.state === 'held';
    const next = JSON.stringify([kind, drawing.shows, drawn, source.text, source.whole, selected, held && [held.from, held.to, held.exact, held.name, held.label], comments]);
    if (next === this.marked && (!held || held.element.classList.contains('drawn-held'))) return;
    this.marked = next;
    this.marks.mark({ kind, source, selected, held, comments, drawn });
  }

  private draw(): void {
    const { node, dom } = this;
    const set = (name: string, value: string | null | undefined) => (value ? dom.setAttribute(name, value) : dom.removeAttribute(name));
    set('data-bid', node.attrs.bid as string | null);
    set('data-suggest-id', node.attrs.suggestId as string | null);
    set('data-suggest-op', node.attrs.suggestId ? ((node.attrs.suggestOp as string | null) ?? 'ins') : null);
    set('data-language', node.attrs.language as string | null);
    const before = this.kind;
    this.kind = liveKind(node.attrs.language as string | null);
    if (before && !this.kind) forgetSource(this.key);
    // Nothing is drawn of an empty source, and a caret already in the block stays with what it was writing.
    if (this.kind && this.view.editable && !sourceOpen(this.key) && (this.empty || (!before && this.wasOpen && this.active))) {
      setSourceOpen(this.key, true);
      if (this.wasOpen !== this.sourceShown) return;
    }
    set('data-live', this.kind);
    set('role', this.kind && 'figure');
    set('aria-label', drawnName(node.attrs.language as string | null));
    dom.toggleAttribute('data-source', this.kind !== null && this.sourceShown);
    dom.toggleAttribute('data-caret', this.active);
    set('data-lines', this.wraps ? null : 'whole');
    this.wasOpen = this.sourceShown;
    this.drawSaved();
    if (this.kind) {
      this.drawing ??= new LiveDrawing(dom, this.pane, () => this.drawn());
      this.drawing.draw({
        kind: this.kind,
        source: savedSource(sourceRuns(node)),
        pending: sourcePending(node),
        open: this.sourceShown,
        typing: this.sourceShown && this.active && this.view.hasFocus(),
      });
    } else if (this.drawing) {
      this.drawing.destroy();
      this.drawing = null;
      this.pane.replaceChildren();
      for (const state of ['data-empty', 'data-waiting', 'data-held', 'data-broken', 'data-stale']) dom.removeAttribute(state);
      this.setError(null);
    }
    this.measure();
    this.drawBar();
    this.markDrawing();
  }

  /** The rendering changed: its message, the place it names, and what the bar offers go with it. */
  private drawn(): void {
    const { drawing } = this;
    if (!drawing) return;
    const wrong = drawing.state === 'broken' || drawing.state === 'held';
    const pending = sourcePending(this.node);
    this.errorBar.textContent = !wrong ? '' : drawing.at && !pending ? `character ${drawing.at.position + 1}: ${drawing.message}` : drawing.message;
    this.setError(wrong && drawing.at ? markedRange(pending ? { ...drawing.at, position: placeInSource(sourceRuns(this.node), drawing.at.position) } : drawing.at, this.node.textContent.length) : null);
    this.drawBar();
    this.markDrawing();
  }

  private setError(next: { from: number; to: number } | null): void {
    const { error } = this;
    if (error?.from === next?.from && error?.to === next?.to) return;
    this.error = next;
    queueMicrotask(() => {
      if (!this.view.isDestroyed) this.view.dispatch(this.view.state.tr.setMeta('codeError', true).setMeta('addToHistory', false));
    });
  }

  private drawSaved(): void {
    const shows = this.kind !== null && sourcePending(this.node);
    this.dom.toggleAttribute('data-shows-saved', shows);
    if (!shows) {
      this.savedCopy?.remove();
      this.savedCopy = null;
      return;
    }
    if (!this.savedCopy) {
      this.savedCopy = part('code-block-saved');
      this.savedCopy.setAttribute('role', 'group');
      this.savedCopy.setAttribute('aria-label', uiText('Source text with suggested changes (read-only)'));
      this.savedCopy.addEventListener('mousedown', this.pressSaved);
      this.errorBar.before(this.savedCopy);
    }
    this.savedCopy.replaceChildren(
      ...sourceRuns(this.node).map(({ text, change }) => {
        const run = document.createElement(change ?? 'span');
        run.textContent = text;
        return run;
      }),
    );
  }

  drawBar(): void {
    const { drawing, kind } = this;
    this.root.render(
      createElement(CodeBar, {
        block: this,
        language: (this.node.attrs.language as string | null) ?? null,
        detected: highlightOf(this.node)?.detected ?? null,
        live: kind,
        sourceShown: this.sourceShown,
        sourceLocked: kind !== null && this.view.editable && this.empty,
        sourceHead: this.sourceHead,
        status: drawing?.state === 'broken' ? 'error' : drawing?.state === 'held' ? 'held' : null,
        message: drawing?.message ?? '',
        showsSaved: this.savedCopy !== null,
        canRevert: this.view.editable && drawing?.revertTo != null,
        wraps: this.wraps,
        copied: this.copied,
        hasText: this.node.textContent !== '',
        languagesOpen: this.languagesOpen,
        writable: this.view.editable,
        hasDiagram: this.diagram !== null,
      }),
    );
  }

  /** Lets a block on a line of its own be as wide as it asks to (code.css). */
  private measure(): void {
    if (this.kind) {
      this.measured = null;
      this.dom.style.removeProperty('--code-width');
      this.drawing?.measureTable();
      return;
    }
    const text = this.node.textContent;
    if (this.measured === text && !document.fonts) return;
    this.measured = text;
    // The font of the page's code is known once the block is on it.
    requestAnimationFrame(() => {
      if (!this.kind && this.dom.isConnected) this.dom.style.setProperty('--code-width', `${codeWidth(this.node.textContent, this.contentDOM)}px`);
    });
  }

  /** Opens or closes the source. By the pointer, opening puts the caret at its start; closing moves a caret in it out. */
  toggleSource(byPointer: boolean): void {
    const { view, pos } = this;
    if (!this.kind || (this.sourceShown && this.view.editable && this.empty)) return;
    if (this.sourceShown) {
      const inside = this.holdsSelection;
      setSourceOpen(this.key, false);
      if (pos === undefined || !inside) return;
      const { doc, tr } = view.state;
      view.dispatch(tr.setSelection(besideClosed(doc, pos, 1, closedIn(view)) ?? NodeSelection.create(doc, pos)));
      return;
    }
    setSourceOpen(this.key, true);
    if (!byPointer || pos === undefined || !view.editable) return;
    if (!this.holdsSelection) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
    view.focus();
  }

  toggleWrap(): void {
    setWrap(this.key, !this.wraps);
  }

  /** Selects the block whole, with the keyboard back in the text. */
  selectWhole(): void {
    const { view, pos } = this;
    view.focus();
    if (pos !== undefined && view.state.doc.nodeAt(pos)?.type.name === 'codeBlock') view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  }

  async copy(): Promise<void> {
    if (!(await copySource(this.view, this.pos, this.sourceShown)) || this.view.isDestroyed) return;
    this.copied = true;
    this.drawBar();
    window.clearTimeout(this.copiedTimer);
    this.copiedTimer = window.setTimeout(() => {
      this.copied = false;
      this.drawBar();
    }, COPIED_MS);
  }

  /** Puts back the source of the last drawing that worked. */
  revert(): void {
    const { view, pos } = this;
    const source = this.drawing?.revertTo;
    if (source == null || pos === undefined || !view.editable) return;
    view.dispatch(view.state.tr.replaceWith(pos + 1, pos + this.node.nodeSize - 1, view.state.schema.text(source)));
  }

  openLanguages(open: boolean): void {
    this.languagesOpen = open;
    this.drawBar();
  }

  viewLarger(from: HTMLElement): void {
    const { diagram } = this;
    const size = diagram && diagramSize(diagram);
    if (diagram && size) openDiagram(largerDrawing(diagram, size), size, from);
  }

  /** The page turned light or dark. */
  retheme(): void {
    this.drawing?.retheme();
  }

  /** The caret came into the source or left it, or the text lost the keyboard. */
  settle(): void {
    if (this.dom.hasAttribute('data-held')) this.draw();
  }

  private readonly toError = (event: MouseEvent): void => {
    event.preventDefault();
    const { view, pos, error } = this;
    if (pos === undefined || !view.editable) return;
    if (this.closed) setSourceOpen(this.key, true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1 + (error?.from ?? 0))).scrollIntoView());
    view.focus();
  };

  /** A press on the source as it waits, closed, selects the block whole. */
  private readonly pressSaved = (event: MouseEvent): void => {
    const plain = event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
    if (!plain || !this.view.editable) return;
    event.preventDefault();
    if (this.closed) this.selectWhole();
  };

  update(node: PMNode, decorations: readonly Decoration[], inner: DecorationSource): boolean {
    if (node.type !== this.node.type || isPageContents(node)) return false;
    const { key } = this;
    const open = sourceOpen(key);
    const wrap = wrapChosen(key);
    this.node = node;
    this.active = isActive(decorations);
    this.commented = hasComments(inner);
    // A block gets its id once it is saved; what was opened by then stays open, and lines stay as they were set.
    if (this.key !== key) {
      if (wrap !== undefined) setWrap(this.key, wrap);
      if (open) {
        setSourceOpen(this.key, true);
        forgetSource(key);
      }
    }
    this.draw();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add('ProseMirror-selectednode');
  }

  deselectNode(): void {
    this.dom.classList.remove('ProseMirror-selectednode');
  }

  stopEvent(event: Event): boolean {
    const { target } = event;
    return target instanceof Node && !this.pre.contains(target) && target !== this.dom && this.dom.contains(target);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    // Chrome takes the text's own element out with its last letter: that is the text's change too.
    return this.dom.contains(this.contentDOM) && !this.contentDOM.contains(mutation.target);
  }

  destroy(): void {
    shownIn.get(this.view)?.delete(this);
    this.drawing?.destroy();
    this.press.destroy();
    this.marks.clear();
    window.clearTimeout(this.copiedTimer);
    this.unsubscribe();
    document.fonts?.removeEventListener('loadingdone', this.fonts);
    phone.removeEventListener('change', this.fits);
    // A button of the block had the keyboard: the text takes it back.
    const { view } = this;
    if (this.dom.contains(document.activeElement) && document.activeElement !== view.dom) queueMicrotask(() => !view.isDestroyed && view.editable && view.focus());
    const root = this.root;
    queueMicrotask(() => root.unmount());
  }
}
