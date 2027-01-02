/** The text Viewing shows. There is no editor then, so what follows the text (the tabs' outline) reads it here. */
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { create } from 'zustand';

export interface ViewedText {
  tab: string;
  view: EditorView;
  /** The view's text, raised each time it is drawn again. */
  doc: PMNode;
}

export const useViewedText = create<{ text: ViewedText | null }>(() => ({ text: null }));
