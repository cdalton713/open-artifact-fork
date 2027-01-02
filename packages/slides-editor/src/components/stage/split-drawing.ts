/** A double click on a drawing takes it apart: words open to type in, anything else is lifted out of it and selected. */

import { flushSync } from 'react-dom';
import { toast } from '@openartifactsai/ui';
import { isLocked, liftLabels, liftShape, nodeAt, type DrawingPress, type DrawingSplit, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { uiText } from '../../i18n/locale.ts';
import { wordsAt } from '../../lib/words-at.ts';
import { changeSlide, editableEntry } from '../../services/commands.ts';
import { isCoarsePointer } from '../../services/pointer.ts';
import { stageRoot } from '../../services/stage-measure.ts';
import { deckFaces, useDeck } from '../../state/deck.ts';
import { useView } from '../../state/view.ts';
import { activeEditor, setPendingCaret } from '../TextEditor.tsx';
import { drawingPage } from './drawing-page.ts';
import { elementOf } from './geometry.ts';

const SPLIT = uiText('Edit');
const HOLDS_NO_MORE = uiText('This drawing can\u2019t be split any further.');

interface Point {
  x: number;
  y: number;
}

/** A press at a client point on the drawing at `path`, as the drawing sees it. */
function pressOn(slide: Slide, path: NodePath, at: Point): DrawingPress | null {
  const drawing = (): SVGSVGElement | null => {
    const root = stageRoot();
    return (root && elementOf(root, path)?.closest('svg')) ?? null;
  };
  const svg = drawing();
  const node = nodeAt(slide, path);
  const page = node?.kind === 'svg' ? drawingPage(drawing, node.markup) : null;
  const toDrawing = svg?.getScreenCTM()?.inverse();
  if (!svg || !page || !toDrawing) return null;
  const { x, y } = new DOMPoint(at.x, at.y).matrixTransform(toDrawing);
  const { width, height } = getComputedStyle(svg);
  const faces = new Set(deckFaces(useDeck.getState().index).map((family) => family.toLowerCase()));
  return { slide, path, size: { w: parseFloat(width), h: parseFloat(height) }, at: { x, y }, faces, page };
}

/** The text position at a client point. */
function caretAt({ x, y }: Point): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const caret = document.caretPositionFromPoint(x, y);
    return caret && { node: caret.offsetNode, offset: caret.offset };
  }
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

function selectWordAt(editor: HTMLElement, at: Point): void {
  const caret = caretAt(at);
  if (!(caret?.node instanceof Text) || !editor.contains(caret.node)) return;
  const range = document.createRange();
  for (const { start, end } of wordsAt(caret.node.data, caret.offset)) {
    range.setStart(caret.node, start);
    range.setEnd(caret.node, end);
    const pressed = Array.from(range.getClientRects()).some((line) => line.left <= at.x && at.x <= line.right && line.top <= at.y && at.y <= line.bottom);
    if (!pressed) continue;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return;
  }
}

function openWords(slideId: string, { slide, path }: DrawingSplit, at: Point): void {
  const finger = isCoarsePointer();
  setPendingCaret(finger ? at : null);
  flushSync(() => {
    if (changeSlide(slideId, SPLIT, () => slide)) useView.getState().startTextEdit({ slideId, path });
  });
  const editor = activeEditor();
  if (editor && !finger) selectWordAt(editor, at);
}

/** Takes the drawing at `path` apart where it was pressed, at a client point. One that is locked stays as it is, and nothing is said. */
export async function splitDrawingAt(slideId: string, path: NodePath, x: number, y: number): Promise<void> {
  const slide = editableEntry(slideId)?.slide;
  if (!slide || isLocked(slide, path)) return;
  const press = pressOn(slide, path, { x, y });
  const words = press && liftLabels(press);
  if (words && words !== 'full') {
    openWords(slideId, words, { x, y });
    return;
  }
  const { selection } = useView.getState();
  const lifted = words || (press && (await liftShape(press).catch(() => undefined)));
  const now = useView.getState();
  if (now.current !== slideId || now.textEdit || now.selection !== selection || editableEntry(slideId)?.slide !== slide) return;
  if (lifted === 'full') toast.add({ title: HOLDS_NO_MORE });
  else if (!lifted) now.select([path]);
  else if (changeSlide(slideId, SPLIT, () => lifted.slide)) now.select([lifted.path]);
}
