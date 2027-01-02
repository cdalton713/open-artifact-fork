/** Layout groups: elements that only hold others in place. */

import { elementChildren, type HtmlElement } from '@openartifactsai/dc';
import { readAlignment } from './border-align.ts';
import { isClearColor } from './paint.ts';

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** A layout group has children but no visible surface to style as a box. */
export function isLayoutGroup({ element, inline, computed }: { element: HtmlElement; inline: Record<string, string>; computed: Record<string, string> }): boolean {
  return elementChildren(element).length > 1 &&
    isClearColor(computed['background-color']) &&
    (!computed['background-image'] || computed['background-image'] === 'none') &&
    (!computed['box-shadow'] || computed['box-shadow'] === 'none') &&
    !readAlignment(inline, computed).look &&
    !SIDES.some((side) => parseFloat(computed[`border-${side}-width`] ?? '0') > 0);
}
