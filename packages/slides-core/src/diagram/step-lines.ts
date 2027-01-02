/** The words of a diagram's steps, a line at a time, each with its own look and the space above it. */

import {
  cleanLineSpaces,
  formatLineLooks,
  lineSpaceAbove,
  parseLineLooks,
  type LineLook,
} from '../line-looks.ts';
import { acceptsLabel, labelContent, runsText, shapeText, type BoxNode, type ListItem, type ListNode, type Run, type SlideNode, type TextBoxNode, type TextNode } from '../model.ts';
import { normalizeRuns, replaceRange, sliceRuns } from '../text.ts';

export interface StepLine {
  runs: Run[];
  look: LineLook | null;
  /** The px above the line, when its text gives its lines any. */
  space?: number;
  /** The item a list has the line in. */
  item?: Omit<ListItem, 'runs'>;
  /** Which paragraph or list of a text box the line is in. */
  block: number;
}

export type WordedNode = TextNode | ListNode | TextBoxNode;

function splitAtBreaks(runs: readonly Run[]): Run[][] {
  const text = runsText(runs);
  const lines: Run[][] = [];
  let start = 0;
  for (;;) {
    const at = text.indexOf('\n', start);
    lines.push(sliceRuns(runs, start, at < 0 ? text.length : at));
    if (at < 0) return lines;
    start = at + 1;
  }
}

export function linesOf(node: WordedNode): StepLine[] {
  const blocks = node.kind === 'textbox' ? node.blocks : [node];
  const bare = blocks.flatMap((block, i): Array<Pick<StepLine, 'runs' | 'item' | 'block'>> =>
    block.kind === 'text'
      ? splitAtBreaks(block.runs).map((runs) => ({ runs, block: i }))
      : block.items.map(({ runs, ...item }) => ({ runs, item, block: i })),
  );
  return bare.map((line, i) => {
    const space = node.lineSpaces?.length ? lineSpaceAbove(node.lineSpaces, i) ?? 0 : undefined;
    return { ...line, look: node.lineLooks?.[i] ?? null, ...(space === undefined ? {} : { space }) };
  });
}

function joined(lines: readonly StepLine[]): Run[] {
  return normalizeRuns(lines.flatMap(({ runs }, i) => (i ? [{ text: '\n', marks: runs[0]?.marks }, ...runs] : runs)));
}

/** `node` with `lines` for its words. Looks and spaces go through the same checks as those of a file. */
export function withLines<T extends WordedNode>(node: T, lines: readonly StepLine[]): T {
  const { lineLooks: _looks, lineSpaces: _spaces, ...rest } = node as WordedNode;
  const words = (block: TextNode | ListNode, of: readonly StepLine[]): TextNode | ListNode =>
    block.kind === 'text' ? { ...block, runs: joined(of) } : { ...block, items: of.map(({ runs, item }) => ({ ...item, runs })) };
  let next: WordedNode;
  if (rest.kind === 'textbox') {
    const blocks = rest.blocks.flatMap((block, i) => {
      const own = lines.filter((line) => line.block === i);
      return own.length ? [words(block, own)] : [];
    });
    next = { ...rest, blocks: blocks.length ? blocks : rest.blocks.slice(0, 1).map((block) => words(block, [])) };
  } else next = words(rest, lines);
  const looks = parseLineLooks(formatLineLooks(lines.map((line) => line.look)));
  if (looks) next.lineLooks = looks;
  if (lines.some((line) => line.space)) next.lineSpaces = cleanLineSpaces(lines.map((line) => line.space ?? 0));
  return next as T;
}

/** Every text in an element that is no text itself: the label of a shape, the paragraphs of a card. */
export function wordedNodes(node: SlideNode): WordedNode[] {
  switch (node.kind) {
    case 'text':
    case 'list':
    case 'textbox':
      return [node];
    case 'shape':
      return acceptsLabel(node) ? [shapeText(node)] : [];
    case 'box':
      return node.children.flatMap(wordedNodes);
    default:
      return [];
  }
}

export function withWordedNodes(node: SlideNode, change: (text: WordedNode) => WordedNode): SlideNode {
  switch (node.kind) {
    case 'text':
    case 'list':
    case 'textbox':
      return change(node);
    case 'shape': {
      const label = acceptsLabel(node) ? change(shapeText(node)) : undefined;
      return label && label.kind !== 'textbox' && label !== node.label ? labelContent(node, label) : node;
    }
    case 'box': {
      const children = node.children.map((child) => withWordedNodes(child, change));
      return children.some((child, i) => child !== node.children[i]) ? ({ ...node, children } satisfies BoxNode) : node;
    }
    default:
      return node;
  }
}

export const lineText = (line: StepLine): string => runsText(line.runs);
export const linesText = (lines: readonly StepLine[]): string => lines.map(lineText).join('\n');

/** How a one-line field shows words that stand on several lines. */
export const inOneLine = (text: string): string => text.replace(/[\s\u00a0]/g, ' ');

/**
 * The words changed to `text`, touching only what differs: what is before and after the change keeps its letters'
 * marks and its lines' looks. A line break of the old words also stands for a space of `text`.
 */
export function retyped<L extends StepLine>(lines: readonly [L, ...L[]], text: string): L[] {
  const was = linesText(lines);
  const same = (a: string | undefined, b: string | undefined): boolean => a === b || (a === '\n' && b === ' ');
  const most = Math.min(was.length, text.length);
  let start = 0;
  while (start < most && same(was[start], text[start])) start += 1;
  let end = 0;
  while (end < most - start && same(was[was.length - 1 - end], text[text.length - 1 - end])) end += 1;
  if (start === was.length && was.length === text.length) return [...lines];

  const place = (offset: number): [line: number, column: number] => {
    let left = offset;
    for (const [i, line] of lines.entries()) {
      const length = lineText(line).length;
      if (left <= length) return [i, left];
      left -= length + 1;
    }
    return [0, 0];
  };
  const typed = text.slice(start, text.length - end);
  const [first, column] = place(start);
  const [last, lastColumn] = place(was.length - end);
  const from = lines[first]!;
  const tail = sliceRuns(lines[last]!.runs, lastColumn, Infinity);
  const replaced = sliceRuns(from.runs, column, first === last ? lastColumn : Infinity);
  const head = replaceRange(sliceRuns(from.runs, 0, column), column, column, typed, replaced[0] && (replaced[0].marks ?? {}));
  const host = column === 0 && !typed ? lines[last]! : from;
  const changed = splitAtBreaks(normalizeRuns([...head, ...tail])).map((runs) => ({ ...host, runs }));
  return [...lines.slice(0, first), ...changed, ...lines.slice(last + 1)];
}

/** An element with `lines` of its words changed, counted through all the texts in it. */
export function withLinesChanged(node: SlideNode, change: (lines: Array<StepLine & { text: number }>) => ReadonlyArray<StepLine & { text: number }>): SlideNode {
  const before = wordedNodes(node).flatMap((words, text) => linesOf(words).map((line) => ({ ...line, text })));
  const after = change(before);
  let at = 0;
  return withWordedNodes(node, (words) => {
    const text = at++;
    const own = after.filter((line) => line.text === text);
    const old = before.filter((line) => line.text === text);
    return own.length === old.length && own.every((line, i) => line === old[i]) ? words : withLines(words, own);
  });
}
