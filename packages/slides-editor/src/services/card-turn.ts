/** Keeps a live frame and the link of its card at the same place (`lib/card-turn.ts` has the rules). */

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isLocked, updateNodeAt, type NodePath } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { deckAt, frameMove, frameVisit, isSlidePlace, turnedFrom, type FrameVisit } from '../lib/card-turn.ts';
import { bareAddress, cardAt, isCard } from '../lib/cards.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { changeSlide, editableEntry } from './commands.ts';

interface FramedCard { path: NodePath; href: string }

/** The deck in `frame` shows `place`. When the person turned to it there, the link of the card on the stage follows. */
export function deckTurned(frame: HTMLIFrameElement, visit: FrameVisit, { path, href }: FramedCard, place: string): void {
  const link = deckAt(visit, place, href);
  const { current, presenting } = useView.getState();
  if (link === undefined || presenting || document.activeElement !== frame) return;
  if (frame.closest<HTMLElement>('[data-open-artifacts-stage] [data-open-artifacts-slide]')?.dataset.openArtifactsSlide !== current) return;
  const slide = editableEntry(current)?.slide;
  if (!slide || isLocked(slide, path) || cardAt(slide, path)?.artifact.href !== href) return;
  const label = uiText('Turn deck');
  const { undo, redo, undoStep } = useDeck.getState();
  const step = redo.length ? undefined : undo.at(-1);
  const from = turnedFrom(step, label, slide, path);
  if (from === link) {
    undoStep();
    useDeck.setState({ redo: [] });
    return;
  }
  changeSlide(slide.id, label, now => updateNodeAt(now, path, node => (isCard(node) ? { ...node, artifact: { ...node.artifact, href: link } } : node)),
    from === undefined ? {} : { into: step });
}

/**
 * For the frame of a live card at `url`: give it `ref` (which passes the frame on to `also`) and `src`. A link to
 * another place moves the open frame there, with no new entry in the browser's history.
 */
export function useFramePlace(url: string | undefined, card: FramedCard, also: (frame: HTMLIFrameElement | null) => void) {
  const [src, setSrc] = useState(url);
  if (src !== url && (!src || !url || bareAddress(src) !== bareAddress(url))) setSrc(url);
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const ref = useCallback((next: HTMLIFrameElement | null) => {
    setFrame(next);
    also(next);
  }, [also]);
  const latest = useRef(card);
  const visit = useRef<FrameVisit | null>(null);
  useLayoutEffect(() => {
    latest.current = card;
  });
  useLayoutEffect(() => {
    if (!frame || !src) return;
    const here = frameVisit(src);
    const origin = new URL(src).origin;
    visit.current = here;
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      const said = event.data as { openArtifacts?: unknown; hash?: unknown } | null;
      if (said?.openArtifacts === 'embed_turn' && isSlidePlace(said.hash)) deckTurned(frame, here, latest.current, said.hash);
    };
    window.addEventListener('message', onMessage);
    return () => {
      visit.current = null;
      window.removeEventListener('message', onMessage);
    };
  }, [frame, src]);
  useLayoutEffect(() => {
    const to = visit.current && url ? frameMove(visit.current, url) : undefined;
    if (to) frame?.contentWindow?.location.replace(to);
  }, [frame, src, url]);
  return { ref, src };
}
