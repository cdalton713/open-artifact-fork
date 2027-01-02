import type { ReactNode } from 'react';
import { ArtifactsIcon } from '@openartifactsai/editor-kit/react';
import type { Slide } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { wholeSlideArtifact } from '../lib/cards.ts';
import { canEmbedArtifacts } from '../services/linked-artifacts.ts';

/** On the thumbnail of a slide that is a live artifact from edge to edge: the thumbnail itself shows its cover. */
export function LiveArtifactMark({ slide }: { slide: Slide }): ReactNode {
  if (!canEmbedArtifacts() || !wholeSlideArtifact(slide)) return null;
  return (
    <span aria-hidden="true" title={uiText('Live artifact')} data-live-artifact="" className="pointer-events-auto grid size-4 place-items-center rounded-[4px] bg-chrome text-chrome-fg shadow-[0_0_0_1px_var(--chrome-line)]">
      <ArtifactsIcon className="size-3" />
    </span>
  );
}
