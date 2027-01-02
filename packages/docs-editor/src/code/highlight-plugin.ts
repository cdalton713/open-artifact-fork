/** Highlights code blocks as inline decorations, fetching a block's grammar when it first needs one. */
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { type Highlighted, grammarReady, highlight, loadGrammar } from './highlight.ts';
import { grammarFor } from './languages.ts';

/** Blocks longer than this stay plain, so typing in them stays quick. */
const MAX_HIGHLIGHT = 100_000;

/** How long after the last change a block that was too much to highlight is tried again. */
const TRY_AGAIN_MS = 500;

const key = new PluginKey<DecorationSet>('codeHighlight');

/** Each code block node's highlight, worked out once per node. */
const cache = new WeakMap<PMNode, Highlighted>();
/** Blocks changed since they were too much to highlight. */
const waiting = new WeakSet<PMNode>();

/** The highlight of a block, if its grammar is loaded. */
export function highlightOf(node: PMNode): Highlighted | null {
  const grammar = grammarFor(node.attrs.language as string | null);
  if (grammar === null || node.textContent.length > MAX_HIGHLIGHT) return null;
  const known = cache.get(node);
  if (known) return known;
  const made = highlight(node.textContent, grammar);
  if (made) cache.set(node, made);
  return made;
}

function build(doc: PMNode, wanted: Set<string>): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return !node.isTextblock;
    const grammar = grammarFor(node.attrs.language as string | null);
    if (grammar === null) return false;
    if (!grammarReady(grammar)) {
      wanted.add(grammar);
      return false;
    }
    const made = highlightOf(node);
    for (const range of made?.ranges ?? []) decorations.push(Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, { class: range.classes }));
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

const codeBlocks = (doc: PMNode): Array<{ node: PMNode; pos: number }> => {
  const found: Array<{ node: PMNode; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') found.push({ node, pos });
    return !node.isTextblock;
  });
  return found;
};

/** A block that was too much to highlight stays plain while it is typed in: trying at every key would hold up each one. */
function holdChanged(tr: Transaction): void {
  const back = tr.mapping.invert();
  for (const { node, pos } of codeBlocks(tr.doc)) {
    if (cache.has(node)) continue;
    const before = tr.before.nodeAt(back.map(pos));
    const known = before && before.attrs.language === node.attrs.language ? cache.get(before) : undefined;
    if (!known?.tooMuch) continue;
    cache.set(node, known);
    waiting.add(node);
  }
}

/** Has the blocks that wait highlighted at the next chance; answers whether there were any. */
function letGo(doc: PMNode): boolean {
  const held = codeBlocks(doc).filter(({ node }) => waiting.delete(node));
  for (const { node } of held) cache.delete(node);
  return held.length > 0;
}

export function highlightPlugin(): Plugin {
  let view: EditorView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const requested = new Set<string>();
  const fetch = (wanted: Set<string>) => {
    for (const grammar of wanted) {
      if (requested.has(grammar)) continue;
      requested.add(grammar);
      void loadGrammar(grammar).then(ok => {
        if (ok && view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, grammar));
      });
    }
  };
  const tryAgain = (editorView: EditorView) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (editorView.isDestroyed) return;
      if (editorView.composing) tryAgain(editorView);
      else if (letGo(editorView.state.doc)) editorView.dispatch(editorView.state.tr.setMeta(key, 'again'));
    }, TRY_AGAIN_MS);
  };
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_config, state) => {
        const wanted = new Set<string>();
        const set = build(state.doc, wanted);
        queueMicrotask(() => fetch(wanted));
        return set;
      },
      apply: (tr, before) => {
        if (!tr.docChanged && tr.getMeta(key) === undefined) return before;
        if (tr.docChanged) holdChanged(tr);
        const wanted = new Set<string>();
        const set = build(tr.doc, wanted);
        if (wanted.size) queueMicrotask(() => fetch(wanted));
        return set;
      },
    },
    view: editorView => {
      view = editorView;
      return {
        update: (now, before) => {
          if (now.state.doc === before.doc || !codeBlocks(now.state.doc).some(({ node }) => waiting.has(node))) return;
          tryAgain(now);
        },
        destroy: () => {
          clearTimeout(timer);
          view = null;
        },
      };
    },
    props: { decorations: state => key.getState(state) },
  });
}

/** Marks the code block the selection is in, so its node view keeps the source open while it is edited. */
export function activeBlockPlugin(): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const { $from, $to } = state.selection;
        if ($from.depth === 0 || $from.parent.type.name !== 'codeBlock' || !$from.sameParent($to)) return null;
        const start = $from.before();
        return DecorationSet.create(state.doc, [Decoration.node(start, start + $from.parent.nodeSize, {}, { codeActive: true })]);
      },
    },
  });
}
