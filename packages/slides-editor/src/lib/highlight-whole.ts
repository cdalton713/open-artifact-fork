/** The highlight of whole text elements and of cells, on or off together. */

import { allRuns, formatRgba, mapRuns, tableWords, toggleTableHighlight, withHighlight, withoutHighlight, type Rgba, type Run, type SlideNode, type TableScope, type TextBlock } from '@openartifactsai/slides-core';

/** The color a text is drawn in, and what it stands on when that is one color. */
export interface TextPlace {
  ink: string;
  ground: Rgba | null;
}

/** A text element or a table, and the part of the table that is picked. */
export interface PickedText {
  node: SlideNode;
  scope: TableScope;
}

function wordsIn({ node, scope }: PickedText): Run[] {
  return node.kind === 'table' ? tableWords(node, scope) : allRuns(node).filter((run) => run.text.trim());
}

/** Whether all the words picked stand on a highlight; false when there are none. */
export function isHighlightedAll(picked: readonly PickedText[]): boolean {
  const words = picked.flatMap(wordsIn);
  return words.length > 0 && words.every((run) => run.marks?.look?.background);
}

/** Highlights the words of a text, or takes their highlight off. The place of a table is that of the table itself. */
export function highlightWhole({ node, scope }: PickedText, on: boolean, place: TextPlace): SlideNode {
  if (!wordsIn({ node, scope }).length) return node;
  if (node.kind === 'table') return toggleTableHighlight(node, scope, { ink: place.ink, ...(place.ground ? { ground: formatRgba(place.ground) } : {}) }, on);
  if (node.kind === 'textbox') {
    return { ...node, blocks: node.blocks.map((block) => highlightWhole({ node: block, scope: null }, on, { ...place, ink: block.style.color ?? place.ink }) as TextBlock) };
  }
  return mapRuns(node, (runs) => runs.map(({ text, marks }) => ({ text, marks: on ? withHighlight(marks, place.ink) : withoutHighlight(marks, place.ink, place.ground) })));
}
