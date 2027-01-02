/**
 * Starter words: the sample words a layout puts in a box, which the box
 * remembers (`data-starter`) for as long as they are still in it. The canvas
 * shows them as a hint; a presentation and an export leave them out.
 */

import { runsText, type ListNode, type TextNode } from './model.ts';

/** Starter words compared the way they read: a kept space is a space. */
function plain(text: string): string {
  return text.replace(/[\u00a0\t]/g, ' ');
}

/** Which items of `list` still say one of the lines of `words`. */
export function starterItems(list: ListNode, words: string | undefined): boolean[] {
  const samples = new Set(plain(words ?? '').split('\n').filter(Boolean));
  return list.items.map((item) => samples.has(plain(runsText(item.runs))));
}

/** Whether nothing in the box was changed from `words`. */
export function saysStarter(node: TextNode | ListNode, words: string | undefined): boolean {
  if (words === undefined) return false;
  const now = node.kind === 'text' ? runsText(node.runs) : node.items.map((item) => runsText(item.runs)).join('\n');
  return plain(now) === plain(words);
}

/** The starter words the box still has to remember: a list keeps them while one of its lines is left. */
export function keptStarter(node: TextNode | ListNode): string | undefined {
  const kept = saysStarter(node, node.starter) || (node.kind === 'list' && starterItems(node, node.starter).includes(true));
  return kept ? node.starter : undefined;
}
