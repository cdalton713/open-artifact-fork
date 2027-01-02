/** Which words of an open text are selected, counted as the slide stores them. */

import { runsLength, textSubject, type SlideNode } from '@openartifactsai/slides-core';
import type { PickedWords } from './font-put.ts';
import { readRuns } from './richtext.ts';

/** Where in the paragraph `piece` the boundary of a selection falls. */
function lettersBefore(piece: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.selectNodeContents(piece);
  before.setEnd(node, offset);
  const copy = document.createElement('div');
  copy.append(before.cloneContents());
  return runsLength(readRuns(copy));
}

/** The words `range` holds in `root`, the open editor of `node`; undefined when that is none or all of them. */
export function pickedWords(root: HTMLElement, range: Range | null, node: SlideNode): PickedWords[] | undefined {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return undefined;
  const { kind } = textSubject(node);
  const paragraphs = kind === 'list' || kind === 'textbox' ? [...root.querySelectorAll<HTMLElement>('p,h1,h2,h3,li')] : [];
  const pieces = paragraphs.length ? paragraphs : [root];
  let all = true;
  const words: PickedWords[] = [];
  pieces.forEach((element, piece) => {
    const length = runsLength(readRuns(element));
    if (!length) return;
    const from = element.contains(range.startContainer) ? lettersBefore(element, range.startContainer, range.startOffset) : range.comparePoint(element, 0) < 0 ? length : 0;
    const to = element.contains(range.endContainer) ? lettersBefore(element, range.endContainer, range.endOffset) : range.comparePoint(element, 0) > 0 ? 0 : length;
    if (from > 0 || to < length) all = false;
    if (from < to) words.push({ piece, from, to });
  });
  return all || !words.length ? undefined : words;
}
