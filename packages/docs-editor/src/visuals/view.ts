import { renderVisual, standaloneSvg } from '@openartifactsai/docs-core';
import { announce } from '@openartifactsai/editor-kit';
import { isComposingKey, toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, Plugin } from 'prosemirror-state';
import type { Decoration, EditorView, NodeView } from 'prosemirror-view';
import { create } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { docClient } from '../app/doc-client.ts';
import { displayOf, useDocs } from '../app/store.ts';
import { docComments, setActive } from '../comments/store.ts';
import { currentView } from '../editor/format.ts';
import { blockDropped } from '../history/preview-doc.ts';
import { sizeOf } from '../images/geometry.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { type DrawingFailure, drawingFailure } from './drawing-failure.ts';
import { readVisual } from './review.ts';
import { type Publication, type VisualPart, isWide, visualId, visualPart, visualPartName } from './model.ts';

interface Drawing {
  title: string;
  item: Publication | null;
  part?: VisualPart;
  label?: string;
  /** Where the widget's menu is asked to open, a point of the page (its dots were clicked). */
  menuAt?: { left: number; top: number };
}

/** A drawing as an SVG of its own and the size a picture of it is drawn for: its own, or what it shows at when larger. */
export interface DrawnPicture {
  svg: string;
  width: number;
  height: number;
}

let serial = 0;
const partSelector = '[data-text-id], [data-row][data-column], [data-anchor]';
/**
 * Words the person may rewrite. A label that also carries data-anchor is worked out from data: it takes comments only,
 * and keeps its data-text-id so that a runtime from before this rule can still draw it.
 */
const OWN_WORDS = '[data-text-id]:not([data-anchor])';
const SHAPES = 'path, line, polyline, polygon, rect, circle, ellipse';

/** The part of a drawing the pointer rests on, for the button that comments on it. */
export const useVisualHover = create<{ drawing: VisualView | null; element: Element | null; held: boolean }>(() => ({ drawing: null, element: null, held: false }));

/** How long the pointer rests on another part, or stays away, before that button moves or goes. */
const HOVER_MOVE_MS = 180;
const HOVER_LEAVE_MS = 350;

/**
 * A drawing's <title> words become its hover words: the browser's own tooltip comes late and would say them twice. A
 * native chart says each mark's category and value in its aria-label.
 */
function takeHoverWords(root: SVGSVGElement): void {
  for (const title of [...root.querySelectorAll('title')]) {
    const part = title.parentElement;
    const words = title.textContent?.trim();
    if (part && part !== (root as Element) && words) {
      part.setAttribute('data-tip', words);
      if (!part.hasAttribute('aria-label')) part.setAttribute('aria-label', words);
    }
    title.remove();
  }
  for (const mark of root.querySelectorAll('[data-row][aria-label]:not(text)')) mark.setAttribute('data-tip', mark.getAttribute('aria-label')!);
}

/** What a comment on a part quotes: its hover words, else its own words, else its name. */
function partWords(element: Element, part: VisualPart, visual: unknown): string {
  const said = element.closest('[data-tip]')?.getAttribute('data-tip');
  if (said && !('text' in part) && !element.matches('text')) return said;
  const words = [...(element.matches('text') ? [element] : element.querySelectorAll('text'))]
    .map(text => text.textContent?.trim())
    .filter(Boolean)
    .join(' ');
  return words && (words.length <= 60 || 'text' in part) ? words : visualPartName(part, visual);
}

function partOf(element: Element): VisualPart | undefined {
  const row = element.getAttribute('data-row');
  return visualPart({
    text: element.getAttribute('data-text-id'),
    anchor: element.getAttribute('data-anchor'),
    source: element.getAttribute('data-source') ?? 'rows',
    row: row === null ? null : Number(row),
    column: element.getAttribute('data-column'),
  });
}

/** The part under the pointer. A group the chart marks as its backdrop is not one: a click there is on the widget. */
function partAt(target: EventTarget | null): Element | null {
  const part = target instanceof Element ? target.closest(partSelector) : null;
  return part?.matches('[data-backdrop]') ? null : part;
}

/** Whether two elements are the same part: a bar and its whisker are one row's cell. */
const samePart = (a: Element | null, b: Element | null) => !!a && !!b && JSON.stringify(partOf(a)) === JSON.stringify(partOf(b));

/**
 * Whether a rectangle says which part is meant: words, a box, a bar or a point, and a group with a box or a point as large
 * as itself. Round a line, a sector or a group of connectors it would take in much that is not the part.
 */
function boxed(element: Element): boolean {
  if (element.matches('text, rect, circle, ellipse')) return true;
  const shapes = element.matches(SHAPES) ? [element] : [...element.querySelectorAll(SHAPES)];
  if (!shapes.length) return true;
  const all = element.getBoundingClientRect();
  return shapes.some(shape => {
    if (!shape.matches('rect, circle, ellipse')) return false;
    const box = shape.getBoundingClientRect();
    return box.width >= all.width * 0.9 && box.height >= all.height * 0.9;
  });
}

/** Outlines a part's own shapes, with a wider copy of each behind it. */
function outline(element: Element, kind: 'hover' | 'picked'): void {
  for (const shape of element.matches(SHAPES) ? [element] : element.querySelectorAll(SHAPES)) {
    if (shape.matches('[pointer-events="none"]') || shape.closest('defs, marker')) continue;
    const drawn = getComputedStyle(shape);
    const own = drawn.stroke !== 'none' ? Number.parseFloat(drawn.strokeWidth) || 0 : 0;
    const copy = shape.cloneNode(false) as SVGElement;
    for (const { name } of [...copy.attributes]) if (/^(data-|marker-|aria-|fill|stroke|opacity$|id$|style$)/.test(name)) copy.removeAttribute(name);
    copy.setAttribute('class', `doc-visual-halo doc-visual-halo-${kind}`);
    copy.setAttribute('aria-hidden', 'true');
    copy.style.strokeWidth = String(own + (kind === 'picked' ? 5 : 8));
    shape.before(copy);
  }
}

function findPart(root: HTMLElement, part?: VisualPart): Element | null {
  if (!part) return null;
  const wanted = JSON.stringify(part);
  return [...root.querySelectorAll(partSelector)].find(element => JSON.stringify(partOf(element)) === wanted) ?? null;
}

/** Only the local renderer's output becomes nodes. Keep marker ids local to this instance of the drawing. */
function draw(item: Publication): SVGSVGElement | HTMLImageElement {
  if (!item.visual) {
    if (!item.drawing) throw new Error('No published chart.');
    const image = document.createElement('img');
    image.alt = item.description || item.drawing.title;
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(item.drawing.svg);
    return image;
  }
  const result = renderVisual(item.visual);
  const root = new DOMParser().parseFromString(result.svg, 'image/svg+xml').documentElement;
  if (!(root instanceof SVGSVGElement)) throw new Error('The drawing did not render.');
  const prefix = `doc-visual-${++serial}-`;
  for (const el of root.querySelectorAll('[id]')) el.id = prefix + el.id;
  for (const el of root.querySelectorAll('[marker-start], [marker-end], [marker-mid]')) {
    for (const attr of ['marker-start', 'marker-end', 'marker-mid']) {
      const value = el.getAttribute(attr);
      if (value) el.setAttribute(attr, value.replace('url(#', 'url(#' + prefix));
    }
  }
  root.setAttribute('aria-label', item.description || result.title);
  takeHoverWords(root);
  return document.importNode(root, true);
}

async function copyCode(code: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(code);
    toast.add({ title: uiText('Code copied'), type: 'success' });
  } catch {
    toast.add({ title: uiText("Couldn't copy to the clipboard") });
  }
}

/** Stands in for a drawing that could not be drawn. */
function failureCard({ title, reason, code }: DrawingFailure): HTMLElement {
  const card = document.createElement('div');
  card.className = 'doc-visual-failure';
  const line = (words: string, className: string) => {
    const made = document.createElement('div');
    made.className = className;
    made.textContent = words;
    return made;
  };
  card.append(line(title, 'doc-visual-failure-title'));
  if (reason) card.append(line(reason, 'doc-visual-failure-reason'));
  if (code !== null) {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = uiText('Copy code');
    // The press has to focus the page, or the browser refuses it the clipboard: the drawing's own handler would keep the focus where it is.
    copy.onmousedown = event => event.stopPropagation();
    copy.onclick = event => {
      event.stopPropagation();
      void copyCode(code);
    };
    card.append(copy);
  }
  return card;
}

/** The code each drawing was last said to have failed with: every change of the doc reads it again. */
const saidToFail = new Map<string, string | null>();

/** How wide a drawing is drawn at its own size: its view box's width, or a picture's own width. */
function naturalWidth(content: SVGSVGElement | HTMLImageElement): number {
  if (content instanceof HTMLImageElement) return content.naturalWidth || 0;
  const box = content.viewBox.baseVal;
  return box && box.width > 0 ? box.width : Number.parseFloat(content.getAttribute('width') ?? '') || 0;
}

/**
 * `picture` at the size `shown` draws it, when that is larger than its own (stretched to the text's width, or across the
 * full page), so that its PNG, at twice this size, is never under twice what is on screen.
 */
function atShownSize(picture: DrawnPicture, shown: Element): DrawnPicture {
  const box = shown.getBoundingClientRect();
  // A drawing keeps its shape in a box of another one (a set height), so the tighter side says how large it is.
  const zoom = Math.max(1, Math.min(box.width / picture.width, box.height / picture.height));
  return { svg: picture.svg, width: picture.width * zoom, height: picture.height * zoom };
}

export const views = new WeakMap<HTMLElement, VisualView>();

export class VisualView implements NodeView {
  readonly dom = document.createElement('div');
  readonly store = createStore<Drawing>(() => ({ title: uiText('Widget'), item: null }));
  private readonly frame = document.createElement('div');
  private readonly caption = document.createElement('textarea');
  /** The rings around the part the pointer is on and the one picked, the hover words, and a label being rewritten. */
  private readonly hoverRing = document.createElement('div');
  private readonly pickRing = document.createElement('div');
  private readonly tip = document.createElement('div');
  private words: HTMLInputElement | null = null;
  private hovered: Element | null = null;
  private pointer = { x: 0, y: 0 };
  private picked: Element | null = null;
  private hoverTimer = 0;
  /** A page scrolled under a resting pointer leaves the hover words over the wrong place. */
  private readonly hideTip = () => { this.tip.hidden = true; };
  private readonly canRewrite: () => boolean;
  private readonly view: EditorView;
  private getPos: () => number | undefined = () => undefined;
  private readonly stop: () => void;
  private node: PMNode;
  private request = 0;
  private failed: { said: string; card: HTMLElement } | null = null;
  private readonly deletedPreview: boolean;
  private readonly version?: { tab: string; atRev: number };

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) {
    this.node = node;
    this.view = view;
    this.deletedPreview = !!view.dom.closest('[data-testid="deleted-tab-preview"]');
    const preview = view.dom.closest<HTMLElement>('[data-visual-tab]')?.dataset;
    const atRev = Number(preview?.visualBefore && blockDropped(decorations) ? preview.visualBefore : preview?.visualRev);
    if (preview?.visualTab && Number.isSafeInteger(atRev)) this.version = { tab: preview.visualTab, atRev };
    this.dom.className = 'doc-embed';
    this.dom.contentEditable = 'false';
    this.dom.dataset.visual = visualId(node.attrs.data?.ref) ?? '';
    this.frame.className = 'doc-visual-frame';
    this.caption.className = 'doc-visual-caption';
    const caption = this.caption;
    caption.rows = 1;
    caption.id = 'doc-caption-' + ++serial;
    caption.setAttribute('aria-label', uiText('Chart caption'));
    const canEdit = () => !view.isDestroyed && view === currentView() && view.editable && useDocs.getState().writable &&
      !this.node.attrs.suggestId && !suggestingNow();
    this.canRewrite = canEdit;
    caption.onfocus = () => { caption.readOnly = !canEdit(); };
    caption.oninput = () => {
      const pos = canEdit() ? getPos() : undefined;
      if (pos === undefined || view.state.doc.nodeAt(pos) !== this.node) {
        caption.value = this.node.attrs.data?.caption ?? '';
        return;
      }
      const data = { ...this.node.attrs.data };
      if (caption.value) data.caption = caption.value;
      else delete data.caption;
      view.dispatch(view.state.tr.setNodeAttribute(pos, 'data', data));
    };
    caption.onblur = () => { caption.hidden = !caption.value; };
    this.hoverRing.className = 'doc-visual-ring doc-visual-ring-hover';
    this.pickRing.className = 'doc-visual-ring doc-visual-ring-picked';
    this.tip.className = 'doc-visual-tip';
    this.hoverRing.hidden = this.pickRing.hidden = this.tip.hidden = true;
    this.hoverRing.setAttribute('aria-hidden', 'true');
    this.pickRing.setAttribute('aria-hidden', 'true');
    this.tip.setAttribute('role', 'tooltip');
    this.dom.append(this.frame, caption, this.hoverRing, this.pickRing, this.tip);
    const moved = new ResizeObserver(() => this.settle());
    moved.observe(this.dom);
    this.frame.onscroll = () => this.settle();
    this.dom.onpointermove = event => this.point(event);
    this.dom.onpointerleave = () => this.unpoint();
    views.set(this.dom, this);
    this.update(node);
    const stopProject = useDocs.subscribe((state, before) => {
      if (state.project !== before.project) void this.load();
      if (state.comments !== before.comments) this.highlight();
    });
    const stopThreads = docComments.store.subscribe(() => this.highlight());
    this.stop = () => { stopProject(); stopThreads(); moved.disconnect(); };
    this.dom.onmousedown = event => {
      if (event.target !== caption && event.target !== this.words && view === currentView() && event.button === 0) event.preventDefault();
    };
    this.dom.onclick = event => {
      if (event.target === caption || event.target === this.words || view !== currentView() || view.isDestroyed) return;
      const target = partAt(event.target);
      // The button left over another part goes with the click, also when no pointer move came before it.
      window.clearTimeout(this.hoverTimer);
      if (useVisualHover.getState().element !== target) useVisualHover.setState({ drawing: null, element: null });
      if (!this.pick(target)) return;
      // A label of the person's own words is rewritten where it stands.
      if (target?.matches(OWN_WORDS) && !event.shiftKey && !event.metaKey && !event.ctrlKey) this.editWords(target);
    };
    this.getPos = getPos;
    void this.load();
  }

  /** Selects the widget with `target` picked (none: the whole widget), showing the thread already on it. */
  pick(target: Element | null): boolean {
    const { view } = this;
    const pos = this.getPos();
    if (pos === undefined || view.isDestroyed) return false;
    this.choose(target);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    if (view.editable) view.focus();
    const part = this.store.getState().part;
    const match = docComments.store.getState().threads.find(thread => {
      if (thread.status === 'resolved') return false;
      const anchor = docComments.anchorOf(thread);
      return anchor.kind === 'block' && anchor.tab === useDocs.getState().activeTab && anchor.block === this.node.attrs.bid && JSON.stringify(anchor.visual) === JSON.stringify(part);
    });
    if (useDocs.getState().comments !== 'hidden') setActive(match?.id ?? null);
    return true;
  }

  private choose(target: Element | null): void {
    const part = target ? partOf(target) : undefined;
    const { item } = this.store.getState();
    this.store.setState({ part, label: target && part ? partWords(target, part, item?.visual) : undefined });
    this.highlight();
  }

  /** Whether `element` is (a shape of) the picked part. */
  isPicked(element: Element): boolean {
    return JSON.stringify(partOf(element)) === JSON.stringify(this.store.getState().part);
  }

  /** The picked part as it is drawn now. */
  get pickedElement(): Element | null {
    return findPart(this.frame, this.store.getState().part);
  }

  /**
   * Marks `element`: a ring around it, in this drawing's own coordinates (a zoomed page scales both), or for a part a
   * rectangle would not say, an outline of its shapes.
   */
  private ring(ring: HTMLElement, element: Element | null): void {
    const kind = ring === this.pickRing ? 'picked' : 'hover';
    for (const copy of this.frame.querySelectorAll(`.doc-visual-halo-${kind}`)) copy.remove();
    ring.hidden = true;
    // A label being rewritten has its own box round it.
    if (!element?.isConnected || !this.dom.isConnected || element.hasAttribute('data-rewriting')) return;
    if (!boxed(element)) return outline(element, kind);
    ring.hidden = false;
    const box = this.dom.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const zoom = box.width / this.dom.offsetWidth || 1;
    const pad = 3;
    // On a narrow page the drawing scrolls in its frame: no ring for a part that has scrolled out of it.
    const frame = this.frame.getBoundingClientRect();
    if (at.right < frame.left || at.left > frame.right) return void (ring.hidden = true);
    ring.toggleAttribute('data-words', element.matches(OWN_WORDS));
    ring.style.left = `${(at.left - box.left) / zoom - pad}px`;
    ring.style.top = `${(at.top - box.top) / zoom - pad}px`;
    ring.style.width = `${at.width / zoom + pad * 2}px`;
    ring.style.height = `${at.height / zoom + pad * 2}px`;
  }

  /** Puts the rings back after the drawing moved in its frame or changed size. */
  private settle(): void {
    this.ring(this.pickRing, this.picked);
    this.ring(this.hoverRing, samePart(this.hovered, this.picked) ? null : this.hovered);
  }

  private point(event: PointerEvent): void {
    if (event.pointerType === 'touch' || !(event.target instanceof Element) || !this.frame.contains(event.target)) return;
    const found = partAt(event.target);
    const part = found && this.frame.contains(found) ? found : null;
    const left = !part && !!this.hovered;
    this.hovered = part;
    this.ring(this.hoverRing, samePart(part, this.picked) ? null : part);
    if (part?.matches(OWN_WORDS) && this.canRewrite()) this.dom.dataset.pointing = 'words';
    else if (part) this.dom.dataset.pointing = 'part';
    else delete this.dom.dataset.pointing;

    const said = event.target.closest('[data-tip]')?.getAttribute('data-tip');
    this.tip.hidden = !said || !!this.words;
    if (said && !this.words) {
      this.tip.textContent = said;
      window.addEventListener('scroll', this.hideTip, { capture: true, once: true, passive: true });
      this.pointer = { x: event.clientX, y: event.clientY };
      this.placeTip();
    }

    // Off every part: the button stays long enough to be reached, then goes.
    if (!part) return left ? this.leaveHover() : undefined;
    const hover = useVisualHover.getState();
    window.clearTimeout(this.hoverTimer);
    if (hover.element === part) return;
    const show = () => useVisualHover.setState({ drawing: this, element: part });
    if (hover.drawing === this && hover.element?.isConnected) this.hoverTimer = window.setTimeout(show, HOVER_MOVE_MS);
    else show();
  }

  /**
   * Puts the hover words under the pointer, clear of the button above the part; over it when the picked part's own
   * buttons are there.
   */
  placeTip(): void {
    if (this.tip.hidden) return;
    const { x, y } = this.pointer;
    const box = this.dom.getBoundingClientRect();
    const zoom = box.width / this.dom.offsetWidth || 1;
    const half = this.tip.offsetWidth / 2;
    const bar = this.dom.closest('.doc-page')?.querySelector('[data-visual-bar][data-on-part]')?.getBoundingClientRect();
    const under = y + 20 * zoom;
    const over = !!bar && bar.top < under + this.tip.offsetHeight * zoom && bar.bottom > under && bar.left < x + half * zoom && bar.right > x - half * zoom;
    this.tip.toggleAttribute('data-over', over);
    this.tip.style.left = `${Math.min(Math.max((x - box.left) / zoom, half), Math.max(half, this.dom.offsetWidth - half))}px`;
    this.tip.style.top = `${(y - box.top) / zoom + (over ? -12 : 20)}px`;
  }

  private unpoint(): void {
    this.hovered = null;
    this.ring(this.hoverRing, null);
    this.tip.hidden = true;
    delete this.dom.dataset.pointing;
    this.leaveHover();
  }

  /** Lets the hover button go, unless the pointer has reached it. */
  leaveHover(): void {
    window.clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      const hover = useVisualHover.getState();
      if (hover.drawing === this && !hover.held) useVisualHover.setState({ drawing: null, element: null });
    }, HOVER_LEAVE_MS);
  }

  /**
   * Rewrites one of the drawing's own labels in a box laid over it, saved on Enter or on leaving it. False when this
   * reader may not, or the part is not such a label.
   */
  editWords(element: Element | null = this.pickedElement): boolean {
    const id = element?.matches(OWN_WORDS) ? element.getAttribute('data-text-id') : null;
    const { item } = this.store.getState();
    if (!element || !id || !item || item.visual == null || this.words || !this.canRewrite()) return false;
    const input = document.createElement('input');
    input.className = 'doc-visual-words';
    input.setAttribute('aria-label', uiText('Label text'));
    input.maxLength = 1024;
    const before = element.textContent ?? '';
    input.value = before;

    const box = this.dom.getBoundingClientRect();
    const zoom = box.width / this.dom.offsetWidth || 1;
    const at = element.getBoundingClientRect();
    const svg = element.closest('svg');
    const drawn = svg?.viewBox.baseVal.width ? svg.getBoundingClientRect().width / svg.viewBox.baseVal.width / zoom : 1;
    const style = getComputedStyle(element);
    const along = style.textAnchor === 'middle' ? 0.5 : style.textAnchor === 'end' ? 1 : 0;
    input.style.fontFamily = style.fontFamily;
    input.style.fontWeight = style.fontWeight;
    input.style.fontSize = `${Number.parseFloat(style.fontSize) * drawn}px`;
    input.style.left = `${(at.left - box.left + at.width * along) / zoom}px`;
    input.style.top = `${(at.top - box.top + at.height / 2) / zoom}px`;
    input.style.transform = `translate(${-along * 100}%, -50%)`;
    input.style.textAlign = along === 0.5 ? 'center' : along === 1 ? 'right' : 'left';

    let done = false;
    const finish = async (keep: boolean) => {
      if (done) return;
      done = true;
      const value = input.value;
      this.words = null;
      input.remove();
      element.removeAttribute('data-rewriting');
      this.settle();
      if (!keep || !value.trim() || value === before) return;
      element.textContent = value;
      try {
        await docClient().call({ member: { verb: 'update', ref: { object: 'node', id: item.id }, engine: 'widget', payload: { kind: 'text', id, value, basePub: item.pub } } });
        announce(uiText('Label updated'));
      } catch (reason) {
        element.textContent = before;
        toast.add({ title: reason instanceof Error ? reason.message : uiText('Couldn’t update the label.') });
      }
      void this.load();
    };
    input.onkeydown = event => {
      event.stopPropagation();
      if (isComposingKey(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      void finish(event.key === 'Enter');
      this.view.focus();
    };
    input.onblur = () => void finish(true);
    this.words = input;
    this.tip.hidden = true;
    element.setAttribute('data-rewriting', '');
    this.settle();
    this.dom.append(input);
    input.focus({ preventScroll: true });
    input.select();
    return true;
  }

  private highlight(): void {
    this.frame.querySelector('[data-pointed]')?.removeAttribute('data-pointed');
    const { active, threads } = docComments.store.getState();
    const thread = active && useDocs.getState().comments !== 'hidden' ? threads.find(t => t.id === active) : null;
    const anchor = thread && docComments.anchorOf(thread);
    const part = anchor?.kind === 'block' && anchor.tab === useDocs.getState().activeTab && anchor.block === this.node.attrs.bid ? anchor.visual : this.store.getState().part;
    this.picked = findPart(this.frame, part);
    this.picked?.setAttribute('data-pointed', '');
    this.settle();
  }

  async load(): Promise<void> {
    const request = ++this.request;
    const id = this.dom.dataset.visual;
    if (!id || this.deletedPreview) {
      this.frame.textContent = this.node.attrs.data?.title || uiText('Embedded content');
      return;
    }
    if (!this.frame.childNodes.length) this.frame.textContent = uiText('Loading…');
    this.frame.setAttribute('aria-busy', 'true');
    let item: Publication | null = null;
    try {
      item = await readVisual(id, this.version);
      if (request !== this.request) return;
      if (item.pending || this.node.attrs.suggestOp === 'ins') {
        this.frame.textContent = this.version || !useDocs.getState().writable ? uiText('New widget') : uiText('This adds a widget. Press Accept to review its code.');
        this.store.setState({ title: uiText('New widget'), item, part: undefined, label: undefined });
        return;
      }
      const content = draw(item);
      saidToFail.delete(id);
      this.frame.replaceChildren(content);
      this.hovered = null;
      this.tip.hidden = true;
      if (useVisualHover.getState().drawing === this) useVisualHover.setState({ drawing: null, element: null });
      this.frame.style.setProperty('--visual-width', `${naturalWidth(content)}px`);
      const title = content instanceof HTMLImageElement ? content.alt : content.getAttribute('aria-label');
      this.store.setState({ title: title || uiText('Widget'), item });
      this.choose(findPart(this.frame, this.store.getState().part));
    } catch (stopped) {
      if (request !== this.request) return;
      this.showFailure(id, drawingFailure(item, stopped));
      this.store.setState({ title: uiText('Widget'), item, part: undefined, label: undefined });
    } finally {
      if (request === this.request) this.frame.removeAttribute('aria-busy');
    }
  }

  /** Says a failure once, and leaves its card alone while nothing about it changes: its button may have the focus. */
  private showFailure(id: string, failure: DrawingFailure): void {
    const said = JSON.stringify(failure);
    if (this.failed?.said !== said || !this.frame.contains(this.failed.card)) {
      this.failed = { said, card: failureCard(failure) };
      this.frame.replaceChildren(this.failed.card);
    }
    if (this.version || saidToFail.get(id) === failure.code) return;
    saidToFail.set(id, failure.code);
    announce(failure.title);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type || node.attrs.data?.ref !== this.node.attrs.data?.ref || node.attrs.suggestOp !== this.node.attrs.suggestOp) return false;
    this.node = node;
    if (node.attrs.bid) this.dom.dataset.bid = node.attrs.bid;
    const data = node.attrs.data ?? {};
    const words = typeof data.caption === 'string' ? data.caption : '';
    if (this.caption.value !== words) this.caption.value = words;
    this.caption.hidden = !words && this.caption !== this.dom.ownerDocument.activeElement;
    if (words) this.frame.setAttribute('aria-describedby', this.caption.id);
    else this.frame.removeAttribute('aria-describedby');
    this.dom.dataset.align = data.align === 'center' || data.align === 'right' ? data.align : 'left';
    this.renderSize();
    return true;
  }

  get frameHeight(): number {
    return this.frame.getBoundingClientRect().height;
  }

  /** Whether a drawing shows: not while it loads, waits for review or could not be drawn. */
  get drawn(): boolean {
    const { item } = this.store.getState();
    const content = this.frame.firstElementChild;
    return !!item && !item.pending && (content instanceof SVGSVGElement || content instanceof HTMLImageElement);
  }

  /** The drawing as it shows now; null while it loads, waits for review or could not be drawn. */
  picture(): DrawnPicture | null {
    const { item } = this.store.getState();
    const content = this.frame.firstElementChild;
    if (!item || item.pending || !content) return null;
    if (content instanceof HTMLImageElement && item.drawing) {
      const { naturalWidth: width, naturalHeight: height } = content;
      return width > 0 && height > 0 ? atShownSize({ svg: item.drawing.svg, width, height }, content) : null;
    }
    if (!(content instanceof SVGSVGElement) || item.visual == null) return null;
    try {
      const { svg, width, height } = renderVisual(item.visual);
      return width > 0 && height > 0 ? atShownSize({ svg: standaloneSvg(svg, displayOf(useDocs.getState().project?.display).textFont), width, height }, content) : null;
    } catch {
      return null;
    }
  }

  /** Preview a resize without writing intermediate positions into the document. */
  renderSize(data: Record<string, unknown> = this.node.attrs.data ?? {}): void {
    const wide = isWide(data.width);
    const pixels = !wide && typeof data.width === 'number' && data.width > 0 && Number.isFinite(data.width) ? data.width : null;
    const height = typeof data.height === 'number' && data.height > 0 && Number.isFinite(data.height) ? Math.round(data.height) : null;
    this.dom.dataset.size = wide ? 'wide' : (sizeOf(data.width) ?? (pixels ? 'pixels' : 'full'));
    this.dom.style.width = pixels ? `${pixels}px` : '';
    if (pixels) this.dom.style.setProperty('--visual-share', `${pixels}px`);
    else this.dom.style.removeProperty('--visual-share');
    if (height) {
      this.dom.dataset.sizedHeight = '';
      this.frame.style.height = `${height}px`;
    } else {
      delete this.dom.dataset.sizedHeight;
      this.frame.style.height = '';
    }
  }

  ignoreMutation(): boolean { return true; }

  stopEvent(event: Event): boolean {
    return event.target === this.caption || event.target === this.words || (event.target instanceof HTMLButtonElement && this.frame.contains(event.target)) || event.type === 'mousedown' || event.type === 'click';
  }

  selectNode(): void { this.dom.classList.add('doc-selected'); }
  deselectNode(): void {
    this.dom.classList.remove('doc-selected');
    this.store.setState({ menuAt: undefined });
    this.choose(null);
  }
  destroy(): void {
    this.request++;
    window.clearTimeout(this.hoverTimer);
    window.removeEventListener('scroll', this.hideTip, { capture: true });
    if (useVisualHover.getState().drawing === this) useVisualHover.setState({ drawing: null, element: null, held: false });
    views.delete(this.dom);
    this.stop();
  }
}

export function visualKeys(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
        const { selection } = view.state;
        if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'embed') return false;
        const dom = view.nodeDOM(selection.from);
        if (dom instanceof HTMLElement && views.get(dom)?.editWords()) return true;
        const button = view.dom.ownerDocument.querySelector<HTMLButtonElement>('[data-visual-bar] button:not(:disabled)');
        button?.focus();
        return !!button;
      },
    },
  });
}
