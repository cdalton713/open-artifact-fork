import { boxAround, type PopoverSubject, type ScreenEdges } from '@openartifactsai/ui';
import { useView } from '../state/view.ts';
import { activeEditor } from './TextEditor.tsx';

/** The boxes of the lines of words in `element`, on screen. */
export function lineBoxes(element: Element): DOMRect[] {
  const rects: DOMRect[] = [];
  const texts = document.createNodeIterator(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (texts.nextNode()) {
    if (!texts.referenceNode.textContent?.trim()) continue;
    range.selectNodeContents(texts.referenceNode);
    rects.push(...range.getClientRects());
  }
  return rects;
}

/** Where the words of `element` are: the ones picked in it, else all of them. */
function wordsBox(element: Element): ScreenEdges | null {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && element.contains(selection.anchorNode)) return selection.getRangeAt(0).getBoundingClientRect();
  return boxAround(lineBoxes(element));
}

/** What the strip's popovers change, on screen: the cell being typed in, else the selected elements. A table showing its lines has none. */
export function stripSubject(): PopoverSubject | null {
  const { selection, textEdit } = useView.getState();
  const editor = activeEditor();
  if (editor && textEdit?.cell) return { box: editor.getBoundingClientRect(), words: wordsBox(editor) };
  const stage = document.querySelector('[data-open-artifacts-stage]');
  if (!stage || stage.querySelector('[data-open-artifacts-table-line]')) return null;
  const elements = selection.flatMap((path) => stage.querySelector(`[data-open-artifacts-path="${path.join('.')}"]`) ?? []);
  const box = boxAround(elements.map((element) => element.getBoundingClientRect()));
  return box && { box, words: elements.length === 1 ? wordsBox(elements[0]!) : null };
}
