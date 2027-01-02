/** What a picture casts on the ground it stands on: a contact shadow and a reflection, each by its strength (0–100). */
import { updateNodeAt, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';

export type FloorEffect = 'contactShadow' | 'reflection';

/** The strength an effect is added with. */
export const FLOOR_START: Readonly<Record<FloorEffect, number>> = { contactShadow: 45, reflection: 35 };

/** The strength the pictures share: null when they differ, undefined when none has the effect. */
export function floorStrength(nodes: readonly SlideNode[], effect: FloorEffect): number | null | undefined {
  const strengths = nodes.map((node) => (node.kind === 'image' ? node[effect] : undefined));
  return strengths.every((strength) => strength === strengths[0]) ? strengths[0] : null;
}

/** The slide with the effect of the pictures at `paths` at `strength` (undefined takes it off). */
export function withFloor(slide: Slide, paths: readonly NodePath[], effect: FloorEffect, strength: number | undefined): Slide {
  let next = slide;
  for (const path of paths) {
    next = updateNodeAt(next, path, (node) => {
      if (node.kind !== 'image' || node[effect] === strength) return node;
      const copy = { ...node };
      if (strength === undefined) delete copy[effect];
      else copy[effect] = Math.min(100, Math.max(0, Math.round(strength)));
      return copy;
    });
  }
  return next;
}
