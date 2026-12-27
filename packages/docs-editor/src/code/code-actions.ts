/** What a code block's bar and menu do to it: set its language, copy its source, save its picture, take it out. */
import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { type Node as PMNode } from 'prosemirror-model';
import { Selection, TextSelection } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
import { FROM_BLOCK_MENU } from '../suggest/whole-blocks.ts';
import { type LiveKind, findLanguage } from './languages.ts';

export function codeBlockAt(view: EditorView, pos: number | undefined): PMNode | null {
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
  return node?.type.name === 'codeBlock' ? node : null;
}

/** Sets the block's language (null: detect it) and says so; choosing the one it has does nothing. */
export function setLanguage(view: EditorView, pos: number | undefined, language: string | null): void {
  const node = codeBlockAt(view, pos);
  if (!node || pos === undefined || !view.editable) return;
  const stored = node.attrs.language as string | null;
  if ((findLanguage(stored)?.key ?? stored ?? null) === language) return;
  view.dispatch(view.state.tr.setNodeAttribute(pos, 'language', language));
  announce(uiFormat`Language set to ${language ? (findLanguage(language)?.label ?? language) : uiText('auto')}`);
}

/** What a code block's menu deletes it as, and what is said once it is gone: a diagram, a drawn block, or code. */
const DELETE_WORDS = {
  diagram: { row: uiText('Delete diagram'), done: uiText('Diagram deleted') },
  live: { row: uiText('Delete block'), done: uiText('Block deleted') },
  code: { row: uiText('Delete code block'), done: uiText('Code block deleted') },
} as const;

export const deleteWords = (live: LiveKind | null) => DELETE_WORDS[live === 'mermaid' ? 'diagram' : live ? 'live' : 'code'];

/** Takes the block out, as an undo step of its own; the caret goes to the text after it, or else before. */
export function deleteCodeBlock(view: EditorView, pos: number | undefined, live: LiveKind | null): void {
  const node = codeBlockAt(view, pos);
  if (!node || pos === undefined || !view.editable) return;
  const before = view.state.doc;
  const tr = closeHistory(view.state.tr.delete(pos, pos + node.nodeSize).setMeta(FROM_BLOCK_MENU, true));
  const $at = tr.doc.resolve(Math.min(pos, tr.doc.content.size));
  const beside = Selection.findFrom($at, 1, true) ?? Selection.findFrom($at, -1, true);
  if (beside) tr.setSelection(beside);
  view.dispatch(tr.scrollIntoView());
  view.focus();
  if (!view.state.doc.eq(before)) announce(deleteWords(live).done);
}

/** Copies the block's source; where the browser won't, says how to, with the source selected when it can be. */
export async function copySource(view: EditorView, pos: number | undefined, sourceShown: boolean): Promise<boolean> {
  const node = codeBlockAt(view, pos);
  if (!node || pos === undefined || !node.textContent) return false;
  try {
    await navigator.clipboard.writeText(node.textContent);
    announce(uiText('Code copied'));
    return true;
  } catch {
    const cant = (title: string) => void toast.add({ title, type: 'error' });
    if (!sourceShown) cant(uiText('Couldn’t copy — open Source, then select the text and press ⌘C (Ctrl+C)'));
    else if (!view.editable) cant(uiText('Couldn’t copy — select the code and press ⌘C (Ctrl+C)'));
    else {
      const { doc, tr } = view.state;
      view.dispatch(tr.setSelection(TextSelection.create(doc, pos + 1, pos + 1 + node.content.size)));
      view.focus();
      cant(uiText('Couldn’t copy — the source is selected, press ⌘C (Ctrl+C) to copy it'));
    }
    return false;
  }
}
