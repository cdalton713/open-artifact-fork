/**
 * Text whose lines have a look or a gap of their own, while it is typed into.
 * Each line is then an element with both written on it, which the browser
 * copies to the new line when it splits one.
 */

import { formatLineLooks, lineMarkers, lineTexts, markerText, normalizeRuns, parseLineLooks, type LineLook, type ListNode, type Run, type StyleMap, type TableCell, type TextBlock, type TextBoxNode } from '@openartifactsai/slides-core';
import { lineOrigins } from './carry-lines.ts';
import { blocksToHtml, linkedBreaks, readBlocks, readRuns, refreshListItems, runsToHtml } from './richtext.ts';
import { cssText, inlineMarkerStyle, listItemStyle, paragraphLineStyle, splitRunsByLine } from './text-lines.ts';

const LOOK = 'data-open-artifacts-line-look';
const SPACE = 'data-open-artifacts-line-space';
const MARKER = 'data-open-artifacts-line-marker';
/** On a line of a text box that goes on the paragraph above it. */
const JOINED = 'data-open-artifacts-line-joined';
/** The style a line has as a paragraph, next to what its marks add. */
const PARAGRAPH = 'data-open-artifacts-line-paragraph';

export interface OwnLines {
  lineLooks?: Array<LineLook | null>;
  lineSpaces?: number[];
}

export interface LineMark {
  look: LineLook | null;
  /** The room above the line, in px. The first line keeps a number it does not show. */
  space?: number;
}

export function hasLineMarks({ lineLooks, lineSpaces }: OwnLines): boolean {
  return Boolean(lineLooks?.some(Boolean) || lineSpaces?.length);
}

export function lineMarks({ lineLooks, lineSpaces }: OwnLines, count: number): LineMark[] {
  return Array.from({ length: count }, (_, i) => {
    const look = lineLooks?.[i] ?? null;
    return lineSpaces?.length ? { look, space: lineSpaces[Math.min(i, lineSpaces.length - 1)]! } : { look };
  });
}

/** The marks of the lines after typing: a line that is new has what is `drawn` on it, and else goes on like the one above. */
export function carryMarks(before: readonly string[], after: readonly string[], saved: readonly LineMark[], drawn: ReadonlyArray<LineMark | undefined> = []): LineMark[] {
  const origins = lineOrigins(before, after);
  const marks: LineMark[] = [];
  origins.forEach((from, i) => {
    marks.push((from === undefined ? undefined : saved[from]) ?? drawn[i] ?? marks.at(-1) ?? saved[0] ?? { look: null });
  });
  // A line split in two starts its count once.
  return marks.map((mark, i) => {
    const near = i > 0 && (origins[i] === undefined || origins[i - 1] === undefined);
    return near && mark.look?.start !== undefined && mark.look.start === marks[i - 1]!.look?.start ? countingOn(mark) : mark;
  });
}

function countingOn(mark: LineMark): LineMark {
  const { start: _start, ...look } = mark.look!;
  return { ...mark, look: Object.keys(look).length ? look : null };
}

/** `text` with the marks of its lines, in place of those it had. */
function withMarks<T extends OwnLines>(text: T, marks: readonly LineMark[]): T {
  const { lineLooks: _looks, lineSpaces: _spaces, ...rest } = text;
  const own: OwnLines = {};
  if (marks.some((mark) => mark.look)) own.lineLooks = marks.map((mark) => mark.look);
  if (marks.some((mark) => mark.space !== undefined)) {
    const spaces = marks.map((mark) => mark.space ?? 0);
    // The last one goes on for the lines after it.
    while (spaces.length > 1 && spaces.at(-1) === spaces.at(-2)) spaces.pop();
    own.lineSpaces = spaces;
  }
  return { ...rest, ...own } as T;
}

/* -------------------------------------------------------------------------- */
/* The elements of the lines                                                   */
/* -------------------------------------------------------------------------- */

const LINES = 'div,p,h1,h2,h3,h4,h5,h6,blockquote,pre';
const isLine = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.matches(LINES);
const isList = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.matches('ul,ol');

function lineElements(root: Element): HTMLElement[] {
  return [...root.children].flatMap((child) => {
    if (child instanceof HTMLLIElement) return [child];
    if (isList(child) || (isLine(child) && child.querySelector(LINES))) return lineElements(child);
    return isLine(child) ? [child] : [];
  });
}

function markOn(line: Element): LineMark | undefined {
  const look = line.getAttribute(LOOK);
  const space = line.getAttribute(SPACE);
  if (look === null && space === null) return undefined;
  const mark: LineMark = { look: parseLineLooks(look ?? undefined)?.[0] ?? null };
  if (space !== null) mark.space = Number(space);
  return mark;
}

function setMark(line: Element, mark: LineMark): void {
  line.setAttribute(LOOK, formatLineLooks([mark.look]) ?? '');
  if (mark.space === undefined) line.removeAttribute(SPACE);
  else line.setAttribute(SPACE, String(mark.space));
}

interface TypedLine {
  runs: Run[];
  element?: HTMLElement;
}

function linesOf(root: Element, tabbed = false): TypedLine[] {
  const lines: TypedLine[] = [];
  const add = (words: Node, element?: HTMLElement): void => {
    splitRunsByLine(readRuns(words, tabbed)).forEach((runs, i) => lines.push(i ? { runs } : { runs, element }));
  };
  let loose: Node[] = [];
  const addLoose = (): void => {
    const holder = document.createElement('div');
    holder.append(...loose.map((node) => node.cloneNode(true)));
    loose = [];
    if (holder.textContent || holder.querySelector('br')) add(holder);
  };
  for (const child of root.childNodes) {
    if (!isLine(child)) {
      loose.push(child);
      continue;
    }
    addLoose();
    if (child.querySelector(LINES)) lines.push(...linesOf(child, tabbed));
    else add(child, child);
  }
  addLoose();
  return lines;
}

/** Without the blank lines at both ends, which are not kept. */
function worded<T>(lines: readonly T[], blank: (line: T) => boolean): T[] {
  const first = lines.findIndex((line) => !blank(line));
  return first < 0 ? lines.slice(0, 1) : lines.slice(first, lines.findLastIndex((line) => !blank(line)) + 1);
}

const isBlank = (line: HTMLElement): boolean => !line.textContent;

/** The box with every paragraph in one element again, and the elements its lines were in. */
function foldParagraphs(box: HTMLElement): { folded: HTMLElement; elements: HTMLElement[] } {
  const folded = document.createElement('div');
  const elements: HTMLElement[] = [];
  let paragraph: HTMLElement[] = [];
  const close = (): void => {
    if (!paragraph.length) return;
    const lines = worded(paragraph, isBlank);
    elements.push(...lines);
    const whole = lines[0]!.cloneNode() as HTMLElement;
    lines.forEach((line, i) => {
      const words = line.cloneNode(true) as HTMLElement;
      if (words.lastChild?.nodeName === 'BR') words.lastChild.remove();
      if (i) whole.append(document.createElement('br'));
      whole.append(...words.childNodes);
    });
    folded.append(whole);
    paragraph = [];
  };
  for (const child of box.childNodes) {
    if (isLine(child) && child.hasAttribute(JOINED) && paragraph.length) {
      paragraph.push(child);
      continue;
    }
    close();
    if (isLine(child)) paragraph = [child];
    else {
      if (isList(child)) elements.push(...lineElements(child));
      folded.append(child.cloneNode(true));
    }
  }
  close();
  return { folded, elements };
}

/* -------------------------------------------------------------------------- */
/* Writing and reading                                                         */
/* -------------------------------------------------------------------------- */

type MarkedText = Parameters<typeof lineTexts>[0];

/** HTML of runs with every line in an element of its own. */
export function linesToHtml(runs: readonly Run[]): string {
  return splitRunsByLine(runs).map((line) => `<div>${runsToHtml(line)}</div>`).join('');
}

/** HTML of a text box; with marked lines, each line of a paragraph is an element. */
export function boxToHtml(box: TextBoxNode): string {
  if (!hasLineMarks(box)) return blocksToHtml(box.blocks);
  return blocksToHtml(box.blocks.flatMap((block): TextBlock[] => (block.kind === 'text' ? splitRunsByLine(block.runs).map((runs) => ({ ...block, runs })) : [block])));
}

/** The runs in text written by {@link linesToHtml}, and the marks its lines have now. */
export function readLines<T extends OwnLines & { runs: Run[]; tabs?: unknown }>(el: HTMLElement, text: T): T {
  const lines = worded(linesOf(el, Boolean(text.tabs)), (line) => !line.runs.length);
  const runs = linkedBreaks(normalizeRuns(lines.flatMap((line, i) => (i ? [{ text: '\n' }, ...line.runs] : line.runs))));
  const words = (from: readonly Run[]): string[] => splitRunsByLine(from).map((line) => line.map((run) => run.text).join(''));
  const before = words(text.runs);
  const marks = carryMarks(before, words(runs), lineMarks(text, before.length), lines.map((line) => line.element && markOn(line.element)));
  return withMarks({ ...text, runs }, marks);
}

/** The blocks typed in a text box with marked lines, and the marks its lines have now. */
export function readMarkedBox(el: HTMLElement, box: TextBoxNode): TextBoxNode {
  const { folded, elements } = foldParagraphs(el);
  return withCarriedMarks(box, { ...box, blocks: readBlocks(folded, box.blocks, Boolean(box.tabs)) }, elements);
}

/** `next` with the marks `text` had, each on its line; `elements` are those the lines of `next` were read from. */
export function withCarriedMarks<T extends MarkedText>(text: T, next: T, elements: readonly HTMLElement[]): T {
  const before = lineTexts(text);
  const after = lineTexts(next);
  return withMarks(next, carryMarks(before, after, lineMarks(text, before.length), elements.length === after.length ? elements.map(markOn) : []));
}

/* -------------------------------------------------------------------------- */
/* Drawing                                                                     */
/* -------------------------------------------------------------------------- */

/** Whether every line in `el` is an element with its marks on it. */
export function drawnByLine(el: Element): boolean {
  return el.querySelector(`[${LOOK}]`) !== null;
}

/** {@link refreshListItems} with what the marks on the items add. `first` says the list opens the text. */
export function refreshMarkedItems(element: HTMLElement, list: ListNode, first: boolean): void {
  refreshListItems(element, list, (item, index) => {
    const mark = markOn(item);
    if (!mark) return { style: '' };
    const style = cssText(listItemStyle(mark.look ?? undefined, first && index === 0 ? undefined : mark.space));
    return { style, start: mark.look?.start, font: Boolean(mark.look?.font) };
  });
}

function setAttribute(el: Element, name: string, value: string | null): void {
  if (value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  } else if (el.hasAttribute(name)) el.removeAttribute(name);
}

/** Draws the lines that are no list items by their marks; `around` is the style they stand in. */
function paint(lines: readonly HTMLElement[], around: StyleMap): void {
  const looks = lines.map((line) => markOn(line)?.look ?? null);
  const caret = document.getSelection()?.focusNode ?? null;
  const markers = lineMarkers(lines.map((line) => !line.textContent?.trim()), looks, undefined, lines.findIndex((line) => line.contains(caret)));
  lines.forEach((line, i) => {
    if (line instanceof HTMLLIElement) return;
    const look = looks[i] ?? undefined;
    const marker = look && markers[i];
    const style = [
      line.getAttribute(PARAGRAPH),
      cssText(paragraphLineStyle({ runs: [], look, space: i ? markOn(line)?.space : undefined }, line.hasAttribute(JOINED) || (i > 0 && line.nodeName === 'DIV') ? 1 : 0, around)),
      marker && cssText(inlineMarkerStyle(look), '--open-artifacts-line-'),
    ];
    setAttribute(line, 'style', style.filter(Boolean).join(';'));
    setAttribute(line, MARKER, marker ? markerText(marker.type, marker.number) : null);
  });
}

/** Marks the lines of a text just written into `el`. */
export function markLines(el: HTMLElement, text: MarkedText | TableCell): void {
  const lines = lineElements(el);
  const marks = lineMarks(text, lines.length);
  lines.forEach((line, i) => setMark(line, marks[i]!));
  if ('blocks' in text) {
    let at = 0;
    for (const block of text.blocks) {
      const count = lineTexts(block).length;
      if (block.kind === 'text') {
        lines.slice(at, at + count).forEach((line, i) => {
          line.toggleAttribute(JOINED, i > 0);
          setAttribute(line, PARAGRAPH, line.getAttribute('style'));
        });
      }
      at += count;
    }
  }
  paint(lines, text.style);
}

/** After an input: a new line has the marks of the one it came from, and every line shows its own. */
export function settleLines(el: HTMLElement, text: MarkedText | TableCell, input: { inputType: string; joined: boolean }): void {
  const lines = lineElements(el);
  const caret = document.getSelection()?.focusNode ?? null;
  const at = lines.findIndex((line) => line.contains(caret));
  const split = input.inputType === 'insertParagraph' ? lines[at] : undefined;
  const count = 'kind' in text ? lineTexts(text).length : splitRunsByLine(text.runs).length;
  const saved = lineMarks(text, count);
  lines.forEach((line, i) => {
    if (markOn(line)) return;
    setMark(line, (lines.length === count ? saved[i] : lines[i - 1] && markOn(lines[i - 1]!)) ?? saved[0]!);
  });
  if (split) {
    if (!(split instanceof HTMLLIElement) && split.nodeName !== 'DIV') split.toggleAttribute(JOINED, input.joined);
    const mark = markOn(split)!;
    const above = lines[at - 1] && markOn(lines[at - 1]!);
    if (mark.look?.start !== undefined && mark.look.start === above?.look?.start) setMark(split, countingOn(mark));
  }
  paint(lines, text.style);
}

/** Shows the marks of `text` on the lines being typed into, when these say the same words. Returns false when they are not drawn line by line. */
export function refreshLines(el: HTMLElement, text: MarkedText | TableCell): boolean {
  const elements = 'blocks' in text ? foldParagraphs(el).elements : 'items' in text ? lineElements(el) : worded(linesOf(el), (line) => !line.runs.length).map((line) => line.element);
  const words = 'kind' in text ? lineTexts(text) : lineTexts({ kind: 'text', tag: 'p', style: {}, runs: text.runs });
  if (elements.length !== words.length) return true;
  if (elements.some((line) => !line)) return !hasLineMarks(text);
  if (elements.some((line, i) => line!.textContent!.replaceAll('\u00a0', ' ') !== words[i]!.replaceAll('\n', ''))) return true;
  const marks = lineMarks(text, words.length);
  elements.forEach((line, i) => setMark(line!, marks[i]!));
  paint(lineElements(el), text.style);
  return true;
}
