/**
 * A web or mail address typed in the text becomes a link when a space or a new line ends its word. It is an undo of its
 * own, and words whose link was taken off stay words until they are typed again. In Suggesting the link is a part of the
 * suggestion the words are (suggest/in-doc.ts).
 */
import { closeHistory, isHistoryTransaction } from 'prosemirror-history';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { RemoveMarkStep, ReplaceStep, type StepMap } from 'prosemirror-transform';
import { formulasIn, inStartedFormula } from '@openartifactsai/docs-core';
import { checkHref } from '../selbar/link-url.ts';
import { mixesAddedWords, typedAddress } from './addresses.ts';
import { isSyncedTransaction } from './binding.ts';
import { MADE_HERE } from './outside-changes.ts';
import { schema } from './schema.ts';

interface Range {
  from: number;
  to: number;
}

/** How many places a link was taken off are remembered. */
const TAKEN_OFF_KEPT = 32;
/** How far back from the cursor a word is read. */
const WORD_MAX = 2100;

const takenOff = new PluginKey<readonly Range[]>('docLinksTakenOff');

/** What `map` left standing of a range: nothing written into it since counts as a part of it. */
function standing(range: Range, map: StepMap): Range[] {
  const cuts: Range[] = [];
  map.forEach((from, to) => cuts.push({ from, to }));
  let start = range.from;
  const parts: Range[] = [];
  for (const cut of [...cuts, { from: range.to, to: range.to }]) {
    const end = Math.min(cut.from, range.to);
    if (end > start) parts.push({ from: start, to: end });
    start = Math.max(start, cut.to);
  }
  return parts.map(part => ({ from: map.map(part.from, 1), to: map.map(part.to, -1) }));
}

/** An undo that takes words out took the link off along with them: they can be typed, and linked, afresh. */
const undoesWords = (tr: Transaction): boolean =>
  isHistoryTransaction(tr) && tr.steps.some((step, index) => step instanceof ReplaceStep && tr.docs[index]!.textBetween(step.from, step.to).trim() !== '');

function follow(tr: Transaction, before: readonly Range[]): readonly Range[] {
  if (!tr.docChanged) return before;
  const counts = !undoesWords(tr);
  return tr.steps.reduce<readonly Range[]>((ranges, step, index) => {
    const next = ranges.flatMap(range => standing(range, tr.mapping.maps[index]!));
    if (counts && step instanceof RemoveMarkStep && step.mark.type === schema.marks.link) next.push({ from: step.from, to: step.to });
    return next.slice(-TAKEN_OFF_KEPT);
  }, before);
}

function wasTakenOff(state: EditorState, from: number, to: number): boolean {
  const ranges = takenOff.getState(state) ?? [];
  let reached = from;
  for (let next: Range | undefined; reached < to; reached = next.to) {
    next = ranges.find(range => range.from <= reached && range.to > reached);
    if (!next) return false;
  }
  return true;
}

/** What stands around an address that a line break ends, or that went in along with the space after it. */
const AROUND = new Set(['', '()', '[]', '“”']);

interface Ending {
  step: ReplaceStep;
  /** One space was typed, or the paragraph broken in two. */
  byKey: boolean;
}

/** How this change ended a word: by a space or a new paragraph, by a line break, or by words that end in a space. */
function endsWord(tr: Transaction): Ending | null {
  if (tr.getMeta('appendedTransaction') || tr.getMeta('uiEvent') || tr.getMeta('paste') || tr.getMeta('addToHistory') === false) return null;
  if (isHistoryTransaction(tr) || isSyncedTransaction(tr)) return null;
  const step = tr.steps[0];
  if (!(step instanceof ReplaceStep)) return null;
  const { content, openStart, size } = step.slice;
  const only = content.childCount === 1 ? content.firstChild! : null;
  const newParagraph = openStart > 0 && content.childCount === 2 && size === 2 * openStart;
  const words = only?.text ?? '';
  if (!newParagraph && only?.type !== schema.nodes.hardBreak && !/\s$/.test(words)) return null;
  return { step, byKey: newParagraph || words.length === 1 };
}

export interface EndedLink extends Range {
  href: string;
}

/**
 * The address the word before `end` is, when it can become a link. `full` asks for one written out: `http://` or
 * `https://`, and nothing around it but a pair of brackets or quotes.
 */
export function addressBefore(state: EditorState, end: number, full: boolean): EndedLink | null {
  const { parent, parentOffset } = state.doc.resolve(end);
  const { link, code } = schema.marks;
  if (!parent.isTextblock || !parent.type.allowsMarkType(link!)) return null;
  const line = parent.textBetween(0, parentOffset, undefined, '\ufffc');
  const word = /[^\s\ufffc]+$/.exec(line.slice(-WORD_MAX))?.[0];
  const address = word && typedAddress(word);
  if (!address || inStartedFormula(line) || formulasIn(line).some(formula => formula.to > line.length - word.length)) return null;
  const around = word.slice(0, address.at) + word.slice(address.at + address.text.length);
  if (full && !(address.href === address.text && AROUND.has(around))) return null;
  const checked = checkHref(address.href);
  if (!('href' in checked)) return null;
  const from = end - word.length + address.at;
  const to = from + address.text.length;
  if (state.doc.rangeHasMark(from, to, link!) || state.doc.rangeHasMark(from, to, code!) || mixesAddedWords(state.doc, from, to)) return null;
  return { from, to, href: checked.href };
}

function linkEndedWord(transactions: readonly Transaction[], state: EditorState): Transaction | null {
  const ending = transactions[0] && endsWord(transactions[0]);
  if (!ending) return null;
  const { step, byKey } = ending;
  const spaces = byKey ? 0 : /\s*$/.exec(step.slice.content.firstChild!.text ?? '')![0].length;
  const words = byKey ? 0 : step.slice.size - (step.slice.content.firstChild!.isText ? spaces : 1);
  const end = transactions.reduce((pos, tr) => tr.mapping.map(pos, -1), step.from) + words;
  const found = addressBefore(state, end, !byKey);
  if (!found || wasTakenOff(state, found.from, found.to)) return null;
  return closeHistory(state.tr.addMark(found.from, found.to, schema.marks.link!.create({ href: found.href })).setMeta(MADE_HERE, true));
}

export function typedLinks(suggesting: () => boolean): Plugin {
  return new Plugin<readonly Range[]>({
    key: takenOff,
    state: { init: () => [], apply: follow },
    appendTransaction: (transactions, _before, state) => (suggesting() ? null : linkEndedWord(transactions, state)),
  });
}
