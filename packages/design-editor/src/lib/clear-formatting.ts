/** What "Clear formatting" takes off a text element itself, when all its words are cleared. */

import type { StylePatch } from '@openartifactsai/dc';

/** Elements that are italic of their own. */
const ITALIC_TAGS = new Set(['i', 'em', 'cite', 'address', 'var', 'dfn']);

/** `lines`: the decoration lines the element shows. A link keeps its own. */
export function wholeClearPatch(tag: string, inline: Record<string, string>, lines: readonly string[]): StylePatch {
  const patch: Record<string, string | null> = {};
  if (/^(bold|bolder|[6-9]00)$/.test(inline['font-weight'] ?? '')) patch['font-weight'] = null;
  const style = inline['font-style'] ?? '';
  const slanted = style.includes('italic') || style.includes('oblique');
  if (slanted && !ITALIC_TAGS.has(tag)) patch['font-style'] = 'normal';
  if (tag !== 'a' && lines.some((line) => line === 'underline' || line === 'line-through')) {
    patch['text-decoration'] = null;
    patch['text-decoration-line'] = 'none';
  }
  return patch;
}
