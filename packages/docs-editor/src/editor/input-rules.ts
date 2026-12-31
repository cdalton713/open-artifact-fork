/** What typing turns into: Markdown's block and span marks, arrows and `:emoji:` names. */
import { inStartedFormula, onlySigns } from '@openartifactsai/docs-core';
import { announce } from '@openartifactsai/editor-kit';
import { uiFormat } from '@openartifactsai/ui/language';
import { closeHistory } from 'prosemirror-history';
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { Fragment, type MarkType, type ResolvedPos } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { AttrStep, canJoin, findWrapping } from 'prosemirror-transform';
import type { EditorView } from 'prosemirror-view';
import { emojiNamed } from '../insert/emoji.ts';
import { isSyncedTransaction } from './binding.ts';
import { type ListKind, setListKind } from './commands.ts';
import { isNumbered, mayStartAt, numberAfter } from './list-numbers.ts';
import { MADE_HERE } from './outside-changes.ts';
import { isFormulaMark, schema } from './schema.ts';

const { nodes, marks } = schema;

/** Whether signs just typed stand for themselves: in code, or in a `$…` or a `` `… `` still being typed. */
function staysAsTyped(state: EditorState, from: number, to: number): boolean {
  if (state.doc.rangeHasMark(to - 1, to, marks.code!)) return true;
  const $from = state.doc.resolve(from);
  const start = $from.start();
  if (inStartedFormula($from.parent.textBetween(0, from - start, undefined, '\ufffc'))) return true;
  let ticks = 0;
  state.doc.nodesBetween(start, to, (node, pos) => {
    if (node.isText && !marks.code!.isInSet(node.marks)) ticks += node.text!.slice(0, to - pos).split('`').length - 1;
  });
  return ticks % 2 === 1;
}

function holdsFormula(state: EditorState, from: number, to: number): boolean {
  let found = false;
  state.doc.nodesBetween(from, to, node => {
    found ||= node.marks.some(isFormulaMark);
  });
  return found;
}

/** The text before the cursor matched `**words**` and the like: the words keep the mark, the signs go. */
function markRule(pattern: RegExp, type: MarkType): InputRule {
  return new InputRule(
    pattern,
    (state, match, start, end) => {
      const [whole, lead = '', words] = match;
      const from = start + lead.length;
      if (!words || (whole.endsWith('_') && onlySigns(words)) || !state.doc.resolve(start).parent.type.allowsMarkType(type) || staysAsTyped(state, from, end)) return null;
      const signs = (whole.length - lead.length - words.length) / 2;
      const to = from + signs + words.length;
      // The words keep what is on them, a formula among them; code is only code.
      if (type === marks.code && holdsFormula(state, from, to)) return null;
      const tr = state.tr.delete(to, end).delete(from, from + signs);
      tr.addMark(from, from + words.length, type.create());
      tr.removeStoredMark(type);
      return tr;
    },
  );
}

const ARROWS = new Map([['-->', '→'], ['<--', '←'], ['<->', '↔']]);

/** Signs that turned into one, with what they turned into, for a screen reader. */
const SWAPPED = 'signsSwapped';
interface Swapped {
  typed: string;
  became: string;
}

/** An arrow standing by itself turns at the space after it. */
const arrowRule = new InputRule(/(^|\s)([<>-]{3})[ \u00a0]$/, (state, match, start, end) => {
  const [, lead = '', typed = ''] = match;
  const became = ARROWS.get(typed);
  const from = start + lead.length;
  if (!became || staysAsTyped(state, from, from + typed.length)) return null;
  return state.tr.insertText(became, from, from + typed.length).setMeta(SWAPPED, { typed, became } satisfies Swapped);
});

const headingRule = new InputRule(/^(#{1,6})\s$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  if ($start.parent.type !== nodes.paragraph) return null;
  return state.tr.delete(start, end).setNodeMarkup($start.before(), undefined, { ...$start.parent.attrs, heading: match[1]!.length });
});

// Three stars or lines may begin bold and italic words, so those wait for a space.
const ruleRule = new InputRule(/^(?:---|(?:___|\*\*\*)\s)$/, (state, _match, start, end) => {
  const $start = state.doc.resolve(start);
  if ($start.parent.type !== nodes.paragraph) return null;
  const [rule, holder, index] = [nodes.horizontalRule!.create(), $start.node(-1), $start.index(-1)];
  // An item opens with a line of words, so there one stays above.
  const put = [Fragment.from(rule), Fragment.from([nodes.paragraph!.create(), rule])].find(blocks => holder.canReplace(index, index, blocks));
  if (!put) return null;
  const tr = state.tr.delete(start, end);
  return tr.insert(tr.mapping.map($start.before()), put);
});

const emojiRule = new InputRule(/:(?<name>[a-z0-9_+-]+):$/, (state, match, start, end) => {
  const emoji = emojiNamed(match.groups!.name!);
  if (!emoji || staysAsTyped(state, start, end)) return null;
  return state.tr.insertText(emoji, start, end).setMeta(SWAPPED, { typed: match[0], became: emoji } satisfies Swapped);
});

/** The item at the start of whose first line a list sign was typed, the line being `$line.parent`. */
function itemBegunAt($line: ResolvedPos) {
  if ($line.depth < 3 || $line.parentOffset > 0 || $line.index(-1) > 0 || $line.node(-1).type !== nodes.listItem) return null;
  const [item, list] = [$line.node(-1), $line.node(-2)];
  return { item, list, last: $line.index(-2) === list.childCount - 1, nested: $line.node(-3).type === nodes.listItem };
}

interface ListSign {
  kind: ListKind;
  checked?: boolean;
  start?: number;
}

/** An empty item at the end of a list leaves it for a list of the kind typed, the one right above if that has no tick to keep. */
function emptyItemAs(state: EditorState, start: number, end: number, { kind, checked, start: first = 1 }: ListSign): Transaction | null {
  const $line = state.doc.resolve(start);
  const at = itemBegunAt($line);
  if (!at || at.list.attrs.kind === kind || !at.last || at.item.childCount > 1 || end < $line.end()) return null;
  const tr = state.tr;
  const attrs = { ...at.item.attrs, checked: kind === 'check' ? !!checked : null, toggle: false };
  const list = { kind, start: kind === 'ordered' && first > 1 ? first : null };
  const [from, to] = [$line.before(-2), $line.after(-2)];
  const moved = () => at.item.type.create({ ...attrs, bid: null }, $line.parent.type.create({ ...$line.parent.attrs, bid: null }));
  if (at.list.childCount > 1) {
    if (at.nested) return null;
    const below = to - $line.parent.nodeSize - 2;
    tr.delete($line.before(-1), $line.after(-1)).insert(below, nodes.list!.create(list, moved()));
    return tr.setSelection(TextSelection.create(tr.doc, below + 3));
  }
  const above = state.doc.resolve(from).nodeBefore;
  if (above?.type === nodes.list && above.attrs.kind === kind && !above.attrs.suggestId && !checked && !at.nested) {
    tr.delete(from, to).insert(from - 1, moved());
    return tr.setSelection(TextSelection.create(tr.doc, from + 1));
  }
  tr.delete(start, end).setNodeMarkup(from, undefined, { ...at.list.attrs, ...list, ...(kind === 'ordered' ? {} : { numbering: null }) });
  return tr.setNodeMarkup($line.before(-1), undefined, attrs);
}

const bulletRule = new InputRule(/^\s*[-+*]\s$/, (state, _match, start, end) => {
  const inList = emptyItemAs(state, start, end, { kind: 'bullet' });
  if (inList) return inList;
  const tr = state.tr.delete(start, end);
  const range = tr.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, nodes.list!, { kind: 'bullet' });
  if (!range || !wrapping) return null;
  tr.wrap(range, wrapping);
  const above = tr.doc.resolve(range.start).nodeBefore;
  if (above?.type === nodes.list && above.attrs.kind === 'bullet' && canJoin(tr.doc, range.start)) tr.join(range.start);
  return tr;
});

const numberRule = new InputRule(/^([1-9]\d*)\.\s$/, (state, match, start, end) => {
  const number = Number(match[1]);
  const $start = state.doc.resolve(start);
  if (itemBegunAt($start)) return mayStartAt(number, $start.node(-3), $start.index(-3)) ? emptyItemAs(state, start, end, { kind: 'ordered', start: number }) : null;
  if (!mayStartAt(number, $start.node(-1), $start.index(-1))) return null;
  const tr = state.tr.delete(start, end);
  const range = tr.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, nodes.list!, { kind: 'ordered', start: number > 1 ? number : null });
  if (!range || !wrapping) return null;
  tr.wrap(range, wrapping);
  const above = tr.doc.resolve(range.start).nodeBefore;
  if (isNumbered(above) && numberAfter(above) === number) tr.join(range.start);
  return tr;
});

const checkRule = new InputRule(/^\s*\[([ xX]?)\]\s$/, (state, match, start, end) => {
  const checked = match[1]?.toLowerCase() === 'x';
  const $line = state.doc.resolve(start);
  const at = itemBegunAt($line);
  if (at) {
    const moved = emptyItemAs(state, start, end, { kind: 'check', checked });
    if (moved) return moved;
    const { kind } = at.list.attrs;
    if (kind === 'ordered' || (kind === 'check' && at.item.attrs.checked === checked)) return null;
    const tr = state.tr.delete(start, end);
    if (kind !== 'check') setListKind(tr, $line.before(-2), 'check');
    return tr.setNodeAttribute($line.before(-1), 'checked', checked);
  }
  const tr = state.tr.delete(start, end);
  const range = tr.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, nodes.list!, { kind: 'check' });
  if (!range || !wrapping) return null;
  tr.wrap(range, wrapping);
  const item = tr.doc.nodeAt(range.start + 1);
  if (item?.type === nodes.listItem) tr.setNodeMarkup(range.start + 1, undefined, { ...item.attrs, checked });
  return tr;
});

const codeFence = new InputRule(/^```([\w+#.-]*)\s$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), nodes.codeBlock!)) return null;
  return state.tr.delete(start, end).setBlockType(start, start, nodes.codeBlock!, { language: match[1] || null });
});

/** What a rule just turned, and the words it turned, for `undoInputRule`. */
type Turned = ReturnType<typeof inputRules> extends Plugin<infer Held> ? Held : never;

/** The ids and settings the editor fills in after an edit, which move nothing. */
const fillsIn = (tr: Transaction): boolean => (isSyncedTransaction(tr) || !!tr.getMeta('appendedTransaction')) && tr.steps.every(step => step instanceof AttrStep);

export function docInputRules(): Plugin {
  const rules = [
    headingRule,
    bulletRule,
    numberRule,
    checkRule,
    wrappingInputRule(/^\s*>\s$/, nodes.blockquote!),
    codeFence,
    ruleRule,
    markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, marks.bold!),
    markRule(/(^|[^_\w])__([^_\s](?:[^_]*[^_\s])?)__$/, marks.bold!),
    markRule(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, marks.italic!),
    markRule(/(^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, marks.italic!),
    markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, marks.strike!),
    markRule(/(^|[^`])`([^`]+)`$/, marks.code!),
    arrowRule,
    emojiRule,
  ];
  const plugin = inputRules({ rules });
  return new Plugin<Turned>({
    ...plugin.spec,
    // Kept while the blocks a rule made get their ids.
    state: {
      init: () => null,
      apply: (tr, turned) => tr.getMeta(plugin) ?? (tr.selectionSet || (tr.docChanged && !fillsIn(tr)) ? null : turned),
    },
    props: {
      ...plugin.props,
      // The signs go in as typed before a rule takes them, each an edit of its own, so that Undo gives them back too.
      handleTextInput(view, _from, _to, _text, typed) {
        const turn = (state: EditorState, dispatch: (tr: Transaction) => void): boolean => {
          const on: EditorView = Object.create(view, { state: { value: state }, dispatch: { value: dispatch } });
          return !!plugin.props.handleTextInput!.call(plugin, on, state.selection.from, state.selection.to, '', () => state.tr);
        };
        const { doc, selection } = typed();
        if (!turn(EditorState.create({ doc, selection }), () => {})) return false;
        view.dispatch(typed());
        view.dispatch(closeHistory(view.state.tr));
        turn(view.state, tr => {
          view.dispatch(tr.setMeta(MADE_HERE, true));
          const swapped = tr.getMeta(SWAPPED) as Swapped | undefined;
          if (swapped) announce(uiFormat`Corrected ${swapped.typed} to ${swapped.became}. Press Backspace to undo.`);
        });
        view.dispatch(closeHistory(view.state.tr));
        return true;
      },
    },
  });
}
