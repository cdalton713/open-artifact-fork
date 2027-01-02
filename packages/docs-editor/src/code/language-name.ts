/** Keeps the language of a block someone writes to one the page knows, by its own name for it. */
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';
import { findLanguage } from './languages.ts';

/** The stored name of a typed one: `js` is `javascript`; one the page doesn't know is none, so it is detected. */
export const storedLanguage = (typed: string | null): string | null => (typed === null ? null : (findLanguage(typed)?.key ?? null));

/** The ranges of the doc that `transactions` changed, where they are after all of them. */
function changedRanges(transactions: readonly Transaction[]): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  transactions.forEach((tr, at) => {
    tr.steps.forEach((step, index) => {
      step.getMap().forEach((_oldFrom, _oldTo, newFrom, newTo) => {
        let [from, to] = [tr.mapping.slice(index + 1).map(newFrom, -1), tr.mapping.slice(index + 1).map(newTo, 1)];
        for (const later of transactions.slice(at + 1)) [from, to] = [later.mapping.map(from, -1), later.mapping.map(to, 1)];
        ranges.push({ from, to });
      });
    });
  });
  return ranges;
}

/**
 * Renames the languages of the code blocks an edit touched. `whole`: only blocks the edit put in altogether, as while
 * suggesting, where a block's settings are not changed on the way.
 */
export function renameLanguages(transactions: readonly Transaction[], state: EditorState, whole: boolean): Transaction | null {
  const ranges = changedRanges(transactions);
  if (!ranges.length) return null;
  const named = new Map<number, string | null>();
  const visit = (node: PMNode, pos: number, range: { from: number; to: number }) => {
    if (node.type.name !== 'codeBlock') return !node.isTextblock;
    const typed = node.attrs.language as string | null;
    if (typed === storedLanguage(typed) || (whole && (range.from > pos || range.to < pos + node.nodeSize))) return false;
    named.set(pos, storedLanguage(typed));
    return false;
  };
  for (const range of ranges) state.doc.nodesBetween(Math.max(0, range.from), Math.min(range.to, state.doc.content.size), (node, pos) => visit(node, pos, range));
  if (!named.size) return null;
  const { tr } = state;
  for (const [pos, language] of named) tr.setNodeAttribute(pos, 'language', language);
  return tr;
}
