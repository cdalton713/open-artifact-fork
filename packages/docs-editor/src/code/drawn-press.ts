/**
 * Presses on the rendering of a live block. In a closed diagram a label is held by pressing it, and some of its words
 * by dragging over them; the words of a preview are marked to be copied; any other press selects the block whole. With
 * the source open, a press on a part goes to its words there.
 */
import { type Selection, TextSelection } from 'prosemirror-state';
import { openHref } from '../selbar/links.ts';
import { webLinkParts } from '../selbar/link-url.ts';
import { besideClosed } from './closed-source.ts';
import { type CodeBlockView, closedIn } from './code-view.ts';
import { heldAgain, labelInWhole, labelInstead } from './diagram-hold.ts';
import { type DrawnPart, offsetAtPoint, offsetIn, partAt } from './diagram-parts.ts';
import { onScrollbar } from './diagram-size.ts';
import type { LabelPlace, Span } from './diagram-source.ts';
import type { Held } from './drawn-marks.ts';
import { setWash, textRanges } from './highlights.ts';
import { markedHtml } from './marked-words.ts';
import { DrawnSource } from './source-text.ts';

/** A press that moves further than this is a drag. */
const DRAG_SLOP = 4;

const WORDS = 'foreignObject, text';

interface Point {
  x: number;
  y: number;
}

const at = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });
const far = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) > DRAG_SLOP;
const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);
const targetOf = (event: Event): Element | null => (event.target instanceof Element ? event.target : null);

/** The spaces a part's text starts with, which are not in its label. */
const leadOf = (element: Element): number => {
  const text = element.textContent ?? '';
  return text.length - text.trimStart().length;
};

/** The address of the link under a press, where it leaves the page. */
function addressAt(event: MouseEvent, pane: Element): string | null {
  const link = targetOf(event)?.closest('a');
  const href = link && pane.contains(link) ? (link.getAttribute('href') ?? link.getAttribute('xlink:href')) : null;
  return href && !href.startsWith('#') ? href : null;
}

export class DrawnPress {
  held: Held | null = null;
  /** Where the press now under way began. */
  private from: Point | null = null;
  /** The press did its work on the way up: the click that follows has nothing to do. */
  private done = false;
  /** Stops following the words being marked in a preview. */
  private marking: (() => void) | null = null;
  private pressing = false;
  private pointed: Element | null = null;
  private readonly block: CodeBlockView;
  private readonly pane: HTMLElement;

  constructor(block: CodeBlockView, pane: HTMLElement) {
    this.block = block;
    this.pane = pane;
    pane.addEventListener('mousedown', this.down);
    pane.addEventListener('mouseup', this.up);
    pane.addEventListener('click', this.click);
    pane.addEventListener('mouseover', this.over);
    pane.addEventListener('mouseleave', this.leave);
  }

  destroy(): void {
    this.marking?.();
    this.leave();
  }

  /** The held label has all of `selection` in it. */
  holds({ from, to }: { from: number; to: number }): boolean {
    const start = this.start;
    const { held } = this;
    return held !== null && this.block.closed && this.block.live === 'mermaid' && start !== null && from < to && from - start >= held.from && to - start <= held.to;
  }

  /** What is selected are words of the held label as they are drawn. */
  holdsWords(selection: { from: number; to: number }): boolean {
    const { held, start } = this;
    if (!held || start === null || !this.holds(selection)) return false;
    const place = labelInWhole(this.source, held.name, held.label);
    return place?.exact === true && selection.from - start >= place.from && selection.to - start <= place.to;
  }

  /** The hold after the selection moved: kept while it has the selection in it or can be found again round it. */
  follow(selected: Span | null): void {
    const { held } = this;
    if (!held) return;
    if (!this.block.closed || this.block.live !== 'mermaid' || !selected) {
      this.held = null;
      return;
    }
    if (selected.from < selected.to && selected.from >= held.from && selected.to <= held.to) return;
    const again = heldAgain(this.source, held, selected);
    this.held = again && { ...held, ...again };
  }

  /**
   * The hold after the text changed under it, by where its block starts now and how places moved: the selection to make
   * when the held words are no longer there, or null.
   */
  followChange(state: { doc: Selection['$from']['doc']; selection: Selection }, map: (place: number, way: -1 | 1) => number): Selection | null {
    const { held, start } = this;
    if (!held || start === null || !this.block.closed || this.block.live !== 'mermaid') return null;
    const pos = map(start - 1, -1);
    const node = state.doc.nodeAt(pos);
    if (node?.type !== this.block.node.type) return null;
    const { size } = node.content;
    const clamp = (place: number) => Math.max(0, Math.min(size, place - pos - 1));
    held.from = clamp(map(start + held.from, -1));
    held.to = Math.max(held.from, clamp(map(start + held.to, 1)));
    const { from, to } = state.selection;
    if (from <= pos || to >= pos + node.nodeSize) return null;
    const source = new DrawnSource(node);
    const again = heldAgain(source, held, { from: from - pos - 1, to: to - pos - 1 });
    if (again) {
      this.held = { ...held, ...again };
      return null;
    }
    const label = labelInstead(source, held);
    return label ? TextSelection.create(state.doc, pos + 1 + label.from, pos + 1 + label.to) : besideClosed(state.doc, pos, 1, closedIn(this.block.view));
  }

  /** Lets go of the label and moves the caret out of the block. */
  release(way: -1 | 1 = 1): void {
    const { view, pos } = this.block;
    if (!this.held || pos === undefined) return;
    this.held = null;
    const beside = besideClosed(view.state.doc, pos, way, closedIn(view));
    if (beside) view.dispatch(view.state.tr.setSelection(beside));
    else this.block.selectWhole();
  }

  /** A key while a label is held: true when the key is spent on it, false when it is someone else's. */
  key(event: KeyboardEvent): boolean {
    if (!this.holds(this.block.view.state.selection)) return false;
    const { key } = event;
    const typesWithAlt = event.getModifierState('AltGraph') || (event.ctrlKey && event.altKey && !event.metaKey && key.length === 1);
    const chord = (event.metaKey || event.ctrlKey) && !typesWithAlt;
    const deletes = key === 'Backspace' || key === 'Delete' || (event.ctrlKey && !event.metaKey && !event.altKey && /^[hd]$/i.test(key) && /Mac|iP(?:hone|ad)/.test(navigator.platform));
    if (key === 'Escape') this.release();
    else if (deletes) {
      // Nothing in a closed source can be deleted.
    } else if (chord) return false;
    else if (/^(?:ArrowDown|ArrowRight|End|PageDown)$/.test(key)) this.release(1);
    else if (/^(?:ArrowUp|ArrowLeft|Home|PageUp)$/.test(key)) this.release(-1);
    else if (key.length !== 1 && !/^(?:Enter|F2|Tab|Process|Dead|Unidentified)$/.test(key) && event.keyCode !== 229) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  /** What the toolbar of a held label stands beside: the words selected of it, or its part. */
  box({ from, to }: { from: number; to: number }): DOMRect | null {
    const { held, start } = this;
    if (!held || !this.block.closed || start === null || from - start < held.from || to - start > held.to) return null;
    const part = held.element.isConnected && this.pane.contains(held.element) ? held.element : null;
    const words = part?.classList.contains('drawn-partly') ? [...part.querySelectorAll('.drawn-words-selected')].map(each => each.getBoundingClientRect()).filter(each => each.width || each.height) : [];
    if (!words.length) return (part ?? this.pane).getBoundingClientRect();
    const left = Math.min(...words.map(each => each.left));
    const top = Math.min(...words.map(each => each.top));
    return new DOMRect(left, top, Math.max(...words.map(each => each.right)) - left, Math.max(...words.map(each => each.bottom)) - top);
  }

  private get source(): DrawnSource {
    return new DrawnSource(this.block.node);
  }

  /** Where the source starts in the doc. */
  private get start(): number | null {
    const { pos } = this.block;
    return pos === undefined ? null : pos + 1;
  }

  /** The words marked in the rendering now. */
  private get markedRange(): Range | null {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return null;
    return this.pane.contains(selection.anchorNode) && this.pane.contains(selection.focusNode) ? selection.getRangeAt(0) : null;
  }

  private readonly down = (event: MouseEvent): void => {
    this.done = false;
    if (onScrollbar(this.pane, event.clientY)) return;
    this.from = at(event);
    const { block } = this;
    if (!block.closed) return;
    const onWords = targetOf(event)?.closest(WORDS);
    if (block.live === 'mermaid' && !onWords) event.preventDefault();
    if (block.live !== 'markdown' || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.shiftKey && !this.markedRange) || block.threadAt(event) || targetOf(event)?.closest('a[href]')) return;
    this.startMarking();
    if (event.shiftKey) return;
    this.selectBlock(event);
    document.getSelection()?.removeAllRanges();
  };

  /** Lets the words of the preview be marked until none are. */
  private startMarking(): void {
    this.block.dom.toggleAttribute('data-marking', true);
    this.pressing = true;
    if (this.marking) return;
    const controller = new AbortController();
    const { signal } = controller;
    const settle = () => {
      if (this.pressing || this.markedRange) return;
      this.marking?.();
    };
    const end = () => {
      this.pressing = false;
      settle();
    };
    document.addEventListener('mouseup', end, { capture: true, signal });
    window.addEventListener('blur', end, { signal });
    document.addEventListener('selectionchange', settle, { signal });
    window.addEventListener('copy', this.copy, { signal });
    this.marking = () => {
      controller.abort();
      this.marking = null;
      this.pressing = false;
      this.block.dom.removeAttribute('data-marking');
    };
  }

  private readonly copy = (event: ClipboardEvent): void => {
    const range = this.markedRange;
    if (event.defaultPrevented || !event.clipboardData || !range || !(event.target instanceof Node) || !this.pane.contains(event.target)) return;
    const html = markedHtml(this.pane, range);
    if (!html) return;
    const { dom } = this.block;
    dom.toggleAttribute('data-read', true);
    const text = String(document.getSelection()).replaceAll('\u00a0', ' ');
    dom.removeAttribute('data-read');
    event.preventDefault();
    event.clipboardData.setData('text/html', html);
    event.clipboardData.setData('text/plain', text);
  };

  private readonly up = (event: MouseEvent): void => {
    const pressed = this.from;
    const { block, pane } = this;
    const selection = document.getSelection();
    if (!block.closed || block.live !== 'mermaid' || !selection?.rangeCount) return;
    const { anchorNode, focusNode } = selection;
    if (!anchorNode || !focusNode || !pane.contains(anchorNode)) return;
    const begin = elementOf(anchorNode);
    const part = begin && partAt(begin);
    const started = part && offsetIn(part.element, anchorNode, selection.anchorOffset);
    if (!part || started === null) return;
    const lead = leadOf(part.element);
    const { length } = part.label ?? '';
    let ends: [number, number];
    if (selection.isCollapsed) {
      const target = targetOf(event);
      if (event.button !== 0 || event.shiftKey || event.detail > 1 || !target || !part.element.contains(target) || !(target === anchorNode || target.contains(anchorNode))) return;
      const dragged = pressed && far(pressed, at(event)) ? pressed : null;
      const drag = dragged && [offsetAtPoint(part.element, dragged.x, dragged.y), offsetAtPoint(part.element, event.clientX, event.clientY)];
      if (!drag || drag[0] == null || drag[1] == null || drag[0] === drag[1]) {
        if (!drag || (drag[0] !== null && drag[0] === drag[1])) {
          const address = addressAt(event, pane);
          if (!block.view.editable || (address && webLinkParts(address))) return;
        }
        if (begin.closest('[data-comment]') && !this.isHeld(part.element)) return;
        const place = labelInWhole(this.source, part.name, part.label);
        if (!place) return;
        this.done = true;
        this.hold(part, place);
        return;
      }
      ends = [drag[0], drag[1]];
    } else {
      const after = (anchorNode.compareDocumentPosition(focusNode) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      ends = [started, offsetIn(part.element, focusNode, selection.focusOffset) ?? (after ? lead + length : lead)];
    }
    const [anchor, head] = ends.map(end => Math.max(0, Math.min(length, end - lead))) as [number, number];
    if (anchor === head) return;
    const place = labelInWhole(this.source, part.name, part.label);
    if (!place) return;
    selection.removeAllRanges();
    this.done = true;
    if (place.exact) this.hold(part, place, place.from + anchor, place.from + head);
    else if (anchor < head) this.hold(part, place);
    else this.hold(part, place, place.to, place.from);
  };

  private readonly click = (event: MouseEvent): void => {
    const { block, pane } = this;
    const { live, closed, view } = block;
    const address = addressAt(event, pane);
    // Never let the page follow it itself.
    if (address !== null) event.preventDefault();
    if (this.done) {
      this.done = false;
      return;
    }
    const dragged = event.detail > 0 && this.from !== null && far(this.from, at(event));
    if (address !== null && closed && !dragged && webLinkParts(address)) {
      openHref(address);
      event.stopPropagation();
      return;
    }
    if (closed && live === 'markdown' && this.markedRange) return;
    const target = targetOf(event);
    const thread = block.threadAt(event);
    let part = live === 'mermaid' && target ? partAt(target) : null;
    // A group is pressed by its name; its ground is the drawing's.
    if (closed && part?.element.matches('g.cluster') && !target?.closest(`g.cluster-label, ${WORDS}`)) part = null;
    block.openThread(thread);
    if (live === 'mermaid' && closed) {
      const onHeld = part !== null && !!target?.closest(WORDS) && this.isHeld(part.element);
      if (thread && !onHeld) {
        const range = block.threadRange(thread);
        const element = block.marks.elementOf(thread);
        if (range && element) this.hold(part ?? partAt(element) ?? { element, name: null, label: null }, { ...range, exact: false });
        else this.release();
        return;
      }
      if (part) {
        if (event.shiftKey && this.held?.exact && this.isHeld(part.element) && this.extend(part, event)) return;
        const place = labelInWhole(this.source, part.name, part.label);
        if (place) {
          this.hold(part, place);
          return;
        }
      }
    }
    if (closed) {
      if (!thread) this.selectBlock(event);
      return;
    }
    const range = thread ? block.threadRange(thread) : null;
    const place = range ?? (part && labelInWhole(this.source, part.name, part.label));
    const { start } = this;
    if ((!thread && !part) || start === null) return;
    const { size } = view.state.doc.content;
    const { tr } = view.state;
    tr.setSelection(TextSelection.create(view.state.doc, Math.min(size, start + (place?.from ?? 0)), Math.min(size, start + (place?.to ?? 0))));
    view.dispatch(!range && place ? tr.scrollIntoView() : tr);
    view.focus();
  };

  /** Shift goes on from where the held words began. */
  private extend(part: DrawnPart, event: MouseEvent): boolean {
    const { held, start } = this;
    const head = offsetAtPoint(part.element, event.clientX, event.clientY);
    if (!held || start === null || head === null) return false;
    this.hold({ ...part, element: held.element }, held, this.block.view.state.selection.anchor - start, held.from + head - leadOf(part.element));
    return true;
  }

  private isHeld(element: Element): boolean {
    const { held } = this;
    return held !== null && this.block.closed && (held.element.contains(element) || element.contains(held.element));
  }

  /** Holds a part's label and selects it, or the words of it between two places. */
  private hold({ element, name, label }: DrawnPart, { from, to, exact }: LabelPlace, anchor = from, head = to): void {
    const { start, block } = this;
    if (start === null) return;
    const { view } = block;
    this.held = { from, to, exact, name, label, element };
    const inside = (place: number) => Math.min(view.state.doc.content.size, start + Math.max(from, Math.min(to, place)));
    if (inside(anchor) === inside(head)) return;
    const next = TextSelection.create(view.state.doc, inside(anchor), inside(head));
    const moved = !view.state.selection.eq(next);
    view.dispatch(view.state.tr.setSelection(next));
    view.focus();
    if (!moved) block.markDrawing();
  }

  /** A plain press selects the block whole; any other only lets go of what is held. */
  private selectBlock(event: MouseEvent): void {
    if (targetOf(event)?.closest('a[href]')) return;
    const plain = event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
    if (!plain || !this.block.view.editable) {
      this.release();
      return;
    }
    this.held = null;
    this.block.selectWhole();
  }

  /** With the source open, the words of the part under the pointer are washed in it. */
  private readonly over = (event: MouseEvent): void => {
    const { block } = this;
    if (block.live !== 'mermaid') return;
    const target = targetOf(event);
    const part = target && partAt(target);
    if ((part?.element ?? null) === this.pointed) return;
    this.pointed = part?.element ?? null;
    const place = part && !block.closed ? labelInWhole(this.source, part.name, part.label) : null;
    setWash('source-pointed', this, place ? textRanges(block.contentDOM, place.from, place.to) : []);
  };

  private readonly leave = (): void => {
    this.pointed = null;
    setWash('source-pointed', this, []);
  };
}
