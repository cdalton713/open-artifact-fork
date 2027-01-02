/**
 * The deck's own layouts the way its slides use them. A box whose id starts
 * with `template-` (a logo, a footer) repeats from slide to slide: a new slide
 * takes it as most slides have it, which the layout's file may not know.
 */

import { LAYOUT_WORDS, starterLeft, walkNodes, withContentOf, type Slide, type SlideNode, type Translate } from '@openartifactsai/slides-core';
import { boxLook, madeLike } from './repeated-boxes.ts';

export interface OwnLayout {
  name: string;
  slide: Slide;
}

const isRepeated = (node: SlideNode): boolean => node.id !== undefined && node.id.startsWith('template-');

/** What the ids of one footer's boxes begin with; the rest differs from slide to slide. */
const footerName = (node: SlideNode): string | undefined => /^template-footer-\d+-/.exec(node.id ?? '')?.[0];

/** The repeated boxes of the slides, each look once, the most used first. */
function repeatedBoxes(slides: readonly Slide[]): SlideNode[] {
  const uses = new Map<string, { box: SlideNode; count: number }>();
  for (const slide of slides) {
    walkNodes(slide, (node) => {
      if (!isRepeated(node)) return;
      const look = boxLook(node);
      const use = uses.get(look);
      if (use) use.count++;
      else uses.set(look, { box: node, count: 1 });
      return false;
    });
  }
  return [...uses.values()].sort((a, b) => b.count - a.count).map((use) => use.box);
}

/** Sample words in the reader's language, still marked as sample words. */
function inReadersLanguage(node: SlideNode, translate: Translate): SlideNode {
  if ((node.kind !== 'text' && node.kind !== 'list') || node.starter === undefined || starterLeft(node) !== 'all') return node;
  const known: readonly string[] = Object.values(LAYOUT_WORDS);
  const lines = node.starter.split('\n');
  if (!lines.every((line) => known.includes(line))) return node;
  const words = lines.map(translate);
  const starter = words.join('\n');
  if (node.kind === 'text') return { ...node, starter, runs: [{ ...node.runs[0], text: starter }] };
  return { ...node, starter, items: node.items.map((item, i) => ({ ...item, runs: [{ ...item.runs[0], text: words[i]! }] })) };
}

/** The layouts to offer: repeated boxes as the slides have them, sample words in the reader's language. */
export function layoutsAsUsed(layouts: readonly OwnLayout[], slides: readonly Slide[], translate: Translate): OwnLayout[] {
  const boxes = repeatedBoxes(slides);
  const fit = (node: SlideNode): SlideNode => {
    if (!isRepeated(node)) return node.kind === 'box' ? { ...node, children: node.children.map(fit) } : inReadersLanguage(node, translate);
    const used = boxes.find((box) => box.id === node.id);
    if (used) return madeLike(node, used);
    const footer = footerName(node);
    const words = footer === undefined ? undefined : boxes.find((box) => footerName(box) === footer);
    return node.kind === 'text' && words?.kind === 'text' ? withContentOf(node, words) : node;
  };
  return layouts.map(({ name, slide }) => ({ name, slide: { ...slide, children: slide.children.map(fit) } }));
}
