import { shapeFillForColor, type FillColor } from '@openartifactsai/whiteboard-core';

/**
 * The band along a tinted cell's top in forced colors, where backgrounds
 * are not drawn: the cell's own fill at full strength, or the shade of a
 * heat map as drawn.
 */
export function cellBandColor(drawn: string, fill: FillColor | undefined): string {
  return fill === undefined || fill === drawn ? drawn : shapeFillForColor(fill);
}
