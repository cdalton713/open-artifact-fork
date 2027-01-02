/** Content a slide file holds without showing it, and what becomes of it in a paste. */

import type { Diagnostic, Slide, SlideNode } from '@openartifactsai/slides-core';

const ownKept = (node: SlideNode): string[] => [node.notShown, node.kind === 'image' ? node.unloaded : undefined].filter((part) => part !== undefined);

/** What `nodes` hold without showing it. */
export function keptIn(nodes: readonly SlideNode[]): string[] {
  return nodes.flatMap((node) => [...ownKept(node), ...(node.kind === 'box' ? keptIn(node.children) : [])]);
}

/** What a slide and its objects hold without showing it. */
export const keptInSlide = (slide: Slide): string[] => [...(slide.notShown === undefined ? [] : [slide.notShown]), ...keptIn(slide.children)];

/** `node` without the content it cannot show, save what was copied here (`known`). The node itself when nothing goes. */
export function withoutStrangeContent(node: SlideNode, known: ReadonlySet<string>): SlideNode {
  let next = node;
  if (next.notShown !== undefined && !known.has(next.notShown)) {
    const { notShown: _left, ...rest } = next;
    next = rest as SlideNode;
  }
  if (next.kind === 'image' && next.unloaded !== undefined && !known.has(next.unloaded)) {
    const { unloaded: _left, ...rest } = next;
    next = rest;
  }
  if (next.kind !== 'box') return next;
  const before = next.children;
  const children = before.map((child) => withoutStrangeContent(child, known));
  return children.some((child, i) => child !== before[i]) ? { ...next, children } : next;
}

/** A finding about content that is gone from what was read. What a slide keeps without showing is in `keptIn` instead. */
export function isLeftBehind({ level, message }: Diagnostic): boolean {
  return level === 'error' && message.includes('never run code');
}
