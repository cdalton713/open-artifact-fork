/** Text broken into lines by hand keeps them: `text-wrap: pretty` is for text that wraps by itself. */

import type { ListNode, Run, TextBoxNode, TextNode } from '@openartifactsai/slides-core';

const breaks = (runs: readonly Run[]): boolean => runs.some((run) => run.text.includes('\n'));

export function setsOwnBreaks(node: TextNode | ListNode | TextBoxNode): boolean {
  if (node.style['text-wrap'] !== 'pretty') return false;
  if (node.kind === 'text') return breaks(node.runs);
  if (node.kind === 'list') return node.items.some((item) => breaks(item.runs));
  if (node.blocks.some((block) => (block.kind === 'text' ? breaks(block.runs) : block.items.some((item) => breaks(item.runs))))) return true;
  const plain = !node.lineLooks?.length && !node.lineSpaces?.length && !node.tabs?.length && node.indent === undefined;
  return plain && node.blocks.length > 1 && node.blocks.every((block) => block.kind === 'text');
}

const LINE_END_SPACE = / (?=(?:<\/\w+>)*(?:$|<(?:br|p|li|ul|ol|div|h\d)\b))/g;

/** A space that ends a line, drawn so that typing goes on after it: a plain one there takes no room, and the browser drops it. */
export function holdEndSpaces(html: string): string {
  return html.replace(LINE_END_SPACE, '&nbsp;');
}
