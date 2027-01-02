/** The words others wrote while the page was cut off, washed in the text for as long as the page lists them; pointed at, they say whose they are. */
import type { DocState } from '@openartifactsai/docs-core';
import { Plugin, PluginKey } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { maybeDocClient } from '../app/doc-client.ts';
import { rangeOfIds } from '../comments/anchor-map.ts';
import { type WroteHere, useCaughtUp } from './caught-up.ts';

const othersWordsKey = new PluginKey<DecorationSet>('othersWords');
/** How long after an input method held the text the words are washed. */
const AFTER_INPUT_MS = 120;

function washed(doc: PMNode, shadow: DocState, words: readonly WroteHere[]): DecorationSet {
  const drawn = words.flatMap(({ first, last, by }) => {
    const range = rangeOfIds(doc, shadow, [first, last]);
    return range ? [Decoration.inline(range.from, range.to, { class: 'doc-others-words', ...(by ? { 'data-by': by } : {}) })] : [];
  });
  return DecorationSet.create(doc, drawn);
}

function watchWords(view: EditorView, tab: string): () => void {
  let retry: ReturnType<typeof setTimeout> | undefined;
  let shown: readonly WroteHere[] | undefined;
  const draw = (): void => {
    clearTimeout(retry);
    const words = useCaughtUp.getState().tabs[tab]?.words;
    if (words === shown) return;
    if (view.composing) {
      retry = setTimeout(draw, AFTER_INPUT_MS);
      return;
    }
    const shadow = maybeDocClient()?.openTabOf(tab)?.binding.shadow;
    if (words && !shadow) return;
    shown = words;
    view.dispatch(view.state.tr.setMeta(othersWordsKey, words && shadow ? washed(view.state.doc, shadow, words) : DecorationSet.empty).setMeta('addToHistory', false));
  };
  queueMicrotask(() => {
    if (!view.isDestroyed) draw();
  });
  const forget = useCaughtUp.subscribe((state, before) => {
    if (state.tabs[tab]?.words !== before.tabs[tab]?.words) draw();
  });
  return () => {
    clearTimeout(retry);
    forget();
  };
}

export function othersWordsPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: othersWordsKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set) => (tr.getMeta(othersWordsKey) as DecorationSet | undefined) ?? (tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
    },
    props: { decorations: state => othersWordsKey.getState(state) },
    view(view) {
      const tab = view.dom.getAttribute('data-tab');
      const stop = tab ? watchWords(view, tab) : undefined;
      return { destroy: () => stop?.() };
    },
  });
}
