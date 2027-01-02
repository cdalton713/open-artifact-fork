import assert from 'node:assert/strict';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { SYNCED } from '../src/editor/binding.ts';
import { type EditorActions, docPlugins } from '../src/editor/plugins.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes } = schema;
export type Block = string | PMNode;
export const p = (text: Block, attrs: Record<string, unknown> | null = null): PMNode => (typeof text === 'string' ? nodes.paragraph!.create(attrs, text ? schema.text(text) : null) : text);
export const h = (text: string) => p(text, { heading: 2 });
export const li = (...blocks: Block[]) => nodes.listItem!.create(null, blocks.map(block => p(block)));
/** A ticked task. */
export const done = (...blocks: Block[]) => nodes.listItem!.create({ checked: true }, blocks.map(block => p(block)));
const list = (kind: string, items: Block[], start: number | null = null) => nodes.list!.create({ kind, start }, items.map(item => (typeof item === 'string' ? li(item) : item)));
export const ul = (...items: Block[]) => list('bullet', items);
export const ol = (...items: Block[]) => list('ordered', items);
export const olFrom = (start: number, ...items: Block[]) => list('ordered', items, start);
export const check = (...items: Block[]) => list('check', items);
export const code = (text: string) => nodes.codeBlock!.create(null, schema.text(text));
export const quote = (...blocks: Block[]) => nodes.blockquote!.create(null, blocks.map(block => p(block)));
export const rule = () => nodes.horizontalRule!.create();
export const table = (...cells: Block[]) => nodes.table!.create(null, nodes.tableRow!.create(null, cells.map(cell => nodes.cell!.create(null, p(cell)))));

/** `ul[one, two ol3[in]] After`: what the reader sees, in one line, with the number a numbered list starts from and a + at a ticked task. */
export function shown(node: PMNode): string {
  const inside = () => node.children.map(shown).join(node.type === nodes.list || node.type === nodes.tableRow ? ', ' : ' ');
  if (node.isTextblock) return `${node.type === nodes.codeBlock ? 'code:' : node.attrs.heading ? '#' : ''}${node.textContent || '_'}`;
  if (node.type === nodes.list) return `${{ bullet: 'ul', ordered: 'ol', check: 'check' }[node.attrs.kind as string]}${node.attrs.start ?? ''}[${inside()}]`;
  if (node.type === nodes.blockquote) return `quote[${inside()}]`;
  if (node.type === nodes.table) return `table[${inside()}]`;
  return node.type === nodes.horizontalRule ? 'rule' : `${node.attrs.checked ? '+' : ''}${inside()}`;
}

/** Where a caret stands, as `one|two`. */
export function caret({ selection }: EditorState): string {
  const { $from, empty } = selection;
  if (!(selection instanceof TextSelection) || !empty) return 'not a caret';
  const text = $from.parent.textContent;
  return `${text.slice(0, $from.parentOffset)}|${text.slice($from.parentOffset)}`;
}

const actions = new Proxy({} as EditorActions, { get: () => () => false });
/** The machine these tests run on decides which key Mod is. */
const MAC = /Mac/.test(navigator.platform);
const CODES: Record<string, number> = { Backspace: 8, Tab: 9, Enter: 13, Delete: 46, z: 90 };

/** The blocks with no id yet get one, as the sync gives it after every edit. */
function withIds(state: EditorState): EditorState['tr'] {
  const tr = state.tr.setMeta(SYNCED, true).setMeta('addToHistory', false);
  state.doc.descendants((node, pos) => {
    if (node.type.spec.attrs?.bid && !node.attrs.bid) tr.setNodeAttribute(pos, 'bid', `b${++ids}`);
  });
  return tr;
}
let ids = 0;

/**
 * The doc after these keys, pressed on the editor's own plugins from the caret at `line` (`tw|o`, or `one|-tw|o` for a
 * selection).
 */
export function press(blocks: Block[], line: string, ...keys: string[]): string {
  const doc = nodes.doc!.create(null, blocks.map(block => p(block)));
  let state = EditorState.create({ doc, plugins: docPlugins(actions, { writable: true }) });
  const placeAt = (place: string) => {
    let pos = -1;
    state.doc.descendants((node, at) => {
      if (pos < 0 && node.isTextblock && node.textContent === place.replace('|', '')) pos = at + 1 + place.indexOf('|');
    });
    assert.ok(pos >= 0, `no line ${place}`);
    return pos;
  };
  const goTo = (places: string) => {
    const [from, to = from] = places.split(/(?<=\|.*)-(?=.*\|)/).map(placeAt);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from!, to)));
  };
  const edge = (dir: string) => (/left|up|backward/.test(dir) ? state.selection.$from.parentOffset === 0 : state.selection.$from.parentOffset === state.selection.$from.parent.content.size);
  const view = {
    get state() {
      return state;
    },
    editable: true,
    composing: false,
    dispatch: (tr: EditorState['tr']) => {
      state = state.apply(tr);
      if (tr.docChanged) state = state.apply(withIds(state));
    },
    endOfTextblock: edge,
    dom: { ownerDocument: {} },
    focus() {},
    someProp: () => undefined,
    nodeDOM: () => null,
  } as object as EditorView;
  goTo(line);
  for (const name of keys) {
    if (name.includes('|')) goTo(name);
    else if (name.startsWith('type ')) for (const char of name.slice(5)) typeOne(char);
    else keyDown(name.replace(/Mod-|Shift-/g, ''), name.includes('Mod-'), name.includes('Shift-'));
  }
  return `${state.doc.children.map(shown).join(' ')} at ${caret(state)}`;

  function typeOne(char: string) {
    const { from, to } = state.selection;
    const insert = () => state.tr.insertText(char, from, to);
    if (!state.plugins.some(plugin => plugin.props.handleTextInput?.call(plugin, view, from, to, char, insert))) view.dispatch(insert());
  }
  function keyDown(key: string, mod: boolean, shiftKey: boolean) {
    const event = { key, code: key, keyCode: CODES[key], metaKey: mod && MAC, ctrlKey: mod && !MAC, altKey: false, shiftKey, preventDefault() {}, stopPropagation() {} } as object as KeyboardEvent;
    if (state.plugins.some(plugin => plugin.props.handleKeyDown?.call(plugin, view, event))) return;
    const { from, $from } = state.selection;
    if (key === 'Backspace' && $from.parentOffset) view.dispatch(state.tr.delete(from - 1, from));
    if (key === 'Delete' && $from.parentOffset < $from.parent.content.size) view.dispatch(state.tr.delete(from, from + 1));
  }
}
