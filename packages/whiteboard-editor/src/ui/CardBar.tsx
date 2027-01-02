/** In place of the selection bar while the person works in a link card's page. */

import type { CSSProperties } from 'react';
import type { LinkElement } from '@openartifactsai/whiteboard-core';
import { cardEditsOriginal } from '@openartifactsai/editor-kit/card-in-use';
import { CardInUseBar } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { announce } from '../services/announce.ts';
import { commentOnItem } from '../services/commenting.ts';
import { useLinkInfo } from '../services/linked-artifacts.ts';

interface Props {
  link: LinkElement;
  commenting: boolean;
  onDone: () => void;
  style: CSSProperties;
}

export function CardBar({ link, commenting, onDone, style }: Props) {
  const info = useLinkInfo(link.href);
  return (
    <CardInUseBar
      type={info?.type}
      edits={info !== undefined && link.preview?.editable === true && cardEditsOriginal(info.type, new URL(link.href, location.href).hash)}
      words={{ bar: uiText('Link card actions'), edits: uiText('Edits change the original'), comment: uiText('Comment'), commentTip: uiText('Comment on this link card'), done: uiText('Done') }}
      onComment={commenting ? () => commentOnItem(link) : undefined}
      onDone={onDone}
      say={announce}
      className="fixed z-[30]"
      style={style}
    />
  );
}
