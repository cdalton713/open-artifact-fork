import { LIMITS, type SlideNode } from '@openartifactsai/slides-core';

const BOX_BORDER = 16;

/** The widest border the panel gives the selected elements: wide for only drawn shapes and only pictures, a box's own when kinds are mixed. */
export function widestBorder(kinds: readonly SlideNode['kind'][]): number {
  const drawn = new Set(kinds.map((kind) => (kind === 'rule' ? 'shape' : kind)));
  return drawn.size === 1 && (drawn.has('shape') || drawn.has('image')) ? LIMITS.imageBorder : BOX_BORDER;
}
