/**
 * Places in edited text as numbers, so that a selection is found again after
 * the text was drawn anew: characters count one each, and so does every step
 * to the next line, whether a `<br>` or the next paragraph or item makes it.
 */

/** The parts of a DOM node this walks. */
export interface TextTree {
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<TextTree>;
}

/** A selection as places in the text; `focus` before `anchor` when it was made backward. */
export interface TextSpan {
  anchor: number;
  focus: number;
}

const LINE_BLOCKS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TD', 'TH']);

type Stop = (parent: TextTree, index: number, at: number, child: TextTree | undefined) => boolean;

/** Calls `stop` before every child, and after the last one, with its place in the text, until it returns true. */
function eachStop(root: TextTree, stop: Stop): void {
  let at = 0;
  let line: 'empty' | 'begun' | 'ended' = 'empty';
  const visit = (node: TextTree): boolean => {
    const { childNodes } = node;
    const isLine = node === root || LINE_BLOCKS.has(node.nodeName);
    for (let i = 0; i < childNodes.length; i++) {
      const child = childNodes[i]!;
      const block = LINE_BLOCKS.has(child.nodeName);
      const isText = child.nodeName === '#text';
      const isBreak = child.nodeName === 'BR';
      if (line === 'ended' && ((isText && child.nodeValue) || isBreak)) {
        at++;
        line = 'begun';
      }
      if (stop(node, i, at, child)) return true;
      if (isText) {
        const { length } = child.nodeValue ?? '';
        at += length;
        if (length) line = 'begun';
      } else if (isBreak) {
        // The break that holds an empty line open, last in its block, starts no line of its own.
        if (!(isLine && i === childNodes.length - 1)) at++;
        line = 'begun';
      } else {
        if (block) {
          if (line !== 'empty') at++;
          line = 'empty';
        }
        if (visit(child)) return true;
        if (block) line = 'ended';
      }
    }
    return stop(node, childNodes.length, at, undefined);
  };
  visit(root);
}

/** The place in `root`'s text of a DOM position, or null when it is not in there. */
export function placeOf(root: TextTree, node: TextTree, offset: number): number | null {
  let found: number | null = null;
  eachStop(root, (parent, index, at, child) => {
    if (child === node && child.nodeName === '#text') found = at + offset;
    else if (parent === node && index === offset) found = at;
    return found !== null;
  });
  return found;
}

/** The DOM position at a place in `root`'s text: in the text there, or on the empty line; null past the end. */
export function positionAt<T extends TextTree>(root: T, place: number): { node: T; offset: number } | null {
  let found: { node: TextTree; offset: number } | null = null;
  eachStop(root, (parent, index, at, child) => {
    const isText = child?.nodeName === '#text';
    if (isText && at <= place && place <= at + (child.nodeValue?.length ?? 0)) found = { node: child, offset: place - at };
    else if (at === place && (child?.nodeName === 'BR' || (!child && index === 0))) found = { node: parent, offset: index };
    return found !== null;
  });
  return found as { node: T; offset: number } | null;
}

/** The ends of `selection` as places in `root`'s text, or null when one of them is outside. */
export function spanIn(root: Node, selection: Pick<Selection, 'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'>): TextSpan | null {
  const { anchorNode, focusNode } = selection;
  const anchor = anchorNode && placeOf(root, anchorNode, selection.anchorOffset);
  const focus = focusNode && placeOf(root, focusNode, selection.focusOffset);
  return anchor === null || focus === null ? null : { anchor, focus };
}

/** Selects a span of `root`'s text, in the direction it was selected; the end of the text when it is not there any more. */
export function selectSpan(root: Node, span: TextSpan | null): void {
  const selection = document.getSelection();
  const anchor = span && positionAt(root, span.anchor);
  const focus = span && positionAt(root, span.focus);
  if (anchor && focus) selection?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  else {
    selection?.selectAllChildren(root);
    selection?.collapseToEnd();
  }
}
