/**
 * Marks on a rendering what is selected of its source and what is commented on: a diagram's parts and their words, a
 * table's cells, the characters of a formula, the words of a preview. All of a source commented on is a ring round the
 * block.
 */
import { csvRows } from '@openartifactsai/docs-core';
import type { HeldLabel } from './diagram-hold.ts';
import { type DrawnPart, partsIn } from './diagram-parts.ts';
import { type PartPlace, type Span, placeOfPart, placesOfName } from './diagram-source.ts';
import { drawnWords, nearestWords, wordsInOrder } from './drawn-text.ts';
import { commentsInFormula, selectedInFormula } from './formula-marks.ts';
import { setWash, textRanges } from './highlights.ts';
import type { LiveKind } from './languages.ts';
import type { DrawnSource } from './source-text.ts';

export interface CommentMark extends Span {
  id: string;
  look: 'open' | 'active' | 'light';
}

/** A held label with the part it was pressed on. */
export interface Held extends HeldLabel {
  element: Element;
}

export interface ToMark {
  kind: LiveKind;
  source: DrawnSource;
  selected: Span | null;
  held: Held | null;
  comments: readonly CommentMark[];
  /** Whether the pane shows a drawing of the source; without one, only the ring is left to show. */
  drawn: boolean;
}

type Look = 'selected' | 'comment';

const SVG = 'http://www.w3.org/2000/svg';
const LOOKS = { open: null, active: 'drawn-active', light: 'drawn-light' } as const;
const WASHES = { open: 'drawn-comment', active: 'drawn-comment-active', light: 'drawn-comment-light' } as const;

const overlap = (a: Span, b: Span): boolean => Math.min(a.to, b.to) > Math.max(a.from, b.from);

/** The stretch of a label a range covers, counted from the label's start. */
function inLabel(label: Span | null, range: Span): (Span & { all: boolean }) | null {
  if (!label) return null;
  const from = Math.max(range.from, label.from) - label.from;
  const to = Math.min(range.to, label.to) - label.from;
  return to > from ? { from, to, all: from === 0 && to === label.to - label.from } : null;
}

/** Whether a comment covers all there is of a source, blank ends aside. */
export function coversAll({ whole }: DrawnSource, range: Span): boolean {
  const from = whole.length - whole.trimStart().length;
  const to = whole.trimEnd().length;
  return to > from && range.from <= from && range.to >= to;
}

/** Takes the marks off a copy of a drawing, which is shown or saved without them. */
export function withoutMarks(copy: Element): void {
  for (const ground of copy.querySelectorAll('.drawn-ground')) ground.remove();
  for (const words of copy.querySelectorAll('.drawn-words')) words.replaceWith(...words.childNodes);
  for (const each of copy.querySelectorAll('[class*="drawn-"]')) {
    each.classList.remove(...[...each.classList].filter(name => name.startsWith('drawn-')));
    each.removeAttribute('data-comment');
    each.removeAttribute('data-comment-more');
  }
}

export class DrawnMarks {
  /** The comments on the whole block. */
  readonly ringed = new Set<string>();
  private readonly undo: Array<() => void> = [];
  private readonly words = new Map<string, Range[]>();
  private placed: { svg: Element; text: string; parts: Array<{ part: DrawnPart; place: PartPlace | null }> } | null = null;
  private readonly block: HTMLElement;
  private readonly pane: HTMLElement;

  constructor(block: HTMLElement, pane: HTMLElement) {
    this.block = block;
    this.pane = pane;
  }

  clear(): void {
    for (const step of this.undo.splice(0).reverse()) step();
    this.ringed.clear();
    this.words.clear();
    this.block.removeAttribute('data-ring');
    setWash('drawn-selected', this, []);
    for (const wash of Object.values(WASHES)) setWash(wash, this, []);
  }

  mark(what: ToMark): void {
    this.clear();
    const comments: CommentMark[] = [];
    for (const comment of what.comments) {
      if (coversAll(what.source, comment)) this.ring(comment);
      else comments.push(comment);
    }
    if (!what.drawn) return;
    if (what.kind === 'mermaid') {
      const svg = this.pane.querySelector(':scope > svg');
      if (svg && (what.selected || comments.length)) this.markDiagram(svg, { ...what, comments });
      return;
    }
    // Words that wait as suggestions are not where the drawing has them.
    if (what.source.apart) return;
    if (what.kind === 'csv') this.markTable({ ...what, comments });
    else if (what.kind === 'latex') this.markFormula({ ...what, comments });
    else this.markPreview({ ...what, comments });
  }

  /** What shows a thread on the drawing: a box of it, or null when nothing does. */
  boxOf(id: string): DOMRect | null {
    if (this.ringed.has(id)) return this.block.getBoundingClientRect();
    const element = this.pane.querySelector(`[data-comment="${CSS.escape(id)}"], [data-comment-more~="${CSS.escape(id)}"]`);
    if (element) return element.getBoundingClientRect();
    const box = this.words.get(id)?.[0]?.getBoundingClientRect();
    return box && (box.width || box.height) ? box : null;
  }

  /** The part, cell or letter that carries a thread. */
  elementOf(id: string): Element | null {
    return this.pane.querySelector(`[data-comment="${CSS.escape(id)}"], [data-comment-more~="${CSS.escape(id)}"]`);
  }

  /** The thread at a place of the drawing. */
  threadAt(target: Element | null, x: number, y: number): string | null {
    const marked = target?.closest('[data-comment]');
    if (marked && this.pane.contains(marked)) return marked.getAttribute('data-comment');
    for (const [id, ranges] of this.words)
      for (const range of ranges)
        for (const { left, right, top, bottom, width } of range.getClientRects()) if (width && x >= left && x <= right && y >= top && y <= bottom) return id;
    return null;
  }

  private ring({ id, look }: CommentMark): void {
    this.ringed.add(id);
    const rank = ['light', 'open', 'active'];
    const before = this.block.getAttribute('data-ring');
    if (!before || rank.indexOf(look) > rank.indexOf(before)) this.block.setAttribute('data-ring', look);
  }

  private add(element: Element, ...names: Array<string | null>): void {
    const added = names.filter(name => name !== null && !element.classList.contains(name)) as string[];
    element.classList.add(...added);
    this.undo.push(() => {
      element.classList.remove(...added);
      if (!element.classList.length) element.removeAttribute('class');
    });
  }

  /** Ties an element to a thread; the first one on it is the one it opens. Returns whether this is the first. */
  private tie(element: Element, { id, look }: CommentMark): boolean {
    const first = element.getAttribute('data-comment');
    if (first === null) {
      element.setAttribute('data-comment', id);
      this.undo.push(() => element.removeAttribute('data-comment'));
      this.add(element, LOOKS[look]);
      return true;
    }
    if (first !== id) {
      const more = (element.getAttribute('data-comment-more') ?? '').split(' ').filter(Boolean);
      if (!more.includes(id)) element.setAttribute('data-comment-more', [...more, id].join(' '));
      this.undo.push(() => element.removeAttribute('data-comment-more'));
      if (look === 'active') this.add(element, LOOKS.active);
    }
    return false;
  }

  /** Puts a stretch of a part's words in elements of their own; returns whether there was one. */
  private wash(element: Element, { from, to }: Span, look: Look): boolean {
    const text = element.textContent ?? '';
    const lead = text.length - text.trimStart().length;
    let done = false;
    for (const range of textRanges(element, from + lead, to + lead)) {
      const node = range.startContainer as Text;
      const parent = node.parentElement;
      if (!parent?.closest('svg')) continue;
      const html = parent.namespaceURI !== SVG;
      const run = (words: string, name = ''): Element => {
        const made = html ? document.createElement('span') : document.createElementNS(SVG, 'tspan');
        if (name) made.setAttribute('class', name);
        made.textContent = words;
        return made;
      };
      const { startOffset, endOffset } = range;
      const washed = run(node.data.slice(startOffset, endOffset), `drawn-words drawn-words-${look}`);
      const runs = [...(startOffset ? [run(node.data.slice(0, startOffset))] : []), washed, ...(endOffset < node.length ? [run(node.data.slice(endOffset))] : [])];
      node.replaceWith(...runs);
      this.undo.push(() => {
        if (runs[0]!.parentNode !== parent) return;
        runs[0]!.before(node);
        for (const each of runs) each.remove();
      });
      if (!html) this.ground(washed as SVGTSpanElement, look);
      done = true;
    }
    return done;
  }

  /** Words drawn as SVG text have no background: a box behind them is one. */
  private ground(run: SVGTSpanElement, look: Look): void {
    const text = run.closest('text');
    if (!text) return;
    const boxes: DOMRect[] = [];
    try {
      for (let index = 0; index < (run.textContent ?? '').length; index++) boxes.push(run.getExtentOfChar(index));
    } catch {
      return;
    }
    const shown = boxes.filter(box => box.width > 0);
    if (!shown.length) return;
    const left = Math.min(...shown.map(box => box.x));
    const top = Math.min(...shown.map(box => box.y));
    const right = Math.max(...shown.map(box => box.x + box.width));
    const bottom = Math.max(...shown.map(box => box.y + box.height));
    const rect = document.createElementNS(SVG, 'rect');
    const transform = text.getAttribute('transform');
    const attributes = { class: `drawn-ground drawn-ground-${look}`, x: left - 1, y: top, width: right - left + 2, height: bottom - top, rx: 2, ...(transform ? { transform } : {}) };
    for (const [name, value] of Object.entries(attributes)) rect.setAttribute(name, String(value));
    text.before(rect);
    this.undo.push(() => rect.remove());
  }

  private partsOf(svg: Element, source: DrawnSource): Array<{ part: DrawnPart; place: PartPlace | null }> {
    if (this.placed?.svg !== svg || this.placed.text !== source.whole) {
      const parts = partsIn(svg).map(part => {
        const found = placeOfPart(source.text, part.name, part.label);
        if (!found) return { part, place: null };
        const label = found.label && source.inWhole(found.label);
        return { part, place: { ...source.inWhole(found), label: label && label.to - label.from === found.label!.to - found.label!.from ? label : null } };
      });
      this.placed = { svg, text: source.whole, parts };
    }
    return this.placed.parts;
  }

  private markDiagram(svg: Element, { source, selected, held, comments }: ToMark): void {
    const parts = this.partsOf(svg, source);
    if (selected && held) this.markHeld(svg, parts, selected, held);
    else if (selected) {
      const marked = new Set<Element>();
      const select = (part: DrawnPart, label: Span | null) => {
        marked.add(part.element);
        const some = inLabel(label, selected);
        const partly = some !== null && !some.all && this.wash(part.element, some, 'selected');
        if (!partly && part.label) this.wash(part.element, { from: 0, to: part.label.length }, 'selected');
        this.add(part.element, 'drawn-selected', partly ? 'drawn-partly' : null);
      };
      for (const { part, place } of parts) if (place && overlap(selected, place)) select(part, place.label);
      for (const { part } of parts) {
        if (part.name === null || marked.has(part.element)) continue;
        const at = placesOfName(source.text, part.name).map(span => source.inWhole(span)).find(span => overlap(selected, span));
        if (at) select(part, part.label === part.name && at.to - at.from === part.name.length ? at : null);
      }
    }
    for (const comment of comments) {
      for (const { part, place } of parts) {
        if (!place || !overlap(comment, place)) continue;
        this.add(part.element, 'drawn-comment');
        if (!this.tie(part.element, comment)) continue;
        const some = inLabel(place.label, comment);
        if (some && !some.all && this.wash(part.element, some, 'comment')) this.add(part.element, 'drawn-comment-partly');
        else if (part.label) this.wash(part.element, { from: 0, to: part.label.length }, 'comment');
      }
    }
  }

  private markHeld(svg: Element, parts: ReadonlyArray<{ part: DrawnPart }>, selected: Span, held: Held): void {
    if (!svg.contains(held.element)) {
      const again = parts.find(({ part }) => part.name === held.name && part.label === held.label) ?? (held.label === null ? undefined : parts.find(({ part }) => part.label === held.label));
      if (!again) return;
      held.element = again.part.element;
    }
    const { element, from, to, exact } = held;
    const all = selected.from <= from && selected.to >= to;
    const partly = exact && !all && this.wash(element, { from: selected.from - from, to: selected.to - from }, 'selected');
    if (!exact || all) this.wash(element, { from: 0, to: exact ? to - from : (element.textContent ?? '').trim().length }, 'selected');
    this.add(element, 'drawn-selected', 'drawn-held', partly ? 'drawn-partly' : null);
  }

  private markTable({ source: { whole }, selected, comments }: ToMark): void {
    if (!selected && !comments.length) return;
    const rows = csvRows(whole);
    const columns = Math.max(0, ...rows.map(row => row.length));
    const cells = this.pane.querySelectorAll('th, td');
    const ranges: Range[] = [];
    rows.forEach((row, y) =>
      row.forEach((written, x) => {
        const cell = cells[y * columns + x];
        if (!cell) return;
        if (selected && overlap(selected, written)) {
          const from = Math.max(0, selected.from - written.from);
          const to = Math.min(selected.to, written.to) - written.from;
          const all = from === 0 && to === written.to - written.from;
          if (all || whole[written.from] === '"' || !cell.firstChild) this.add(cell, 'drawn-selected');
          else ranges.push(...textRanges(cell, from, to));
        }
        for (const comment of comments) {
          if (!overlap(comment, written)) continue;
          this.add(cell, 'drawn-comment');
          this.tie(cell, comment);
        }
      }),
    );
    setWash('drawn-selected', this, ranges);
  }

  private markFormula({ source: { whole }, selected, comments }: ToMark): void {
    if (selected) {
      for (const letter of selectedInFormula(this.pane, whole, selected)) this.add(letter, 'drawn-selected');
      return;
    }
    if (!comments.length) return;
    for (const [letter, ids] of commentsInFormula(this.pane, whole, comments)) {
      this.add(letter, 'drawn-comment');
      for (const comment of comments) if (ids.has(comment.id)) this.tie(letter, comment);
    }
  }

  private markPreview({ source: { whole }, selected, comments }: ToMark): void {
    if (!selected && !comments.length) return;
    const { pane } = this;
    const text = pane.textContent ?? '';
    const find = (span: Span, inOrder: boolean): Range[] => {
      const share = span.from / Math.max(1, whole.length);
      const written = whole.slice(span.from, span.to);
      const found = nearestWords(text, drawnWords(written), share);
      if (found) return textRanges(pane, found.from, found.to);
      if (!inOrder) return [];
      const pieces: string[] = [];
      const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (pieces.length || (walker.currentNode as Text).data) pieces.push((walker.currentNode as Text).data);
      return wordsInOrder(pieces, drawnWords(written, ' '), share).flatMap(({ from, to }) => textRanges(pane, from, to));
    };
    if (selected) setWash('drawn-selected', this, find(selected, true));
    const byLook = new Map<CommentMark['look'], Range[]>();
    for (const comment of comments) {
      const ranges = find(comment, false);
      if (!ranges.length) continue;
      this.words.set(comment.id, ranges);
      byLook.set(comment.look, [...(byLook.get(comment.look) ?? []), ...ranges]);
    }
    for (const [look, ranges] of byLook) setWash(WASHES[look], this, ranges);
  }
}
