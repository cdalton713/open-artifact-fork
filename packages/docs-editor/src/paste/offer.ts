/**
 * Pasted words that may be Markdown: nothing much says so, or they would have come in formatted. They stay as they are
 * and the page asks (MarkdownOffer.tsx). The question goes when the person goes on with something else, and moves with
 * the words when somebody else writes around them.
 */
import { closeHistory } from 'prosemirror-history';
import type { Node as PMNode, Slice } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { AttrStep } from 'prosemirror-transform';
import type { EditorView } from 'prosemirror-view';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { isSyncedTransaction } from '../editor/binding.ts';
import { inTable } from '../editor/commands.ts';
import { schema } from '../editor/schema.ts';
import { canWrite } from '../insert/plugin.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { plainCodeOf, saysWordsOnly } from './copied-code.ts';
import { landed, lineAfterTable } from './landing.ts';
import { markdownSlice, pastedInto } from './paste.ts';
import { isMarkdownNotCode, readsAsMarkdown, worthAsking } from './reads-as-markdown.ts';
import { readWords } from './words.ts';

export interface Offer {
  from: number;
  to: number;
  /** What was copied, and what the page made of it. */
  text: string;
  shown: string;
}

/** On the popup, so that the keyboard may go into it without closing it. */
export const OFFER_POPUP = 'data-markdown-offer';

const offerKey = new PluginKey<Offer | null>('markdown-offer');

const shownBetween = (doc: PMNode, from: number, to: number): string => doc.textBetween(from, to, '\n', leaf => (leaf.type === schema.nodes.hardBreak ? '\n' : '\ufffc'));
const letters = (text: string): string => text.replace(/[\s\p{Cf}]+/gu, '');
const lettersOf = ({ content }: Slice): string => letters(content.textBetween(0, content.size, '\n', leaf => (leaf.type === schema.nodes.hardBreak ? '\n' : '\ufffc')));

/** On an empty line, or over whole ones: there, formatted blocks could stand as well. */
export function overWholeLines({ selection }: EditorState): boolean {
  const { $from, $to, empty } = selection;
  if (empty) return $from.parent.isTextblock && !$from.parent.type.spec.code && !$from.parent.content.size;
  const { depth } = $from;
  if (!(selection instanceof TextSelection) || $from.parentOffset > 0 || $to.depth < depth || $to.start(depth - 1) !== $from.start(depth - 1)) return false;
  const atEnd = $to.depth === depth && $to.parentOffset === $to.parent.content.size;
  const beforeNext = !$from.sameParent($to) && $to.pos - $to.start(depth) === $to.depth - depth;
  return atEnd || beforeNext;
}

/** The words of a paste that came in as words though they may be Markdown, or null. */
export function maybeMarkdown(html: string, text: string, inCell: boolean): string | null {
  const code = html ? plainCodeOf(html, text) : null;
  const words = code ?? text;
  if (!words.trim() || (html && code === null && !saysWordsOnly(html))) return null;
  if (code !== null ? isMarkdownNotCode(code) : !html && readsAsMarkdown(text)) return null;
  return worthAsking(words, inCell) ? words : null;
}

function offerAt(tr: Transaction, start: number, maybe: { text: string; letters: string }): Offer | null {
  const { doc } = tr;
  const to = tr.selection.to;
  let from = tr.mapping.map(start, -1);
  if (!doc.resolve(from).parent.isTextblock) from = Selection.findFrom(doc.resolve(from), 1, true)?.from ?? from;
  if (from >= to) return null;
  const shown = shownBetween(doc, from, to);
  return letters(shown) === maybe.letters ? { from, to, text: maybe.text, shown } : null;
}

/** Whether an edit of somebody else's reaches the words. A block's id is not something they wrote. */
function reaches(tr: Transaction, { from, to }: Offer): boolean {
  return tr.steps.some((step, at) => {
    const back = tr.mapping.slice(0, at);
    const [start, end] = [back.map(from, 1), back.map(to, -1)];
    if (step instanceof AttrStep) return step.attr !== 'bid' && step.pos <= end && step.pos + 1 >= start;
    let touched = false;
    step.getMap().forEach((oldStart, oldEnd) => (touched ||= oldStart <= end && oldEnd >= start));
    const { from: marked, to: markedTo } = step as { from?: number; to?: number };
    return touched || (marked !== undefined && markedTo !== undefined && marked <= end && markedTo >= start);
  });
}

function follow(tr: Transaction, offer: Offer): Offer | null {
  if (!tr.docChanged && !tr.selectionSet) return offer;
  const first = (tr.getMeta('appendedTransaction') as Transaction | undefined) ?? tr;
  const ofPaste = first !== tr && !!first.getMeta('paste');
  if (!ofPaste && !isSyncedTransaction(tr) && !isSyncedTransaction(first)) return null;
  if (!tr.docChanged) return offer;
  if (!ofPaste && reaches(tr, offer)) return null;
  const from = tr.mapping.map(offer.from, 1);
  const to = tr.mapping.map(offer.to, -1);
  if (from >= to) return null;
  const shown = shownBetween(tr.doc, from, to);
  return ofPaste || shown === offer.shown ? { ...offer, from, to, shown } : null;
}

export const offerIn = (state: EditorState | null | undefined): Offer | null => (state && offerKey.getState(state)) ?? null;

export function closeOffer(view: EditorView): void {
  if (offerIn(view.state)) view.dispatch(view.state.tr.setMeta(offerKey, null).setMeta('addToHistory', false));
}

/** Puts the words in as Markdown, in one step of Undo that brings them back as they are. */
export function takeOffer(view: EditorView): void {
  const offer = offerIn(view.state);
  if (!offer || !canWrite(view) || suggestingNow()) return;
  const { doc } = view.state;
  const { from, to, text } = offer;
  const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
  const whole = $from.parent.isTextblock && $from.parentOffset === 0 && $to.parent.isTextblock && $to.parentOffset === $to.parent.content.size;
  const tr = closeHistory(view.state.tr).setSelection(TextSelection.create(doc, from, to));
  const inCell = inTable(view.state);
  const slice = whole && worthAsking(text, inCell) ? markdownSlice(text, pastedInto(tr.selection, false), inCell) : null;
  if (!slice) return closeOffer(view);
  tr.deleteSelection();
  view.dispatch(tr.replaceSelection(landed(lineAfterTable(readWords(slice, false), tr.selection), tr.selection)).setMeta(offerKey, null).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
  view.focus();
}

/** Goes before the plugins that read what is in the pasted words: `came` is how they came. */
export function markdownOffers(): Plugin<Offer | null> {
  let came: Slice | null = null;
  let maybe: { text: string; letters: string } | null = null;
  return new Plugin<Offer | null>({
    key: offerKey,
    state: {
      init: () => null,
      apply(tr, offer, before) {
        if (tr.getMeta(offerKey) !== undefined) return null;
        if (tr.getMeta('paste')) return maybe && offerAt(tr, before.selection.from, maybe);
        return offer && follow(tr, offer);
      },
    },
    props: {
      transformPasted: slice => (came = slice),
      handleDOMEvents: {
        paste: () => {
          maybe = null;
          return false;
        },
        blur(view, event) {
          const to = event.relatedTarget;
          if (!(to instanceof Element && to.closest(`[${OFFER_POPUP}]`))) closeOffer(view);
          return false;
        },
      },
      handlePaste(view, event, slice) {
        const data = event.clipboardData;
        if (!data || !came || suggestingNow() || !canWrite(view) || !overWholeLines(view.state)) return false;
        let plain = true;
        came.content.descendants(node => (plain &&= !node.marks.length && !node.type.spec.code));
        const text = plain ? maybeMarkdown(data.getData('text/html'), data.getData('text/plain'), inTable(view.state)) : null;
        maybe = text !== null && lettersOf(came) === letters(text) ? { text, letters: lettersOf(slice) } : null;
        return false;
      },
      handleKeyDown(view, event) {
        if (event.key === 'Escape' && !isComposingKey(event)) closeOffer(view);
        return false;
      },
    },
  });
}
