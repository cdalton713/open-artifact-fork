/** Jumps between slides that are copied together follow the copies. */

import type { Slide, SlideNode } from '@openartifactsai/slides-core';

function withLinks(node: SlideNode, copies: ReadonlyMap<string, string>): SlideNode {
  const copy = node.link?.startsWith('#') ? copies.get(node.link.slice(1)) : undefined;
  const linked = copy === undefined ? node : { ...node, link: `#${copy}` };
  return linked.kind === 'box' ? { ...linked, children: linked.children.map((child) => withLinks(child, copies)) } : linked;
}

/** `slides` with their jumps to each other pointed at `copies` (old id to its copy's id). */
export function linkToCopies(slides: readonly Slide[], copies: ReadonlyMap<string, string>): Slide[] {
  if (copies.size === 0) return [...slides];
  return slides.map((slide) => ({ ...slide, children: slide.children.map((node) => withLinks(node, copies)) }));
}
