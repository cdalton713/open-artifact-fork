/** Moving an element by an offset from where its container puts it, and leaving that offset behind. */

import { formatTransform, parseTransform, type Transform } from './css/values.ts';
import { patchStyle } from './edit.ts';
import type { SlideNode } from './model.ts';

function withTranslate(node: SlideNode, change: (now: Transform) => Pick<Transform, 'translateX' | 'translateY'>): SlideNode {
  const read = parseTransform(node.style.transform ?? 'none');
  if (!read.ok) return node;
  const transform = formatTransform({ ...read.value, ...change(read.value) }) || undefined;
  return transform === node.style.transform ? node : ({ ...node, style: patchStyle(node.style, { transform }) } as SlideNode);
}

/** Without its `translate` and margins: where it is drawn already counts them, so an element placed there must not have them. */
export function dropShift(node: SlideNode): SlideNode {
  const still = withTranslate(node, () => ({ translateX: undefined, translateY: undefined }));
  return still.style.margin === undefined ? still : ({ ...still, style: patchStyle(still.style, { margin: undefined }) } as SlideNode);
}

/** Moved by (dx, dy) with a `translate`, which leaves everything around it in place. `size` is its size as drawn. */
export function shiftNode(node: SlideNode, dx: number, dy: number, size: { w: number; h: number }): SlideNode {
  const moved = (now: number | '-50%' | undefined, delta: number, length: number): number | '-50%' | undefined => {
    if (!delta) return now;
    return Math.round(((now === '-50%' ? -length / 2 : (now ?? 0)) + delta) * 100) / 100 || undefined;
  };
  return withTranslate(node, (now) => ({ translateX: moved(now.translateX, dx, size.w), translateY: moved(now.translateY, dy, size.h) }));
}
