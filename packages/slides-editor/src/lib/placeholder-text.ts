/** Words that wait to be typed over: a new text box's, a layout's, and those marked as a starter. */

import { DEFAULT_TEXT, LAYOUT_IDS, makeLayout, nodeText, starterLeft, walkNodes, type SlideNode } from '@openartifactsai/slides-core';

let layoutWords: Set<string> | undefined;

function wordsOfLayouts(): Set<string> {
  if (layoutWords) return layoutWords;
  layoutWords = new Set();
  for (const layout of LAYOUT_IDS) {
    walkNodes(makeLayout(layout, 'layout'), (node) => {
      if (node.kind === 'text' || node.kind === 'list') layoutWords!.add(nodeText(node));
    });
  }
  return layoutWords;
}

/** True when the element still says what it was made with: opening it selects all of it. */
export function isPlaceholder(node: SlideNode): boolean {
  if ((node.kind === 'text' || node.kind === 'list') && starterLeft(node) === 'all') return true;
  if (node.kind === 'textbox') return node.blocks.length === 1 && node.blocks[0]!.kind === 'text' && nodeText(node) === DEFAULT_TEXT;
  if (node.kind !== 'text' && node.kind !== 'list') return false;
  const words = nodeText(node);
  return words === DEFAULT_TEXT || wordsOfLayouts().has(words);
}
