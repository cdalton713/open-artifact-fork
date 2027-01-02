import type { Slide, SlideNode } from '@openartifactsai/slides-core';

const isScene = (node: SlideNode): boolean => node.kind === 'embed' && node.scene === true;

function keepStill(nodes: SlideNode[]): SlideNode[] {
  return nodes.flatMap((node) => (isScene(node) ? [] : node.kind === 'box' ? { ...node, children: keepStill(node.children) } : node));
}

/** A slide with its scripted scenes left out, for a picture taken before any of them has run. */
export function withoutScenes(slide: Slide): Slide {
  return { ...slide, children: keepStill(slide.children) };
}
