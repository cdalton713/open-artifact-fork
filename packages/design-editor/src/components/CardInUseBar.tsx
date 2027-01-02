/** In place of a link card's strip while the person works in the card. */

import type { CanvasNote } from '@openartifactsai/design-core';
import { cardEditsOriginal } from '@openartifactsai/editor-kit/card-in-use';
import { CardInUseBar as Bar } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { announce } from '../services/announce.ts';
import { leaveCard } from '../services/card-in-use.ts';
import { canComment, commentOnSelection, useComments } from '../services/comments.ts';
import { useLinkedArtifact } from '../services/linked-artifacts.ts';

interface CardBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const BAR_SPACE = 48;

export function CardInUseBar({ box, note }: { box: CardBox; note: CanvasNote }) {
  const live = useLinkedArtifact(note.href);
  const comments = useComments((s) => s.available) && canComment();
  const edits = live !== undefined && note.href !== undefined && cardEditsOriginal(live.type, new URL(note.href, location.href).hash);
  const top = box.top - BAR_SPACE >= 8 ? box.top - BAR_SPACE : box.top + box.height + 8;
  return (
    <Bar
      type={live?.type}
      edits={edits}
      words={{ bar: uiText('Link card actions'), edits: uiText('Edits change the original'), comment: uiText('Comment'), commentTip: uiText('Comment on this link card'), done: uiText('Done') }}
      onComment={comments ? commentOnSelection : undefined}
      onDone={leaveCard}
      say={announce}
      className="absolute z-10 -translate-x-1/2"
      style={{ left: box.left + box.width / 2, top }}
    />
  );
}
