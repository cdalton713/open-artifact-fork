/** What elements use up of the slide's and the deck's limits (see `LIMITS`). */

import { splitTopLevel } from './css/values.ts';
import { runGroups } from './edit.ts';
import type { Run, SlideNode, StyleMap } from './model.ts';

const layers = (shadow: string | undefined): number => (shadow === undefined ? 0 : splitTopLevel(shadow, ',').length);

/** One for a look with a shadow, a filter or a blend mode, and one more for every further shadow layer. */
export function effectCost(style: StyleMap): number {
  const boxShadows = layers(style['box-shadow']);
  const textShadows = layers(style['text-shadow']);
  const plain = !boxShadows && !textShadows && !style.filter && !style['backdrop-filter'] && !style['mix-blend-mode'];
  return plain ? 0 : 1 + Math.max(0, boxShadows - 1) + Math.max(0, textShadows - 1);
}

/** Shadows given to words: neighboring runs with the same shadow are one stretch of words. */
function wordEffects(runs: readonly Run[]): number {
  let before: string | undefined;
  return runs.reduce((total, run) => {
    const shadow = run.marks?.look?.['text-shadow'];
    const cost = shadow === undefined || shadow === before ? 0 : effectCost({ 'text-shadow': shadow });
    before = shadow;
    return total + cost;
  }, 0);
}

/** The nodes inside `node` that carry a style of their own. */
function styledParts(node: SlideNode): readonly SlideNode[] {
  if (node.kind === 'box') return node.children;
  if (node.kind === 'textbox') return node.blocks;
  return node.kind === 'shape' && node.label ? [node.label] : [];
}

/** Visual effects of the nodes and everything in them. */
export function countEffects(nodes: readonly SlideNode[]): number {
  return nodes.reduce((total, node) => {
    const parts = styledParts(node);
    const words = parts.length ? 0 : runGroups(node).reduce((sum, runs) => sum + wordEffects(runs), 0);
    return total + effectCost(node.style) + words + countEffects(parts);
  }, 0);
}

/** The nodes and every element nested in them. A text box or a shape with its words is one element. */
export function countElements(nodes: readonly SlideNode[]): number {
  return nodes.reduce((total, node) => total + 1 + (node.kind === 'box' ? countElements(node.children) : 0), 0);
}
