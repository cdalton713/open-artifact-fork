/** Over a live link card while the person works in it. */

import { useEffect, useReducer } from 'react';
import { nodeAt } from '@openartifactsai/slides-core';
import { cardEditsOriginal } from '@openartifactsai/editor-kit/card-in-use';
import { CardInUseBar } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { artifactName } from '../lib/artifact-words.ts';
import { cardDestination, coversSlide, isCard, placeIn } from '../lib/cards.ts';
import { leaveCard, useCardInUse } from '../services/card-in-use.ts';
import { canComment, elementAnchor, requestAnchoredComment, useComments } from '../services/comments.ts';
import { cardHost, useCardInfo } from '../services/linked-artifacts.ts';
import { openAddress } from '../services/location.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';

const BAR_SPACE = 48;

export function CardBar() {
  const frame = useCardInUse((s) => s.frame);
  const path = useView((s) => s.selection[0]);
  const current = useView((s) => s.current);
  const slide = useDeck((s) => (current ? s.slides[current]?.slide : undefined));
  const node = frame && slide && path ? nodeAt(slide, path) : undefined;
  const card = isCard(node) ? node.artifact : undefined;
  const info = useCardInfo(card?.href);
  const comments = useComments((s) => s.available) && canComment();
  const [, moved] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!frame) return;
    window.addEventListener('resize', moved);
    window.addEventListener('scroll', moved, true);
    return () => {
      window.removeEventListener('resize', moved);
      window.removeEventListener('scroll', moved, true);
    };
  }, [frame]);
  if (!frame || !isCard(node) || !card || !slide || !path) return null;
  const opens = coversSlide(node) ? cardDestination(card, cardHost(), info)?.href : undefined;
  const box = frame.getBoundingClientRect();
  const top = box.top - BAR_SPACE >= 8 ? box.top - BAR_SPACE : Math.min(box.bottom + 8, window.innerHeight - BAR_SPACE);
  return (
    <CardInUseBar
      type={info?.type}
      edits={info !== undefined && cardEditsOriginal(info.type, placeIn(card.href))}
      words={{ bar: uiText('Link card actions'), edits: uiText('Edits change the original'), comment: uiText('Comment'), commentTip: uiText('Comment on this link card'), done: uiText('Done') }}
      opens={opens ? { name: artifactName(info), onOpen: () => openAddress(opens) } : undefined}
      onComment={comments ? () => requestAnchoredComment(elementAnchor(slide, path)) : undefined}
      onDone={leaveCard}
      className="fixed z-20 -translate-x-1/2"
      style={{ left: box.left + box.width / 2, top }}
    />
  );
}
