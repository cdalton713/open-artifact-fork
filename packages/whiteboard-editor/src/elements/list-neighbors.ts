/**
 * The lists next to a line of the formatted text editor: which of them a
 * new numbered list continues, and which it has to stay apart from. The
 * browser joins a new list with every list that touches it, whatever their
 * numbers. Pure, over the few node fields it reads.
 */

import type { RichNode } from './rich-text.ts';

/** The nodes a line or list ends at; anything else is part of a line. */
const LINE_EDGES: ReadonlySet<string> = new Set(['UL', 'OL', 'LI', 'P', 'DIV']);

type Side = 'above' | 'below';

/** The node next to `node` in reading order, climbing out of what it ends or starts, inside `root`. */
function nextOutside(node: RichNode, side: Side, root: RichNode): RichNode | undefined {
  let at = node;
  while (at !== root && at.parentNode !== null) {
    const siblings = Array.from(at.parentNode.childNodes);
    const beside = siblings[siblings.indexOf(at) + (side === 'above' ? -1 : 1)];
    if (beside !== undefined) return beside;
    at = at.parentNode;
  }
  return undefined;
}

/** The numbered list touching the line `line` starts, if only the line's own end lies between them. */
function numberedListBeside(root: RichNode, line: RichNode, side: Side): RichNode | undefined {
  // The line's own break may come before a list below; one above is the end of another line.
  let breaksLeft = side === 'below' ? 1 : 0;
  let at = nextOutside(line, side, root);
  for (; at !== undefined && !LINE_EDGES.has(at.nodeName); at = nextOutside(at, side, root)) {
    if (at.nodeName === 'BR' && breaksLeft-- === 0) return undefined;
  }
  while (at !== undefined && /^(DIV|P)$/.test(at.nodeName)) at = Array.from(at.childNodes).at(side === 'above' ? -1 : 0);
  return at?.nodeName === 'OL' ? at : undefined;
}

function firstNumberOf(list: RichNode): number {
  return Number(list.getAttribute?.('start') ?? 1);
}

/** The number an item added at the list's end would have. */
function numberAfter(list: RichNode): number {
  return firstNumberOf(list) + Array.from(list.childNodes).filter((node) => node.nodeName === 'LI').length;
}

/**
 * Whether the numbered lists touching the line that `line` starts must be
 * kept out of a new list numbered from `number`: those whose numbers it
 * would neither carry on nor lead into.
 */
export function listsKeptApart(root: RichNode, line: RichNode, number: number): Readonly<Record<Side, boolean>> {
  const above = numberedListBeside(root, line, 'above');
  const below = numberedListBeside(root, line, 'below');
  const aboveFirst = above === undefined ? undefined : firstNumberOf(above);
  const due = above === undefined ? number : numberAfter(above);
  // `1.` is also what people type for every item of a list counted from 1.
  const joinsAbove = above !== undefined && (number === due || (number === 1 && aboveFirst === 1));
  let joinsBelow = false;
  if (below !== undefined) {
    const belowFirst = firstNumberOf(below);
    joinsBelow = joinsAbove ? belowFirst === aboveFirst || belowFirst === due || (aboveFirst === 1 && belowFirst < due) : belowFirst === number;
  }
  return { above: above !== undefined && !joinsAbove, below: below !== undefined && !joinsBelow };
}

const isListNode = (node: RichNode): boolean => /^[UO]L$/.test(node.nodeName);

/** Whether a list comes right before `list`, also when `list` opens the blocks around it. */
export function followsList(list: RichNode, root: RichNode): boolean {
  for (let at = list; ; ) {
    const parent = at.parentNode;
    if (parent === null) return false;
    const siblings = Array.from(parent.childNodes).filter((node) => node.nodeType === 1);
    const before = siblings[siblings.indexOf(at) - 1];
    if (before !== undefined) return isListNode(before);
    if (parent === root || isListNode(parent)) return false;
    at = parent;
  }
}
