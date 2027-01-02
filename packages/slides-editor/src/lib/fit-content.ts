/** Lets the content of an element decide its size again, along the axes of the edge or corner that was double-clicked. */

import { isPinned, isTextual, nodeAt, parentAt, patchNodeStyle, type NodePath, type Slide, type SlideNode, type StylePatch } from '@openartifactsai/slides-core';
import type { Handle } from '../components/stage/geometry.ts';

/** True when what is inside an element can say how large it is. */
function hasContentSize(node: SlideNode): boolean {
  if (node.kind === 'box') return !node.artifact && node.children.some((child) => !isPinned(child));
  return isTextual(node) || node.kind === 'table';
}

/** `slide` with the element at `path` as large as its content on the axes `handle` changes, or null when that changes nothing. */
export function fitContent(slide: Slide, path: NodePath, handle: Pick<Handle, 'hx' | 'hy'>): Slide | null {
  const node = nodeAt(slide, path);
  if (!node || !hasContentSize(node)) return null;
  const layout = (path.length > 1 ? parentAt(slide, path)?.style : slide.style) ?? {};
  const grid = layout.display === 'grid';
  const row = !grid && Boolean(layout['flex-direction']?.startsWith('row'));
  const patch: StylePatch = {};
  const free = (size: 'width' | 'height', near: 'left' | 'top', far: 'right' | 'bottom', self: 'align-self' | 'justify-self', main: boolean): void => {
    patch[size] = undefined;
    if (isPinned(node)) {
      if (node.style[near] && node.style[near] !== 'auto') patch[far] = undefined;
    } else if (main) Object.assign(patch, { flex: undefined, 'flex-grow': undefined, 'flex-basis': undefined });
    else patch[self] = node.style[self] && node.style[self] !== 'stretch' ? node.style[self] : 'start';
  };
  if (handle.hx) free('width', 'left', 'right', grid ? 'justify-self' : 'align-self', row);
  if (handle.hy) free('height', 'top', 'bottom', 'align-self', !grid && !row);
  const changes = Object.entries(patch).some(([key, value]) => node.style[key as keyof typeof node.style] !== value);
  return changes ? patchNodeStyle(slide, path, patch) : null;
}
