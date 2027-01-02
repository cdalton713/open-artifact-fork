/** The cover of a live artifact that fills its slide, shown in the artifact's place while a person changes it. */

import { create } from 'zustand';
import { isLocked, nodeAt, samePath, type NodePath } from '@openartifactsai/slides-core';
import { FACE_TITLE, isStandardFace } from '../lib/card-face.ts';
import { cardAt, coversSlide } from '../lib/cards.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { canChange } from './commands.ts';

const useCover = create<{ shown: { slide: string; path: NodePath } | null }>(() => ({ shown: null }));

/** Whether the card at `path` of the slide on the stage shows its cover. */
export const useCoverShown = (path: NodePath): boolean => useCover(({ shown }) => shown !== null && samePath(shown.path, path));

/** Leaves the cover once nothing in it is selected, or its card is no longer a live one over the whole slide. */
function follow(): void {
  const { shown } = useCover.getState();
  if (!shown) return;
  const { current, selection, presenting } = useView.getState();
  const slide = useDeck.getState().slides[shown.slide]?.slide;
  const card = slide && cardAt(slide, shown.path);
  const within = selection.some((path) => samePath(path.slice(0, shown.path.length), shown.path));
  if (current !== shown.slide || presenting || !within || !card?.artifact.live || !coversSlide(card)) hideCover();
}

let stops: Array<() => void> = [];

export function hideCover(): void {
  stops.forEach((stop) => stop());
  stops = [];
  useCover.setState({ shown: null });
}

/** Shows the cover, with its title ready to type over where the cover still has one of its own; or the artifact again. */
export function toggleCover(slideId: string, path: NodePath): void {
  const { shown } = useCover.getState();
  const view = useView.getState();
  if (shown) {
    if (view.textEdit) view.endTextEdit();
    hideCover();
    view.select([path]);
    return;
  }
  const slide = useDeck.getState().slides[slideId]?.slide;
  const card = slide && cardAt(slide, path);
  if (!card || !canChange()) return;
  view.select([path]);
  useCover.setState({ shown: { slide: slideId, path } });
  stops = [useView.subscribe(follow), useDeck.subscribe(follow)];
  const title = [...path, ...FACE_TITLE];
  if (isStandardFace(card) && !isLocked(slide, path) && nodeAt(slide, title)) view.startTextEdit({ slideId, path: title });
}
