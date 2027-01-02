/** What is done to a text once the person has typed in it: a list numbered by hand is made a real one, and the steps of a diagram fit their words again. */

import { fitDiagramWords, isDiagramNode, labelContent, nodeAt, updateNodeAt, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { withHandList } from '../lib/hand-list.ts';
import { useDeck, type HistoryStep } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { changeSlide } from './commands.ts';
import { measuringSteps } from './step-room.ts';
import { locateNode } from './typing.ts';

export interface TypingStart {
  slideId: string;
  /** The slide before the first word was typed. */
  slide: Slide | undefined;
  typed: boolean;
  refresh: number;
}

/** Typing that goes on in the next editor, its text drawn anew. */
let goingOn: TypingStart | null = null;

/** Called as an editor of a text on `slideId` mounts. */
export function typingStarts(slideId: string): TypingStart {
  const from = goingOn?.slideId === slideId ? goingOn : null;
  goingOn = null;
  const refresh = useView.getState().textEdit?.refresh ?? 0;
  return { slideId, slide: from?.slide ?? useDeck.getState().slides[slideId]?.slide, typed: from?.typed ?? false, refresh };
}

export interface TypedText {
  slideId: string;
  path: NodePath;
  /** What the typing's undo step merges by. */
  step: string;
  typed: boolean;
  /** Typed in a table cell, which keeps its lines as they are. */
  cell: boolean;
  /** Whether the element at the path says what was typed. */
  saved(node: SlideNode): boolean;
}

/** Called as an editor unmounts, with its words saved. */
export function typingEnds(start: TypingStart, { slideId, path, step, typed, cell, saved }: TypedText): void {
  const next = useView.getState().textEdit;
  const same = next?.slideId === slideId && (next.path.join() === path.join() || (next.refresh ?? 0) > start.refresh);
  if (same) {
    goingOn = { ...start, typed: typed || start.typed };
    return;
  }
  const current = useDeck.getState().slides[slideId]?.slide;
  const node = current && nodeAt(current, path);
  if (!node || cell || !(typed || start.typed) || !saved(node)) return;
  if (node.kind === 'shape' && node.label) {
    const kept = labelContent(node, node.label);
    if (!kept.label) changeSlide(slideId, uiText('Edit text'), (slide) => updateNodeAt(slide, path, () => kept), partOf(step));
  }
  changeSlide(slideId, uiText('Edit text'), (slide) => updateNodeAt(slide, path, withHandList), partOf(step));
  const { slide: before } = start;
  const diagramPath = path.map((_, i) => path.slice(0, i)).find((above) => current && isDiagramNode(nodeAt(current, above)));
  if (!before || !diagramPath) return;
  const typedSlide = useDeck.getState().slides[slideId]?.slide;
  // Measuring draws, which cannot be done while the editor is being taken off the page.
  setTimeout(() => {
    if (useDeck.getState().slides[slideId]?.slide === typedSlide) refitDiagram(slideId, diagramPath, before, step);
  }, 0);
}

/** Makes a change part of the undo step of the typing, if that is still the last one. */
function partOf(step: string): { into?: HistoryStep } {
  const last = useDeck.getState().undo.at(-1);
  return last?.coalesce === step ? { into: last } : {};
}

function refitDiagram(slideId: string, path: NodePath, before: Slide, step: string): void {
  changeSlide(slideId, uiText('Edit text'), (slide) => {
    const diagram = nodeAt(slide, path);
    const oldPath = diagram && locateNode(before, path, diagram);
    const old = oldPath && nodeAt(before, oldPath);
    if (!isDiagramNode(diagram) || !isDiagramNode(old)) return null;
    return measuringSteps(slide, path, (roomLeft) => updateNodeAt(slide, path, () => fitDiagramWords(diagram, old, roomLeft)));
  }, partOf(step));
}
